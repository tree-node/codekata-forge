import { describe, expect, it, vi } from 'vitest';
import { createDb } from '../db.js';
import { createApp } from '../app.js';
import { sumOfTwoProblem } from '../fixtures.js';
import { AnthropicProblemGenerator } from '../services/llm.js';
import { createLangfuseTracer } from '../integrations/langfuse.js';
import type { GenerationStart, LlmTracer } from '../integrations/langfuse.js';
import type { TodoistClient, TodoistTaskArgs } from '../integrations/todoist.js';
import {
  createTestApp,
  FakeExecutor,
  FakeGenerator,
  getJson,
  postJson,
  putJson,
} from './helpers.js';

const FIXED_NOW = new Date('2026-07-12T12:00:00.000Z');

/** 呼び出しを記録するフェイク Todoist クライアント。 */
class FakeTodoist implements TodoistClient {
  calls: TodoistTaskArgs[] = [];
  failWith: Error | null = null;
  factoryCalls = 0;

  factory = (_token: string): TodoistClient => {
    this.factoryCalls += 1;
    return this;
  };

  async addTask(args: TodoistTaskArgs): Promise<{ id: string }> {
    if (this.failWith) throw this.failWith;
    this.calls.push(args);
    return { id: `task-${this.calls.length}` };
  }
}

/** 呼び出しを記録するスパイトレーサー。 */
class SpyTracer implements LlmTracer {
  started: GenerationStart[] = [];
  ended: Array<{ output: string; usage?: { input: number; output: number } }> = [];
  errors: string[] = [];
  factoryCalls = 0;

  factory = (_opts: { publicKey: string; secretKey: string; host: string }): LlmTracer => {
    this.factoryCalls += 1;
    return this;
  };

  generation(start: GenerationStart) {
    this.started.push(start);
    return {
      end: (r: { output: string; usage?: { input: number; output: number } }) => {
        this.ended.push(r);
      },
      error: (m: string) => {
        this.errors.push(m);
      },
    };
  }
}

/** tracer を実際に使う(計装に協力する)フェイク生成器。 */
class TracingFakeGenerator extends FakeGenerator {
  override async generateProblem(
    difficulty: Parameters<FakeGenerator['generateProblem']>[0],
    options?: { tracer?: LlmTracer; language?: string },
  ) {
    const gen = options?.tracer?.generation({
      traceName: `codekata-forge/generate/${options?.language ?? 'kotlin'}`,
      name: 'generate-problem',
      model: 'fake-model',
      input: [],
    });
    const problem = await super.generateProblem(difficulty);
    gen?.end({ output: 'ok', usage: { input: 10, output: 20 } });
    return problem;
  }
}

async function enqueueDueReview(app: import('hono').Hono): Promise<number> {
  const problemId = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
  // 不正解を提出 → 復習日は「明日」になるため、now を1日前に固定した app 側で作る
  await postJson(app, '/api/submissions', { problemId, code: 'WRONG' });
  return problemId;
}

// 機能10: 外部連携の統合と設定トグル
describe('feature10-integrations: 設定 API (基準10-1/10-3)', () => {
  it('GET はデフォルト設定(全連携 OFF)を返す', async () => {
    const { app } = createTestApp();
    const { status, json } = await getJson(app, '/api/settings');
    expect(status).toBe(200);
    expect(json.data.integrations.todoist.enabled).toBe(false);
    expect(json.data.integrations.langfuse.enabled).toBe(false);
    expect(json.data.integrations.todoist.apiToken).toEqual({ set: false, masked: null });
    expect(json.data.warnings).toEqual([]);
  });

  it('PUT で更新でき、DB に永続化される(別 app インスタンスでも見える)', async () => {
    const db = createDb(':memory:');
    const { app } = createTestApp({ db });
    const updated = await putJson(app, '/api/settings', {
      integrations: { todoist: { enabled: true, apiToken: 'secret-token-abcd' } },
    });
    expect(updated.status).toBe(200);
    expect(updated.json.data.integrations.todoist.enabled).toBe(true);

    // 同じ DB で作った別の app からも同じ設定が見える(永続化の検証)
    const { app: app2 } = createTestApp({ db });
    const fetched = await getJson(app2, '/api/settings');
    expect(fetched.json.data.integrations.todoist.enabled).toBe(true);
    expect(fetched.json.data.integrations.todoist.apiToken.set).toBe(true);
  });

  it('トークンは平文で返らず、マスク値のみ返る(基準10-3)', async () => {
    const { app } = createTestApp();
    await putJson(app, '/api/settings', {
      integrations: {
        todoist: { apiToken: 'super-secret-token-xyz9' },
        langfuse: { publicKey: 'pk-lf-1234', secretKey: 'sk-lf-5678' },
      },
    });
    const res = await app.request('/api/settings');
    const raw = await res.text();
    // レスポンス全文のどこにも平文トークンが含まれない
    expect(raw).not.toContain('super-secret-token-xyz9');
    expect(raw).not.toContain('sk-lf-5678');
    const json = JSON.parse(raw);
    expect(json.data.integrations.todoist.apiToken).toEqual({ set: true, masked: '****xyz9' });
    expect(json.data.integrations.langfuse.secretKey.masked).toBe('****5678');
  });

  it('マスク値の再送では変更されず、空文字でクリアされる', async () => {
    const db = createDb(':memory:');
    const { app } = createTestApp({ db });
    await putJson(app, '/api/settings', {
      integrations: { todoist: { apiToken: 'original-token-1111' } },
    });

    // マスク値をそのまま送り返しても値は維持される
    await putJson(app, '/api/settings', {
      integrations: { todoist: { apiToken: '****1111' } },
    });
    const { getSettings } = await import('../services/settings.js');
    expect(getSettings(db).integrations.todoist.apiToken).toBe('original-token-1111');

    // 空文字で明示クリア
    await putJson(app, '/api/settings', { integrations: { todoist: { apiToken: '' } } });
    expect(getSettings(db).integrations.todoist.apiToken).toBeNull();
  });

  it('不正なボディは 400', async () => {
    const { app } = createTestApp();
    const res = await putJson(app, '/api/settings', {
      integrations: { todoist: { enabled: 'yes' } },
    });
    expect(res.status).toBe(400);
  });
});

describe('feature10-integrations: Todoist 連携 (基準10-4〜10-7)', () => {
  async function setupWithDueReview(todoist: FakeTodoist, settings: object) {
    // 提出時(now=昨日)に復習日=今日 が設定されるようにする
    let currentNow = new Date('2026-07-11T12:00:00.000Z');
    const { app, db } = createTestApp({
      todoistClientFactory: todoist.factory,
      now: () => currentNow,
    });
    await putJson(app, '/api/settings', settings);
    await enqueueDueReview(app);
    currentNow = FIXED_NOW; // 翌日に進める → 復習日到来
    return { app, db };
  }

  it('ON のとき復習予定日の問題が1タスクにまとまって作成される(基準10-4)', async () => {
    const todoist = new FakeTodoist();
    const { app } = await setupWithDueReview(todoist, {
      integrations: {
        todoist: {
          enabled: true,
          apiToken: 'tok-1',
          projectId: 'proj-9',
          labels: ['study'],
        },
      },
    });

    const { json } = await postJson(app, '/api/notifications/review-digest', {});
    expect(json.data.status).toBe('sent');
    expect(todoist.calls).toHaveLength(1);

    // reference の文面骨格を流用していること(📋 + 件数 / 箇条書き / 消化したら〜)
    const task = todoist.calls[0]!;
    expect(task.content).toBe('📋 今日の復習: 1 件');
    expect(task.description).toContain(sumOfTwoProblem.title);
    expect(task.description).toContain('/reviews');
    expect(task.description).toContain('消化したら');
    expect(task.priority).toBe(3);
    expect(task.due_date).toBe('2026-07-12');
    expect(task.project_id).toBe('proj-9');
    expect(task.labels).toEqual(['study']);
  });

  it('OFF のとき Todoist API は一切呼ばれない(基準10-5)', async () => {
    const todoist = new FakeTodoist();
    const { app } = await setupWithDueReview(todoist, {
      integrations: { todoist: { enabled: false, apiToken: 'tok-1' } },
    });

    const { json } = await postJson(app, '/api/notifications/review-digest', {});
    expect(json.data.status).toBe('skipped');
    // クライアント生成すら行われない = 呼び出し回数 0
    expect(todoist.factoryCalls).toBe(0);
    expect(todoist.calls).toHaveLength(0);
  });

  it('トークン未設定で ON: 警告が返り、API は呼ばれない(基準10-6)', async () => {
    const todoist = new FakeTodoist();
    const { app } = await setupWithDueReview(todoist, {
      integrations: { todoist: { enabled: true } },
    });

    // 設定画面が表示する警告
    const settings = await getJson(app, '/api/settings');
    expect(settings.json.data.warnings.some((w: string) => w.includes('Todoist'))).toBe(true);

    const { json } = await postJson(app, '/api/notifications/review-digest', {});
    expect(json.data.status).toBe('skipped');
    expect(todoist.factoryCalls).toBe(0);
    expect(todoist.calls).toHaveLength(0);
  });

  it('Todoist API の失敗は通知失敗として記録され、復習機能は壊れない(基準10-7)', async () => {
    const todoist = new FakeTodoist();
    todoist.failWith = new Error('Todoist API error: 500');
    const { app, db } = await setupWithDueReview(todoist, {
      integrations: { todoist: { enabled: true, apiToken: 'tok-1' } },
    });

    const { status, json } = await postJson(app, '/api/notifications/review-digest', {});
    expect(status).toBe(200); // throw しない
    expect(json.data.status).toBe('failed');

    // 失敗が記録されている
    const logRow = db
      .prepare("SELECT status, detail FROM notification_log WHERE status = 'failed'")
      .get() as { status: string; detail: string };
    expect(logRow.detail).toContain('500');

    // 復習機能自体は生きている
    const reviews = await getJson(app, '/api/reviews/today');
    expect(reviews.status).toBe(200);
    expect(reviews.json.data).toHaveLength(1);
  });

  it('同じ日の通知は重複作成されない(冪等性、機能11-4 先取り)', async () => {
    const todoist = new FakeTodoist();
    const { app } = await setupWithDueReview(todoist, {
      integrations: { todoist: { enabled: true, apiToken: 'tok-1' } },
    });

    const first = await postJson(app, '/api/notifications/review-digest', {});
    expect(first.json.data.status).toBe('sent');
    const second = await postJson(app, '/api/notifications/review-digest', {});
    expect(second.json.data.status).toBe('skipped');
    expect(todoist.calls).toHaveLength(1);
  });
});

describe('feature10-integrations: Langfuse 連携 (基準10-8〜10-10)', () => {
  it('ON のとき LLM 呼び出し(問題生成)がトレースされる(基準10-8)', async () => {
    const spy = new SpyTracer();
    const { app } = createTestApp({
      generator: new TracingFakeGenerator(),
      tracerFactory: spy.factory,
    });
    await putJson(app, '/api/settings', {
      integrations: { langfuse: { enabled: true, publicKey: 'pk-1', secretKey: 'sk-1' } },
    });

    const { status } = await postJson(app, '/api/problems/generate', {
      category: 'array',
      difficulty: 'easy',
    });
    expect(status).toBe(200);
    expect(spy.factoryCalls).toBe(1);
    expect(spy.started).toHaveLength(1);
    expect(spy.started[0]!.traceName).toBe('codekata-forge/generate/kotlin');
    expect(spy.ended).toHaveLength(1);
  });

  it('OFF のとき Langfuse への送信は一切行われない(基準10-9)', async () => {
    const spy = new SpyTracer();
    const { app } = createTestApp({
      generator: new TracingFakeGenerator(),
      tracerFactory: spy.factory,
    });
    // enabled: false(キーは設定済みでも送らない)
    await putJson(app, '/api/settings', {
      integrations: { langfuse: { enabled: false, publicKey: 'pk-1', secretKey: 'sk-1' } },
    });

    await postJson(app, '/api/problems/generate', { category: 'array', difficulty: 'easy' });
    expect(spy.factoryCalls).toBe(0);
    expect(spy.started).toHaveLength(0);
  });

  it('キー未設定で ON のときも送信されず、警告が返る', async () => {
    const spy = new SpyTracer();
    const { app } = createTestApp({
      generator: new TracingFakeGenerator(),
      tracerFactory: spy.factory,
    });
    await putJson(app, '/api/settings', { integrations: { langfuse: { enabled: true } } });

    await postJson(app, '/api/problems/generate', { category: 'array', difficulty: 'easy' });
    expect(spy.factoryCalls).toBe(0);

    const settings = await getJson(app, '/api/settings');
    expect(settings.json.data.warnings.some((w: string) => w.includes('Langfuse'))).toBe(true);
  });

  it('AnthropicProblemGenerator が生成呼び出しを計装する(model/input/usage/エラー)', async () => {
    const spy = new SpyTracer();
    const fakeClient = {
      messages: {
        create: vi.fn().mockResolvedValue({
          content: [{ type: 'text', text: JSON.stringify({
            title: 't', description: 'd', theme: 'テーマ', starterCode: 's',
            testCases: [
              { input: '1', expectedOutput: '1', description: 'a' },
              { input: '2', expectedOutput: '2', description: 'b' },
              { input: '3', expectedOutput: '3', description: 'c' },
            ],
            solutionCode: 'sol', explanation: 'e',
          }) }],
          usage: { input_tokens: 111, output_tokens: 222 },
        }),
      },
    };
    const generator = new AnthropicProblemGenerator({
      client: fakeClient as never,
      model: 'test-model',
    });
    await generator.generateProblem('easy', { tracer: spy });

    expect(spy.started).toHaveLength(1);
    expect(spy.started[0]!.model).toBe('test-model');
    expect(spy.started[0]!.metadata).toMatchObject({ language: 'kotlin', difficulty: 'easy' });
    expect(spy.ended).toHaveLength(1);
    expect(spy.ended[0]!.usage).toEqual({ input: 111, output: 222 });

    // API エラー時は error として記録される(reference の ERROR 記録パターン)
    const failingClient = {
      messages: { create: vi.fn().mockRejectedValue(new Error('boom')) },
    };
    const failingGenerator = new AnthropicProblemGenerator({
      client: failingClient as never,
      model: 'test-model',
    });
    await expect(
      failingGenerator.generateProblem('easy', { tracer: spy }),
    ).rejects.toThrow();
    expect(spy.errors).toHaveLength(1);
    expect(spy.errors[0]).toContain('boom');
  });

  it('createLangfuseTracer は ingestion API に trace+generation を送る(計装パターンの流用)', async () => {
    const fetchCalls: Array<{ url: string; init: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      fetchCalls.push({ url: String(url), init: init! });
      return new Response('{}', { status: 207 });
    });
    const tracer = createLangfuseTracer({
      publicKey: 'pk-1',
      secretKey: 'sk-1',
      host: 'https://langfuse.example.com',
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const gen = tracer.generation({
      traceName: 'codekata-forge/generate/array',
      name: 'generate-problem',
      model: 'test-model',
      input: [{ role: 'user', content: 'prompt' }],
      tags: ['codekata-forge'],
      metadata: { category: 'array' },
    });
    gen.end({ output: 'result', usage: { input: 5, output: 7 } });
    await vi.waitFor(() => expect(fetchCalls).toHaveLength(1));

    const call = fetchCalls[0]!;
    expect(call.url).toBe('https://langfuse.example.com/api/public/ingestion');
    const headers = call.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from('pk-1:sk-1').toString('base64')}`,
    );
    const body = JSON.parse(String(call.init.body));
    const types = body.batch.map((e: { type: string }) => e.type);
    expect(types).toEqual(['trace-create', 'generation-create']);
    const generation = body.batch[1].body;
    expect(generation.model).toBe('test-model');
    expect(generation.output).toBe('result');
    expect(generation.usage).toEqual({ input: 5, output: 7 });
  });

  it('Langfuse 送信失敗は LLM 機能を壊さない(fire-and-forget、基準10-10)', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('network down');
    });
    const tracer = createLangfuseTracer({
      publicKey: 'pk-1',
      secretKey: 'sk-1',
      host: 'https://langfuse.example.com',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const gen = tracer.generation({
      traceName: 't',
      name: 'g',
      model: 'm',
      input: [],
    });
    // end() が throw しなければ LLM 側のフローは無傷
    expect(() => gen.end({ output: 'x' })).not.toThrow();
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled());

    // エラー記録側も同様
    expect(() => gen.error('some failure')).not.toThrow();
  });
});
