import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createDb } from '../db.js';
import { AnthropicProblemGenerator, buildAvoidMessage, loadPromptFile } from '../services/llm.js';
import type { ProblemGenerator } from '../services/llm.js';
import { runGenerationJob, weightedPick } from '../services/generationJob.js';
import { computeCronExpression, createScheduler } from '../services/scheduler.js';
import type { CronLike, CronTask } from '../services/scheduler.js';
import { updateSettings } from '../services/settings.js';
import { noopTracer } from '../integrations/langfuse.js';
import type { GenerationStart, LlmTracer } from '../integrations/langfuse.js';
import { sumOfTwoProblem } from '../fixtures.js';
import { createTestApp, FakeGenerator, getJson, postJson, putJson } from './helpers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_PROMPTS = path.join(HERE, '..', 'prompts');

/** 何回か失敗してから成功する生成器。 */
class FlakyGenerator extends FakeGenerator {
  attempts = 0;
  constructor(private readonly failuresBeforeSuccess: number) {
    super();
  }
  override async generateProblem(
    difficulty: Parameters<FakeGenerator['generateProblem']>[0],
    options?: Parameters<FakeGenerator['generateProblem']>[1],
  ) {
    this.attempts += 1;
    if (this.attempts <= this.failuresBeforeSuccess) {
      throw new Error(`simulated LLM failure #${this.attempts}`);
    }
    return super.generateProblem(difficulty, options);
  }
}

// 機能9: 問題自動生成の移植
describe('feature9-generation: プロンプトの移植 (基準9-1)', () => {
  // 注: 移行元(私有リポジトリ)のプロンプト原文とのバイト一致検証は、公開リポジトリでは
  // 移行元を同梱しないため対象外とした(原文一致の検証は私有リポジトリ側の履歴に記録済み)。
  it('生成プロンプト一式が同梱されている', () => {
    for (const name of ['kotlin.md', 'typescript.md', 'sql.md', 'javascript.md', 'vue.md', 'react.md', 'review.md', 'design.md']) {
      expect(fs.existsSync(path.join(APP_PROMPTS, name)), `${name} が存在する`).toBe(true);
    }
  });

  it('kotlin.md は原文の出題方針を保持しつつ出力フォーマットのみ新スキーマ', () => {
    const app = loadPromptFile('kotlin');
    // 原文由来の識別フレーズ(出題方針・テーマ・命名規則)
    expect(app).toContain('あなたはKotlinのシニアエンジニア');
    expect(app).toContain('スコープ関数');
    expect(app).toContain('注文集計と fold の活用');
    // 出力フォーマットは新アプリのスキーマ
    expect(app).toContain('starterCode');
    expect(app).toContain('testCases');
    expect(app).toContain('expectedOutput');
    // 旧スキーマ(Notion トグル前提)は含まれない
    expect(app).not.toContain('problem_md');
    expect(app).not.toContain('hints_md');
  });

  it('生成プロンプトに移植した本文とカテゴリ・難易度指定が含まれる', async () => {
    const captured: Array<{ role: string; content: string }[]> = [];
    const fakeClient = {
      messages: {
        create: vi.fn(async (args: { messages: Array<{ role: string; content: string }> }) => {
          captured.push(args.messages);
          return {
            content: [{ type: 'text', text: JSON.stringify({
              title: 't', description: 'd', theme: 'ソートの安定性', starterCode: 's',
              testCases: [
                { input: '1', expectedOutput: '1', description: 'a' },
                { input: '2', expectedOutput: '2', description: 'b' },
                { input: '3', expectedOutput: '3', description: 'c' },
              ],
              solutionCode: 'sol', explanation: 'e',
            }) }],
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        }),
      },
    };
    const generator = new AnthropicProblemGenerator({ client: fakeClient as never });
    await generator.generateProblem('hard', {
      recentTitles: ['過去の問題A', '過去の問題B'],
    });

    const messages = captured[0]!;
    // 1通目: プロンプト本文(原文由来) + 出題指定(テーマタグ化によりカテゴリ指定は廃止、難易度のみ)
    expect(messages[0]!.content).toContain('あなたはKotlinのシニアエンジニア');
    expect(messages[0]!.content).not.toContain('カテゴリ:');
    expect(messages[0]!.content).toContain('難易度: hard');
    // 2通目: 重複回避の別メッセージ(reference の D2 パターン)
    expect(messages).toHaveLength(2);
    expect(messages[1]!.content).toContain('過去の出題(重複させないこと)');
    expect(messages[1]!.content).toContain('過去の問題A');
  });

  it('buildAvoidMessage は履歴が空なら null(メッセージを追加しない)', () => {
    expect(buildAvoidMessage([])).toBeNull();
    expect(buildAvoidMessage(['x'])).toContain('- x');
  });
});

describe('feature9-generation: 重み付き抽選', () => {
  it('重み 0 の言語は選ばれない', () => {
    const weights = { kotlin: 1, typescript: 0, sql: 0 };
    for (const r of [0, 0.3, 0.7, 0.999]) {
      expect(weightedPick(weights, () => r)).toBe('kotlin');
    }
  });

  it('rng の値に応じて重みに比例した区間で選ばれる', () => {
    const weights = { easy: 1, medium: 1, hard: 2 } as Record<string, number>;
    expect(weightedPick(weights, () => 0.1)).toBe('easy'); // 0.4 未満の前半
    expect(weightedPick(weights, () => 0.26)).toBe('medium'); // 1/4〜2/4
    expect(weightedPick(weights, () => 0.9)).toBe('hard'); // 後半 2/4
  });

  it('全重み 0 でも例外にならず均等抽選になる', () => {
    const weights = { a: 0, b: 0 } as Record<string, number>;
    expect(['a', 'b']).toContain(weightedPick(weights, () => 0.9));
  });
});

describe('feature9-generation: 生成ジョブ (基準9-5/9-6)', () => {
  function jobDeps(generator: ProblemGenerator, db = createDb(':memory:')) {
    return {
      db,
      generator,
      resolveTracer: () => noopTracer,
      retryDelayMs: 0,
    };
  }

  it('生成された問題は問題 DB に保存され、一覧 API に即座に表示される (基準9-6)', async () => {
    const { app, db } = createTestApp();
    const result = await runGenerationJob(jobDeps(new FakeGenerator(), db), {
      count: 2,
      languageWeights: { kotlin: 1, typescript: 0, sql: 0 },
      difficultyWeights: { easy: 1, medium: 0, hard: 0 },
    });
    expect(result.succeeded).toBe(2);
    expect(result.failed).toBe(0);

    const list = await getJson(app, '/api/problems');
    expect(list.json.data.total).toBe(2);
    expect(list.json.data.items[0].language).toBe('kotlin');
  });

  it('LLM 失敗はリトライされ、途中から成功すれば成功扱い (基準9-5)', async () => {
    const generator = new FlakyGenerator(2); // 2回失敗 → 3回目成功
    const db = createDb(':memory:');
    const result = await runGenerationJob(jobDeps(generator, db), {
      count: 1,
      languageWeights: { kotlin: 1, typescript: 0, sql: 0 },
      difficultyWeights: { easy: 1, medium: 0, hard: 0 },
    });
    expect(result.succeeded).toBe(1);
    expect(result.items[0]!.attempts).toBe(3);
    expect(generator.attempts).toBe(3);
  });

  it('最終失敗は generation_log に記録され、ジョブは throw しない (基準9-5)', async () => {
    const generator = new FlakyGenerator(Number.MAX_SAFE_INTEGER); // 常に失敗
    const db = createDb(':memory:');
    const result = await runGenerationJob(jobDeps(generator, db), {
      count: 2,
      languageWeights: { kotlin: 1, typescript: 0, sql: 0 },
      difficultyWeights: { easy: 1, medium: 0, hard: 0 },
    });
    // throw せず結果として返る(アプリは落ちない)
    expect(result.failed).toBe(2);
    expect(result.items.every((i) => i.error?.includes('simulated LLM failure'))).toBe(true);

    const rows = db.prepare("SELECT * FROM generation_log WHERE status = 'failed'").all();
    expect(rows).toHaveLength(2);
  });

  it('一部の失敗が残りの生成を止めない', async () => {
    let call = 0;
    const generator: ProblemGenerator = {
      async generateProblem(difficulty) {
        call += 1;
        // 1問目(リトライ含め3回)は失敗、2問目は成功
        if (call <= 3) throw new Error('boom');
        return { ...sumOfTwoProblem, difficulty };
      },
    };
    const db = createDb(':memory:');
    const result = await runGenerationJob(jobDeps(generator, db), {
      count: 2,
      languageWeights: { kotlin: 1, typescript: 0, sql: 0 },
      difficultyWeights: { easy: 1, medium: 0, hard: 0 },
    });
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(1);
  });
});

describe('feature9-generation: スケジュール設定と API (基準9-2/9-3/9-4)', () => {
  it('スケジュール設定が PUT で更新でき DB に永続化される (基準9-3)', async () => {
    const db = createDb(':memory:');
    const { app } = createTestApp({ db });
    const res = await putJson(app, '/api/settings', {
      generation: {
        enabled: true,
        time: '06:30',
        count: 3,
        languageWeights: { kotlin: 5, sql: 2 },
        difficultyWeights: { hard: 0 },
      },
    });
    expect(res.status).toBe(200);
    expect(res.json.data.generation.enabled).toBe(true);
    expect(res.json.data.generation.time).toBe('06:30');
    expect(res.json.data.generation.count).toBe(3);
    expect(res.json.data.generation.languageWeights.kotlin).toBe(5);
    expect(res.json.data.generation.difficultyWeights.hard).toBe(0);
    // 未指定の重みはデフォルト維持
    expect(res.json.data.generation.languageWeights.typescript).toBe(1);

    // 永続化(別 app インスタンス)
    const { app: app2 } = createTestApp({ db });
    const fetched = await getJson(app2, '/api/settings');
    expect(fetched.json.data.generation.time).toBe('06:30');
  });

  it('不正な時刻形式は 400', async () => {
    const { app } = createTestApp();
    const res = await putJson(app, '/api/settings', { generation: { time: '25:99' } });
    expect(res.status).toBe(400);
  });

  it('手動トリガー(今すぐ生成)がスケジューラと同じ生成フローを通る (基準9-4)', async () => {
    const { app, db } = createTestApp({ generationRetryDelayMs: 0 });
    await putJson(app, '/api/settings', {
      generation: {
        count: 2,
        languageWeights: { kotlin: 1, typescript: 0, sql: 0 },
      },
    });
    const { status, json } = await postJson(app, '/api/generation/run-now', {});
    expect(status).toBe(200);
    expect(json.data.requested).toBe(2);
    expect(json.data.succeeded).toBe(2);

    // 問題 DB に保存され一覧に出る + 成功が generation_log に記録される
    const list = await getJson(app, '/api/problems?language=kotlin');
    expect(list.json.data.total).toBe(2);
    const logs = db.prepare("SELECT * FROM generation_log WHERE status = 'success'").all();
    expect(logs).toHaveLength(2);
  });

  it('Langfuse ON のとき生成の LLM 呼び出しが計装される(手動トリガー経由)', async () => {
    const started: GenerationStart[] = [];
    const spyTracer: LlmTracer = {
      generation(start) {
        started.push(start);
        return { end() {}, error() {} };
      },
    };
    let factoryCalls = 0;
    // tracer を実際に使う生成器
    const generator: ProblemGenerator = {
      async generateProblem(difficulty, options) {
        const gen = options?.tracer?.generation({
          traceName: `codekata-forge/generate/${options?.language ?? 'kotlin'}`,
          name: 'generate-problem',
          model: 'fake',
          input: [],
        });
        gen?.end({ output: 'ok' });
        return { ...sumOfTwoProblem, difficulty };
      },
    };
    const { app } = createTestApp({
      generator,
      generationRetryDelayMs: 0,
      tracerFactory: () => {
        factoryCalls += 1;
        return spyTracer;
      },
    });
    await putJson(app, '/api/settings', {
      integrations: { langfuse: { enabled: true, publicKey: 'pk', secretKey: 'sk' } },
      generation: { count: 1 },
    });
    await postJson(app, '/api/generation/run-now', {});
    expect(factoryCalls).toBeGreaterThan(0);
    expect(started).toHaveLength(1);
    expect(started[0]!.traceName).toMatch(/^codekata-forge\/generate\//);
  });
});

describe('feature9-generation: スケジューラ (基準9-2)', () => {
  it('computeCronExpression は HH:MM を cron 式に変換する', () => {
    expect(computeCronExpression('07:00')).toBe('0 7 * * *');
    expect(computeCronExpression('23:45')).toBe('45 23 * * *');
    expect(() => computeCronExpression('7時')).toThrow();
  });

  function fakeCron() {
    const scheduled: Array<{ expression: string; fn: () => void; stopped: boolean }> = [];
    const cron: CronLike = {
      schedule(expression, fn): CronTask {
        const entry = { expression, fn, stopped: false };
        scheduled.push(entry);
        return {
          stop() {
            entry.stopped = true;
          },
        };
      },
    };
    return { cron, scheduled };
  }

  it('設定が有効なら設定時刻でスケジュールされ、変更で組み直される', () => {
    const db = createDb(':memory:');
    const { cron, scheduled } = fakeCron();
    const runJob = vi.fn().mockResolvedValue({});
    const scheduler = createScheduler({ db, cron, runJob });

    // 無効(デフォルト) → スケジュールなし
    scheduler.refresh();
    expect(scheduler.currentExpression()).toBeNull();
    expect(scheduled).toHaveLength(0);

    // 有効化 → スケジュールされる
    updateSettings(db, { generation: { enabled: true, time: '05:15' } });
    scheduler.refresh();
    expect(scheduler.currentExpression()).toBe('15 5 * * *');
    expect(scheduled).toHaveLength(1);

    // 時刻変更 → 旧タスク停止 + 新タスク
    updateSettings(db, { generation: { time: '09:00' } });
    scheduler.refresh();
    expect(scheduled[0]!.stopped).toBe(true);
    expect(scheduler.currentExpression()).toBe('0 9 * * *');

    // 無効化 → 停止
    updateSettings(db, { generation: { enabled: false } });
    scheduler.refresh();
    expect(scheduled[1]!.stopped).toBe(true);
    expect(scheduler.currentExpression()).toBeNull();
  });

  it('cron 発火時にジョブが実行され、ジョブの失敗でも例外が漏れない (基準9-5)', async () => {
    const db = createDb(':memory:');
    updateSettings(db, { generation: { enabled: true, time: '05:15' } });
    const { cron, scheduled } = fakeCron();
    const runJob = vi.fn().mockRejectedValue(new Error('job exploded'));
    const scheduler = createScheduler({ db, cron, runJob });
    scheduler.refresh();

    // cron 発火をシミュレート — 同期的に throw しない
    expect(() => scheduled[0]!.fn()).not.toThrow();
    await vi.waitFor(() => expect(runJob).toHaveBeenCalledTimes(1));
  });

  it('PUT /api/settings が onSettingsChanged を呼ぶ(スケジューラ再読込の配線)', async () => {
    const onSettingsChanged = vi.fn();
    const { app } = createTestApp({ onSettingsChanged });
    await putJson(app, '/api/settings', { generation: { enabled: true } });
    expect(onSettingsChanged).toHaveBeenCalledTimes(1);
  });
});
