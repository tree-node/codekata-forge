import { describe, expect, it } from 'vitest';
import { sumOfTwoProblem, reverseStringProblem } from '../fixtures.js';
import { createTestApp, getJson, postJson } from './helpers.js';

const FIXED_NOW = new Date('2026-07-11T12:00:00.000Z');

// 機能7: ダッシュボード
describe('stats-dashboard', () => {
  it('returns an empty-but-valid payload when there is no data', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const { status, json } = await getJson(app, '/api/stats');
    expect(status).toBe(200);
    expect(json.success).toBe(true);
    const d = json.data;
    expect(d.totalSubmissions).toBe(0);
    expect(d.accuracy).toBe(0);
    expect(d.todayReviewCount).toBe(0);
    expect(d.daily).toHaveLength(30);
    expect(d.history).toEqual([]);
    expect(d.byLanguage.every((c: { total: number }) => c.total === 0)).toBe(true);
  });

  it('aggregates totals, accuracy and today review count', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const p1 = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    const p2 = (await postJson(app, '/api/problems', reverseStringProblem)).json.data.id;

    await postJson(app, '/api/submissions', { problemId: p1, code: 'correct' });
    await postJson(app, '/api/submissions', { problemId: p2, code: 'WRONG' });
    await postJson(app, '/api/submissions', { problemId: p2, code: 'correct now' });

    const { json } = await getJson(app, '/api/stats');
    const d = json.data;
    expect(d.totalSubmissions).toBe(3);
    expect(d.accepted).toBe(2);
    expect(d.accuracy).toBeCloseTo(2 / 3);
    // p2 は初回不正解 → 復習日は明日なので今日の残数は 0
    expect(d.todayReviewCount).toBe(0);
  });

  it('reports daily counts for the last 30 days', async () => {
    // 提出の created_at は実時間で記録されるため、このテストは now を固定しない
    const { app } = createTestApp();
    const p1 = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    await postJson(app, '/api/submissions', { problemId: p1, code: 'correct' });
    await postJson(app, '/api/submissions', { problemId: p1, code: 'WRONG' });

    const { json } = await getJson(app, '/api/stats');
    const daily = json.data.daily;
    expect(daily).toHaveLength(30);
    const totalCount = daily.reduce((acc: number, d: { count: number }) => acc + d.count, 0);
    expect(totalCount).toBe(2);
    // 最終日(今日)に2件計上されている
    expect(daily[29].count).toBe(2);
  });

  it('reports per-language and per-difficulty accuracy (テーマタグ化でカテゴリ別は言語別に変更)', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const mathId = (
      await postJson(app, '/api/problems', { ...sumOfTwoProblem, difficulty: 'easy' })
    ).json.data.id;
    const strId = (
      await postJson(app, '/api/problems', {
        ...reverseStringProblem,
        language: 'typescript',
        difficulty: 'hard',
      })
    ).json.data.id;

    await postJson(app, '/api/submissions', { problemId: mathId, code: 'correct' });
    await postJson(app, '/api/submissions', { problemId: strId, code: 'WRONG' });
    await postJson(app, '/api/submissions', { problemId: strId, code: 'WRONG again' });

    const { json } = await getJson(app, '/api/stats');
    const math = json.data.byLanguage.find((c: { language: string }) => c.language === 'kotlin');
    expect(math.total).toBe(1);
    expect(math.accuracy).toBe(1);
    const str = json.data.byLanguage.find((c: { language: string }) => c.language === 'typescript');
    expect(str.total).toBe(2);
    expect(str.accuracy).toBe(0);

    const easy = json.data.byDifficulty.find((d: { difficulty: string }) => d.difficulty === 'easy');
    expect(easy.accuracy).toBe(1);
    const hard = json.data.byDifficulty.find((d: { difficulty: string }) => d.difficulty === 'hard');
    expect(hard.accuracy).toBe(0);
  });

  it('returns history sorted newest first', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const p1 = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    await postJson(app, '/api/submissions', { problemId: p1, code: 'first' });
    await postJson(app, '/api/submissions', { problemId: p1, code: 'WRONG second' });
    await postJson(app, '/api/submissions', { problemId: p1, code: 'third' });

    const { json } = await getJson(app, '/api/stats');
    const history = json.data.history;
    expect(history).toHaveLength(3);
    expect(history[0].id).toBeGreaterThan(history[1].id);
    expect(history[1].id).toBeGreaterThan(history[2].id);
    expect(history[0].problemTitle).toBe(sumOfTwoProblem.title);
    expect(history[0].status).toBe('accepted');
    expect(history[1].status).toBe('wrong_answer');
  });
});
