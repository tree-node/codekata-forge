import type { Hono } from 'hono';
import { createApp } from '../app.js';
import { createDb } from '../db.js';
import type { Db } from '../db.js';
import type { CodeExecutor } from '../services/executor.js';
import type { ProblemGenerator } from '../services/llm.js';
import { LlmUnavailableError } from '../services/llm.js';
import type {
  Difficulty,
  ExecutionResult,
  GeneratedProblem,
  TestCase,
} from '../types.js';
import { sumOfTwoProblem } from '../fixtures.js';

/** 固定の問題を返すフェイク生成器 */
export class FakeGenerator implements ProblemGenerator {
  public calls: Array<{ difficulty: Difficulty; options?: import('../services/llm.js').GenerateOptions }> = [];
  constructor(private readonly failWith?: Error) {}

  async generateProblem(
    difficulty: Difficulty,
    options?: import('../services/llm.js').GenerateOptions,
  ): Promise<GeneratedProblem> {
    this.calls.push({ difficulty, options });
    if (this.failWith) throw this.failWith;
    return { ...sumOfTwoProblem, difficulty };
  }
}

export function failingGenerator(): FakeGenerator {
  return new FakeGenerator(new LlmUnavailableError('LLM API に接続できません'));
}

/** コード文字列のマーカーで結果を切り替えるフェイク実行器 */
export class FakeExecutor implements CodeExecutor {
  async execute(code: string, testCases: TestCase[]): Promise<ExecutionResult> {
    if (code.includes('COMPILE_ERROR')) {
      return { status: 'compile_error', compileError: 'error: fake compile error', testResults: [] };
    }
    const wrong = code.includes('WRONG');
    const testResults = testCases.map((tc, index) => ({
      index,
      description: tc.description,
      input: tc.input,
      expected: tc.expectedOutput,
      actual: wrong ? 'unexpected' : tc.expectedOutput,
      passed: !wrong,
      timeMs: 1,
      timedOut: false,
    }));
    return { status: wrong ? 'wrong_answer' : 'accepted', testResults };
  }
}

export interface TestContext {
  app: Hono;
  db: Db;
  generator: FakeGenerator;
}

export function createTestApp(
  overrides: {
    generator?: ProblemGenerator;
    executor?: CodeExecutor;
    languageExecutors?: Record<string, CodeExecutor>;
    rubricJudge?: import('../services/rubricJudge.js').RubricJudge;
    now?: () => Date;
    db?: Db;
    todoistClientFactory?: import('../integrations/todoist.js').TodoistClientFactory;
    tracerFactory?: (options: {
      publicKey: string;
      secretKey: string;
      host: string;
    }) => import('../integrations/langfuse.js').LlmTracer;
    onSettingsChanged?: () => void;
    generationRetryDelayMs?: number;
  } = {},
): TestContext {
  const db = overrides.db ?? createDb(':memory:');
  const generator = (overrides.generator as FakeGenerator) ?? new FakeGenerator();
  const app = createApp({
    db,
    generator,
    executor: overrides.executor ?? new FakeExecutor(),
    languageExecutors: overrides.languageExecutors,
    rubricJudge: overrides.rubricJudge,
    todoistClientFactory: overrides.todoistClientFactory,
    tracerFactory: overrides.tracerFactory,
    onSettingsChanged: overrides.onSettingsChanged,
    generationRetryDelayMs: overrides.generationRetryDelayMs ?? 0,
    now: overrides.now,
  });
  return { app, db, generator };
}

export async function putJson(
  app: Hono,
  path: string,
  body: unknown,
): Promise<{ status: number; json: any }> {
  const res = await app.request(path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

export async function postJson(
  app: Hono,
  path: string,
  body: unknown,
): Promise<{ status: number; json: any }> {
  const res = await app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

export async function getJson(app: Hono, path: string): Promise<{ status: number; json: any }> {
  const res = await app.request(path);
  return { status: res.status, json: await res.json() };
}

export async function deleteJson(app: Hono, path: string): Promise<{ status: number; json: any }> {
  const res = await app.request(path, { method: 'DELETE' });
  return { status: res.status, json: await res.json() };
}
