import { describe, expect, it } from 'vitest';
import { createGraderRegistry, UnknownGraderError } from '../graders/index.js';
import { TestExecGrader, executionToGradeResult } from '../graders/testExecGrader.js';
import { createDb } from '../db.js';
import { insertProblem } from '../repo.js';
import { sumOfTwoProblem } from '../fixtures.js';
import { createTestApp, FakeExecutor, getJson, postJson } from './helpers.js';
import type { ExecutionResult, Problem } from '../types.js';

function makeProblem(overrides: Partial<Problem> = {}): Problem {
  return {
    ...sumOfTwoProblem,
    id: 1,
    graderType: 'test-exec',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

// 機能8: 採点エンジンの抽象化
describe('feature8-grader: Grader インターフェースとレジストリ', () => {
  it('grade(problem, submission) の統一シグネチャを持つ Grader を返す (基準8-1)', async () => {
    const registry = createGraderRegistry({ executor: new FakeExecutor() });
    const grader = registry.get('test-exec');
    expect(grader.type).toBe('test-exec');

    const result = await grader.grade(makeProblem(), { code: 'fun main() {}' });
    expect(result).toHaveProperty('verdict');
    expect(result).toHaveProperty('score');
    expect(result).toHaveProperty('details');
    expect(result).toHaveProperty('feedback');
  });

  it('未知の graderType には明示的なエラーを投げる (基準8-5)', () => {
    const registry = createGraderRegistry({ executor: new FakeExecutor() });
    expect(() => registry.get('quantum-grader')).toThrowError(UnknownGraderError);
    expect(() => registry.get('quantum-grader')).toThrowError(/quantum-grader/);
    // 定義済みだが未実装の方式も(現時点では)明示エラーになる(llm-rubric はバッチ5で実装)
    expect(() => registry.get('llm-rubric')).toThrowError(UnknownGraderError);
  });

  it('登録済みの採点方式を列挙できる', () => {
    const registry = createGraderRegistry({ executor: new FakeExecutor() });
    expect(registry.registeredTypes()).toContain('test-exec');
    // 機能13 で result-set が登録された
    expect(registry.registeredTypes()).toContain('result-set');
  });
});

describe('feature8-grader: GradeResult の統一形式 (基準8-4)', () => {
  it('全テスト通過で verdict=accepted, score=1', () => {
    const exec: ExecutionResult = {
      status: 'accepted',
      testResults: [
        { index: 0, description: 'a', input: '1', expected: '1', actual: '1', passed: true, timeMs: 5, timedOut: false },
        { index: 1, description: 'b', input: '2', expected: '2', actual: '2', passed: true, timeMs: 6, timedOut: false },
      ],
    };
    const grade = executionToGradeResult(exec);
    expect(grade.verdict).toBe('accepted');
    expect(grade.score).toBe(1);
    expect(grade.details).toHaveLength(2);
    expect(grade.feedback).toContain('2 件');
  });

  it('一部失敗で score が通過率になる', () => {
    const exec: ExecutionResult = {
      status: 'wrong_answer',
      testResults: [
        { index: 0, description: 'a', input: '1', expected: '1', actual: '1', passed: true, timeMs: 5, timedOut: false },
        { index: 1, description: 'b', input: '2', expected: '2', actual: 'x', passed: false, timeMs: 6, timedOut: false },
      ],
    };
    const grade = executionToGradeResult(exec);
    expect(grade.verdict).toBe('wrong_answer');
    expect(grade.score).toBe(0.5);
  });

  it('コンパイルエラーは score=0 でメッセージが feedback に入る', () => {
    const exec: ExecutionResult = {
      status: 'compile_error',
      compileError: 'error: unresolved reference',
      testResults: [],
    };
    const grade = executionToGradeResult(exec);
    expect(grade.verdict).toBe('compile_error');
    expect(grade.score).toBe(0);
    expect(grade.feedback).toContain('unresolved reference');
  });

  it('TestExecGrader は executor に問題のテストケースを渡す (基準8-3 の再実装)', async () => {
    const calls: Array<{ code: string; count: number }> = [];
    const spyExecutor = {
      async execute(code: string, testCases: unknown[]): Promise<ExecutionResult> {
        calls.push({ code, count: testCases.length });
        return { status: 'accepted', testResults: [] };
      },
    };
    const grader = new TestExecGrader(spyExecutor);
    await grader.grade(makeProblem(), { code: 'my-code' });
    expect(calls).toEqual([{ code: 'my-code', count: sumOfTwoProblem.testCases.length }]);
  });
});

describe('feature8-grader: API 統合', () => {
  it('問題データに graderType があり、デフォルトは test-exec (基準8-2)', async () => {
    const { app } = createTestApp();
    const created = await postJson(app, '/api/problems', sumOfTwoProblem);
    expect(created.status).toBe(201);
    expect(created.json.data.graderType).toBe('test-exec');

    const fetched = await getJson(app, `/api/problems/${created.json.data.id}`);
    expect(fetched.json.data.graderType).toBe('test-exec');
  });

  it('graderType を明示指定して保存できる', async () => {
    const { app } = createTestApp();
    const created = await postJson(app, '/api/problems', {
      ...sumOfTwoProblem,
      graderType: 'result-set',
    });
    expect(created.status).toBe(201);
    expect(created.json.data.graderType).toBe('result-set');
  });

  it('不正な graderType の問題作成は 400 (基準8-5)', async () => {
    const { app } = createTestApp();
    const created = await postJson(app, '/api/problems', {
      ...sumOfTwoProblem,
      graderType: 'quantum-grader',
    });
    expect(created.status).toBe(400);
    expect(created.json.success).toBe(false);
  });

  it('提出時に問題の graderType に対応する Grader が選択され、統一形式が返る (基準8-2/8-4)', async () => {
    const { app } = createTestApp();
    const problemId = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    const { status, json } = await postJson(app, '/api/submissions', {
      problemId,
      code: 'correct code',
    });
    expect(status).toBe(200);
    const d = json.data;
    // 統一形式
    expect(d.verdict).toBe('accepted');
    expect(d.score).toBe(1);
    expect(Array.isArray(d.details)).toBe(true);
    expect(d.feedback).toBeTypeOf('string');
    // 後方互換の別名も同値で存在する
    expect(d.status).toBe(d.verdict);
    expect(d.testResults).toEqual(d.details);
  });

  it('未実装の graderType の問題への提出は 422 + 明示メッセージ (基準8-5)', async () => {
    const { app } = createTestApp();
    const problemId = (
      await postJson(app, '/api/problems', { ...sumOfTwoProblem, graderType: 'llm-rubric' })
    ).json.data.id;
    const { status, json } = await postJson(app, '/api/submissions', {
      problemId,
      code: 'any code',
    });
    expect(status).toBe(422);
    expect(json.success).toBe(false);
    expect(json.error).toContain('llm-rubric');
  });

  it('提出結果の score と feedback が DB に永続化される', async () => {
    const { app } = createTestApp();
    const problemId = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    await postJson(app, '/api/submissions', { problemId, code: 'WRONG code' });

    const submissions = await getJson(app, '/api/submissions');
    const latest = submissions.json.data[0];
    expect(latest.score).toBe(0);
    expect(latest.feedback).toBeTypeOf('string');
    expect(latest.feedback.length).toBeGreaterThan(0);
  });
});

describe('feature8-grader: DB マイグレーション', () => {
  it('v1 形式の既存 DB を開くと grader_type / score / feedback 列が追加される', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { default: Database } = await import('better-sqlite3');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ckf-migrate-'));
    const dbPath = path.join(dir, 'v1.db');
    // v1 スキーマ(grader_type / score / feedback 無し)の DB ファイルを作る
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE problems (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL, description TEXT NOT NULL,
        category TEXT NOT NULL, difficulty TEXT NOT NULL,
        starter_code TEXT NOT NULL, test_cases TEXT NOT NULL,
        solution_code TEXT NOT NULL, explanation TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        problem_id INTEGER NOT NULL,
        code TEXT NOT NULL, status TEXT NOT NULL,
        test_results TEXT NOT NULL DEFAULT '[]',
        compile_error TEXT, error TEXT, created_at TEXT NOT NULL
      );
      INSERT INTO problems (title, description, category, difficulty, starter_code, test_cases, solution_code, explanation, created_at)
      VALUES ('旧問題', 'desc', 'math', 'easy', 'code', '[]', 'sol', '', '2026-01-01T00:00:00.000Z');
    `);
    legacy.close();

    // createDb で開くと ensureColumn が追いつきマイグレーションを行う
    const db = createDb(dbPath);
    const problemColumns = db.prepare('PRAGMA table_info(problems)').all() as Array<{ name: string }>;
    expect(problemColumns.some((c) => c.name === 'grader_type')).toBe(true);
    const submissionColumns = db.prepare('PRAGMA table_info(submissions)').all() as Array<{ name: string }>;
    expect(submissionColumns.some((c) => c.name === 'score')).toBe(true);
    expect(submissionColumns.some((c) => c.name === 'feedback')).toBe(true);

    // 既存行はデフォルト test-exec で読める
    const row = db.prepare("SELECT grader_type FROM problems WHERE title = '旧問題'").get() as {
      grader_type: string;
    };
    expect(row.grader_type).toBe('test-exec');

    // 新規挿入も既定値 test-exec
    const problem = insertProblem(db, sumOfTwoProblem);
    expect(problem.graderType).toBe('test-exec');

    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
