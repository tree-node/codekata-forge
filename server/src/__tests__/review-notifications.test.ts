import { describe, expect, it, vi } from 'vitest';
import { createDb } from '../db.js';
import { createScheduler } from '../services/scheduler.js';
import type { CronLike, CronTask } from '../services/scheduler.js';
import { runReviewDigestJob } from '../services/reviewNotifier.js';
import { updateSettings } from '../services/settings.js';
import type { TodoistClient, TodoistTaskArgs } from '../integrations/todoist.js';
import { sumOfTwoProblem, reverseStringProblem } from '../fixtures.js';
import { createTestApp, getJson, postJson, putJson } from './helpers.js';

const YESTERDAY_NOW = new Date('2026-07-11T12:00:00.000Z');
const TODAY_NOW = new Date('2026-07-12T12:00:00.000Z');

class FakeTodoist implements TodoistClient {
  calls: TodoistTaskArgs[] = [];
  factoryCalls = 0;
  failWith: Error | null = null;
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

// 機能11: 復習通知
describe('feature11-notifications: 期限超過の区別 (基準11-2)', () => {
  it('/api/reviews/today が期限超過フラグを返す(過去日=true、当日=false)', async () => {
    let currentNow = YESTERDAY_NOW;
    const { app } = createTestApp({ now: () => currentNow });

    // 昨日不正解 → 復習日は今日(7/12) = 当日なので超過ではない
    const p1 = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    await postJson(app, '/api/submissions', { problemId: p1, code: 'WRONG' });

    currentNow = TODAY_NOW;
    const { json } = await getJson(app, '/api/reviews/today');
    const r1 = json.data.find((r: { problemId: number }) => r.problemId === p1);
    expect(r1.isOverdue).toBe(false);
    expect(r1.nextReviewDate).toBe('2026-07-12');
  });

  it('復習予定日を過ぎた問題は isOverdue=true', async () => {
    let currentNow = YESTERDAY_NOW;
    const { app, db } = createTestApp({ now: () => currentNow });
    const p1 = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    await postJson(app, '/api/submissions', { problemId: p1, code: 'WRONG' });

    // 復習日を過去(7/10)に書き換える
    const repo = await import('../repo.js');
    repo.upsertReview(db, {
      problemId: p1,
      nextReviewDate: '2026-07-10',
      interval: 1,
      easinessFactor: 2.5,
      repetition: 1,
    });

    currentNow = TODAY_NOW;
    const { json } = await getJson(app, '/api/reviews/today');
    expect(json.data).toHaveLength(1);
    expect(json.data[0].isOverdue).toBe(true);
  });
});

describe('feature11-notifications: スケジューラの日次通知 (基準11-3)', () => {
  it('Todoist ON のとき通知時刻でスケジュールされ、OFF ならされない', () => {
    const db = createDb(':memory:');
    const { cron, scheduled } = fakeCron();
    const runJob = vi.fn().mockResolvedValue({});
    const runReviewDigest = vi.fn().mockResolvedValue({ status: 'sent' });
    const scheduler = createScheduler({ db, cron, runJob, runReviewDigest });

    // OFF(デフォルト) → 通知ジョブなし
    scheduler.refresh();
    expect(scheduler.reviewDigestExpression()).toBeNull();

    // ON + 通知時刻 → スケジュールされる
    updateSettings(db, {
      integrations: { todoist: { enabled: true, notifyTime: '08:30' } },
    });
    scheduler.refresh();
    expect(scheduler.reviewDigestExpression()).toBe('30 8 * * *');

    // 発火でジョブが呼ばれる
    const digestEntry = scheduled.find((s) => s.expression === '30 8 * * *')!;
    digestEntry.fn();
    expect(runReviewDigest).toHaveBeenCalledTimes(1);

    // OFF に戻すと停止
    updateSettings(db, { integrations: { todoist: { enabled: false } } });
    scheduler.refresh();
    expect(scheduler.reviewDigestExpression()).toBeNull();
    expect(digestEntry.stopped).toBe(true);
  });

  it('生成ジョブと通知ジョブは独立してスケジュールされる', () => {
    const db = createDb(':memory:');
    updateSettings(db, {
      generation: { enabled: true, time: '07:00' },
      integrations: { todoist: { enabled: true, notifyTime: '08:00' } },
    });
    const { cron, scheduled } = fakeCron();
    const scheduler = createScheduler({
      db,
      cron,
      runJob: vi.fn().mockResolvedValue({}),
      runReviewDigest: vi.fn().mockResolvedValue({}),
    });
    scheduler.refresh();
    expect(scheduler.currentExpression()).toBe('0 7 * * *');
    expect(scheduler.reviewDigestExpression()).toBe('0 8 * * *');
    expect(scheduled).toHaveLength(2);
  });

  it('通知ジョブの失敗はアプリを落とさない(基準10-7 続き)', async () => {
    const db = createDb(':memory:');
    updateSettings(db, { integrations: { todoist: { enabled: true } } });
    const { cron, scheduled } = fakeCron();
    const runReviewDigest = vi.fn().mockRejectedValue(new Error('digest exploded'));
    const scheduler = createScheduler({
      db,
      cron,
      runJob: vi.fn().mockResolvedValue({}),
      runReviewDigest,
    });
    scheduler.refresh();
    expect(() => scheduled[0]!.fn()).not.toThrow();
    await vi.waitFor(() => expect(runReviewDigest).toHaveBeenCalled());
  });
});

describe('feature11-notifications: 1タスク集約と冪等性 (基準11-3/11-4)', () => {
  async function setupDueReviews(todoist: FakeTodoist) {
    let currentNow = YESTERDAY_NOW;
    const { app, db } = createTestApp({
      todoistClientFactory: todoist.factory,
      now: () => currentNow,
    });
    await putJson(app, '/api/settings', {
      integrations: { todoist: { enabled: true, apiToken: 'tok-1' } },
    });
    // 復習対象を2問作る
    for (const fixture of [sumOfTwoProblem, reverseStringProblem]) {
      const id = (await postJson(app, '/api/problems', fixture)).json.data.id;
      await postJson(app, '/api/submissions', { problemId: id, code: 'WRONG' });
    }
    currentNow = TODAY_NOW;
    return { app, db, setNow: (d: Date) => (currentNow = d) };
  }

  it('複数の復習対象が1タスクにまとまる(問題ごとに乱発しない)', async () => {
    const todoist = new FakeTodoist();
    const { db } = await setupDueReviews(todoist);

    const result = await runReviewDigestJob({
      db,
      clientFactory: todoist.factory,
      now: () => TODAY_NOW,
    });
    expect(result.status).toBe('sent');
    // 2問 → タスクは1件だけ
    expect(todoist.calls).toHaveLength(1);
    expect(todoist.calls[0]!.content).toBe('📋 今日の復習: 2 件');
    expect(todoist.calls[0]!.description).toContain(sumOfTwoProblem.title);
    expect(todoist.calls[0]!.description).toContain(reverseStringProblem.title);
  });

  it('同じ日に何度実行しても通知は1回だけ(冪等性、基準11-4)', async () => {
    const todoist = new FakeTodoist();
    const { db } = await setupDueReviews(todoist);
    const deps = { db, clientFactory: todoist.factory, now: () => TODAY_NOW };

    expect((await runReviewDigestJob(deps)).status).toBe('sent');
    expect((await runReviewDigestJob(deps)).status).toBe('skipped');
    expect((await runReviewDigestJob(deps)).status).toBe('skipped');
    expect(todoist.calls).toHaveLength(1);

    // 翌日になれば再度送られる(日付単位の冪等性)
    const nextDay = { ...deps, now: () => new Date('2026-07-13T12:00:00.000Z') };
    expect((await runReviewDigestJob(nextDay)).status).toBe('sent');
    expect(todoist.calls).toHaveLength(2);
  });

  it('OFF のときスケジューラ経由でも Todoist は呼ばれない(基準10-5 続き)', async () => {
    const todoist = new FakeTodoist();
    const { app, db } = await setupDueReviews(todoist);
    await putJson(app, '/api/settings', { integrations: { todoist: { enabled: false } } });

    const result = await runReviewDigestJob({
      db,
      clientFactory: todoist.factory,
      now: () => TODAY_NOW,
    });
    expect(result.status).toBe('skipped');
    expect(todoist.factoryCalls).toBe(0);
    expect(todoist.calls).toHaveLength(0);
  });

  it('Todoist 失敗時も復習 API は正常に動く(基準: 復習機能を壊さない)', async () => {
    const todoist = new FakeTodoist();
    todoist.failWith = new Error('Todoist down');
    const { app, db } = await setupDueReviews(todoist);

    const result = await runReviewDigestJob({
      db,
      clientFactory: todoist.factory,
      now: () => TODAY_NOW,
    });
    expect(result.status).toBe('failed');

    const reviews = await getJson(app, '/api/reviews/today');
    expect(reviews.status).toBe(200);
    expect(reviews.json.data).toHaveLength(2);
  });
});
