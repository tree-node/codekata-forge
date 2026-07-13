import { describe, expect, it } from 'vitest';
import { TypeScriptExecutor, findForbiddenTsOperation } from '../services/tsExecutor.js';
import { AnthropicProblemGenerator, loadPromptFile } from '../services/llm.js';
import { createTestApp, getJson, postJson } from './helpers.js';
import type { TestCase } from '../types.js';

const SUM_CASES: TestCase[] = [
  { input: '1 2\n', expectedOutput: '3', description: '小さい正の数' },
  { input: '10 -4\n', expectedOutput: '6', description: '負の数を含む' },
  { input: '0 0\n', expectedOutput: '0', description: 'ゼロ同士' },
];

const TS_SOLUTION = `
let input = '';
process.stdin.on('data', (chunk: Buffer) => (input += chunk));
process.stdin.on('end', () => {
  const [a, b] = input.trim().split(' ').map(Number);
  console.log(solve(a, b));
});
function solve(a: number, b: number): number {
  return a + b;
}
`;

const TS_WRONG = TS_SOLUTION.replace('return a + b;', 'return a - b;');
const TS_SYNTAX_ERROR = 'const x: number = ;\n';
const TS_INFINITE = `
process.stdin.on('data', () => {});
process.stdin.on('end', () => {
  while (true) {}
});
while (true) {}
`;

const TS_PROBLEM = {
  title: 'TS: 2数の和',
  description: '## 問題\n\n2整数の和を出力する。',
  category: 'math',
  difficulty: 'easy',
  language: 'typescript',
  starterCode: TS_SOLUTION.replace('return a + b;', 'return 0; // TODO'),
  testCases: SUM_CASES,
  solutionCode: TS_SOLUTION,
  explanation: '和を返します。',
};

// 機能12: TypeScript 対応
describe('feature12-typescript: 実行器 (基準12-2)', () => {
  const executor = new TypeScriptExecutor();

  it('正しい TypeScript 解答が accepted になる', async () => {
    const result = await executor.execute(TS_SOLUTION, SUM_CASES);
    expect(result.status).toBe('accepted');
    expect(result.testResults).toHaveLength(3);
    expect(result.testResults.every((r) => r.passed)).toBe(true);
  }, 120_000);

  it('誤答は wrong_answer になり expected/actual が返る', async () => {
    const result = await executor.execute(TS_WRONG, SUM_CASES);
    expect(result.status).toBe('wrong_answer');
    const failed = result.testResults.find((r) => !r.passed)!;
    expect(failed.expected).toBe('3');
    expect(failed.actual).toBe('-1');
  }, 120_000);

  it('構文エラーは compile_error になる', async () => {
    const result = await executor.execute(TS_SYNTAX_ERROR, SUM_CASES);
    expect(result.status).toBe('compile_error');
    expect(result.compileError).toBeTruthy();
    expect(result.testResults).toHaveLength(0);
  });

  it('無限ループはタイムアウトで打ち切られる(Kotlin と同等の保護)', async () => {
    const fast = new TypeScriptExecutor({ runTimeoutMs: 2000 });
    const result = await fast.execute(TS_INFINITE, [SUM_CASES[0]!]);
    expect(result.status).toBe('timeout');
    expect(result.testResults[0]!.timedOut).toBe(true);
  }, 30_000);

  it('危険操作(ファイルI/O・ネットワーク・プロセス・動的コード)は実行前に拒否される', async () => {
    const samples: Array<[string, RegExp]> = [
      [`import fs from 'fs';`, /fs/],
      [`const fs = require('node:fs/promises');`, /fs/],
      [`import { exec } from 'child_process';`, /child_process/],
      [`await fetch('https://example.com');`, /fetch/],
      [`import http from 'node:http';`, /net\/http/],
      [`process.exit(1);`, /process\.exit/],
      [`process.env.SECRET`, /process\.env/],
      [`eval('1+1');`, /eval/],
      [`new Function('return 1')();`, /Function/],
    ];
    for (const [code, label] of samples) {
      expect(findForbiddenTsOperation(code), code).toMatch(label);
      const result = await new TypeScriptExecutor().execute(code, SUM_CASES);
      expect(result.status, code).toBe('forbidden');
    }
    // 通常の解答コードは拒否されない
    expect(findForbiddenTsOperation(TS_SOLUTION)).toBeNull();
  });
});

describe('feature12-typescript: 言語別の Grader ルーティング (基準12-2/12-4)', () => {
  it('language=typescript の問題は TypeScript 実行器で採点される', async () => {
    // default(FakeExecutor)は COMPILE_ERROR マーカーでしか compile_error を返さないため、
    // 構文エラーで compile_error が返れば実 TypeScript 実行器を通った証明になる
    const { app } = createTestApp({
      languageExecutors: { typescript: new TypeScriptExecutor() },
    });
    const problemId = (await postJson(app, '/api/problems', TS_PROBLEM)).json.data.id;

    const bad = await postJson(app, '/api/submissions', {
      problemId,
      code: TS_SYNTAX_ERROR,
    });
    expect(bad.json.data.verdict).toBe('compile_error');

    const good = await postJson(app, '/api/submissions', { problemId, code: TS_SOLUTION });
    expect(good.json.data.verdict).toBe('accepted');
    expect(good.json.data.score).toBe(1);
  }, 120_000);

  it('kotlin 問題は従来どおり既定の実行器で採点される(リグレッションなし)', async () => {
    const { app } = createTestApp({
      languageExecutors: { typescript: new TypeScriptExecutor() },
    });
    const { sumOfTwoProblem } = await import('../fixtures.js');
    const problemId = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    // FakeExecutor は WRONG マーカーで wrong_answer を返す(実行器が差し替わっていない証明)
    const { json } = await postJson(app, '/api/submissions', { problemId, code: 'WRONG' });
    expect(json.data.verdict).toBe('wrong_answer');
  });
});

describe('feature12-typescript: 問題生成の言語選択 (基準12-1)', () => {
  it('generate API で language=typescript を指定でき、language/graderType が付与される', async () => {
    const { app } = createTestApp();
    const { status, json } = await postJson(app, '/api/problems/generate', {
      category: 'array',
      difficulty: 'medium',
      language: 'typescript',
    });
    expect(status).toBe(200);
    expect(json.data.language).toBe('typescript');
    expect(json.data.graderType).toBe('test-exec');
  });

  it('不正な language は 400', async () => {
    const { app } = createTestApp();
    const { status } = await postJson(app, '/api/problems/generate', {
      category: 'array',
      difficulty: 'medium',
      language: 'cobol',
    });
    expect(status).toBe(400);
  });

  it('typescript プロンプトが読み込まれ、LLM への入力に使われる', async () => {
    const prompt = loadPromptFile('typescript');
    expect(prompt).toContain('TypeScript 学習用問題生成プロンプト');
    expect(prompt).toContain('starterCode');
    expect(prompt).not.toContain('problem_md');

    const captured: string[] = [];
    const fakeClient = {
      messages: {
        create: async (args: { messages: Array<{ content: string }> }) => {
          captured.push(args.messages[0]!.content);
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  title: 't',
                  description: 'd',
                  theme: '配列高階メソッド',
                  starterCode: 's',
                  testCases: [
                    { input: '1', expectedOutput: '1', description: 'a' },
                    { input: '2', expectedOutput: '2', description: 'b' },
                    { input: '3', expectedOutput: '3', description: 'c' },
                  ],
                  solutionCode: 'sol',
                  explanation: 'e',
                }),
              },
            ],
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        },
      },
    };
    const generator = new AnthropicProblemGenerator({ client: fakeClient as never });
    await generator.generateProblem('medium', { language: 'typescript' });
    expect(captured[0]).toContain('TypeScript 学習用問題生成プロンプト');

    // 省略時は従来どおり kotlin プロンプト(リグレッションなし)
    await generator.generateProblem('medium');
    expect(captured[1]).toContain('Kotlin');
  });
});
