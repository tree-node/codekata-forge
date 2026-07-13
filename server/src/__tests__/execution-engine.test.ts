import { beforeAll, describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { KotlinExecutor, findForbiddenOperation } from '../services/executor.js';
import { sumOfTwoProblem } from '../fixtures.js';
import { createTestApp, getJson, postJson } from './helpers.js';

// 機能4: コード実行エンジン(実際に kotlinc でコンパイル・実行する)
// kotlinc のコンパイルは1回あたり15秒前後かかるため、タイムアウトを長めに取る。

const WRONG_CODE = `fun main() {
    val (a, b) = readLine()!!.trim().split(" ").map { it.toInt() }
    println(a - b) // わざと間違った実装
}
`;

const COMPILE_ERROR_CODE = `fun main() {
    this is not kotlin code
`;

const INFINITE_LOOP_CODE = `fun main() {
    readLine()
    while (true) { }
}
`;

const DANGEROUS_CODE = `fun main() {
    readLine()
    System.exit(1)
}
`;

describe('execution-engine', () => {
  let app: Hono;
  let problemId: number;

  beforeAll(async () => {
    const ctx = createTestApp({ executor: new KotlinExecutor() });
    app = ctx.app;
    const created = await postJson(app, '/api/problems', sumOfTwoProblem);
    problemId = created.json.data.id;
  });

  it('returns accepted with all tests passed for a correct solution', async () => {
    const { status, json } = await postJson(app, '/api/submissions', {
      problemId,
      code: sumOfTwoProblem.solutionCode,
    });
    expect(status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.data.status).toBe('accepted');
    expect(json.data.testResults).toHaveLength(sumOfTwoProblem.testCases.length);
    for (const r of json.data.testResults) {
      expect(r.passed).toBe(true);
      expect(r.timeMs).toBeTypeOf('number');
      expect(r.timeMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('returns wrong_answer with actual and expected for an incorrect solution', async () => {
    const { json } = await postJson(app, '/api/submissions', {
      problemId,
      code: WRONG_CODE,
    });
    expect(json.data.status).toBe('wrong_answer');
    const failed = json.data.testResults.filter((r: { passed: boolean }) => !r.passed);
    expect(failed.length).toBeGreaterThan(0);
    for (const r of failed) {
      expect(r.actual).toBeTypeOf('string');
      expect(r.expected).toBeTypeOf('string');
      expect(r.actual).not.toBe(r.expected);
    }
  });

  it('returns compile_error with a message for invalid code', async () => {
    const { json } = await postJson(app, '/api/submissions', {
      problemId,
      code: COMPILE_ERROR_CODE,
    });
    expect(json.data.status).toBe('compile_error');
    expect(json.data.compileError).toBeTypeOf('string');
    expect(json.data.compileError.length).toBeGreaterThan(0);
  });

  it('times out after 5 seconds for an infinite loop', async () => {
    const { json } = await postJson(app, '/api/submissions', {
      problemId,
      code: INFINITE_LOOP_CODE,
    });
    expect(json.data.status).toBe('timeout');
    const timedOut = json.data.testResults.filter((r: { timedOut: boolean }) => r.timedOut);
    expect(timedOut.length).toBeGreaterThan(0);
  }, 120_000);

  it('rejects dangerous operations without harming the server', async () => {
    const { status, json } = await postJson(app, '/api/submissions', {
      problemId,
      code: DANGEROUS_CODE,
    });
    expect(status).toBe(200);
    expect(json.data.status).toBe('forbidden');
    expect(json.data.error).toBeTypeOf('string');

    // サーバーが壊れていないこと(後続リクエストが正常に処理される)
    const health = await getJson(app, '/api/health');
    expect(health.status).toBe(200);
  });

  it('returns 404 for a submission to a missing problem', async () => {
    const { status } = await postJson(app, '/api/submissions', {
      problemId: 99999,
      code: 'fun main() {}',
    });
    expect(status).toBe(404);
  });

  it('rejects invalid submission bodies with 400', async () => {
    const { status } = await postJson(app, '/api/submissions', { problemId, code: '' });
    expect(status).toBe(400);
  });
});

describe('execution-engine: forbidden pattern scan', () => {
  it.each([
    'import java.io.File',
    'java.net.URL("http://example.com")',
    'ProcessBuilder("ls")',
    'Runtime.getRuntime().exec("ls")',
    'System.exit(0)',
    'kotlin.system.exitProcess(1)',
    'val f = File("/etc/passwd")',
  ])('detects %s', (snippet) => {
    expect(findForbiddenOperation(snippet)).not.toBeNull();
  });

  it('allows normal code', () => {
    expect(findForbiddenOperation(sumOfTwoProblem.solutionCode)).toBeNull();
  });
});
