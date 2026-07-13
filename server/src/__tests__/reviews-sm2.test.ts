import { describe, expect, it } from 'vitest';
import { addDays, applySm2, initialSm2State, toDateString } from '../services/sm2.js';
import { sumOfTwoProblem } from '../fixtures.js';
import { createTestApp, getJson, postJson } from './helpers.js';

const FIXED_NOW = new Date('2026-07-11T12:00:00.000Z');
const TODAY = toDateString(FIXED_NOW); // 2026-07-11
const TOMORROW = addDays(TODAY, 1); // 2026-07-12

async function createProblem(app: Parameters<typeof postJson>[0]): Promise<number> {
  const created = await postJson(app, '/api/problems', sumOfTwoProblem);
  return created.json.data.id;
}

// 機能6: 復習スケジューリング (SM-2)
describe('reviews-sm2: algorithm', () => {
  it('starts with next-day review', () => {
    const s = initialSm2State();
    expect(s.interval).toBe(1);
    expect(s.repetition).toBe(1);
    expect(s.easinessFactor).toBe(2.5);
  });

  it('extends the interval for quality >= 3', () => {
    let s = initialSm2State();
    const afterGood = applySm2(s, 4);
    expect(afterGood.interval).toBeGreaterThan(s.interval);
    const afterSecondGood = applySm2(afterGood, 4);
    expect(afterSecondGood.interval).toBeGreaterThan(afterGood.interval);
  });

  it('resets the interval for quality <= 2', () => {
    let s = initialSm2State();
    s = applySm2(s, 5);
    s = applySm2(s, 5);
    expect(s.interval).toBeGreaterThan(1);
    const afterFail = applySm2(s, 2);
    expect(afterFail.interval).toBe(1);
    expect(afterFail.repetition).toBe(1);
  });

  it('updates the easiness factor and clamps it at 1.3', () => {
    let s = initialSm2State();
    const afterFive = applySm2(s, 5);
    expect(afterFive.easinessFactor).toBeCloseTo(2.6);
    let low = initialSm2State();
    for (let i = 0; i < 10; i++) low = applySm2(low, 1);
    expect(low.easinessFactor).toBeCloseTo(1.3);
  });
});

describe('reviews-sm2: api', () => {
  it('schedules a first-wrong problem for tomorrow', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const problemId = await createProblem(app);
    await postJson(app, '/api/submissions', { problemId, code: 'WRONG fun main() {}' });

    const review = await getJson(app, `/api/reviews/${problemId}`);
    expect(review.status).toBe(200);
    expect(review.json.data.nextReviewDate).toBe(TOMORROW);
    expect(review.json.data.interval).toBe(1);
    expect(review.json.data.easinessFactor).toBe(2.5);
    expect(review.json.data.repetition).toBe(1);
  });

  it('does not enqueue a problem accepted on first try', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const problemId = await createProblem(app);
    await postJson(app, '/api/submissions', { problemId, code: 'fun main() { /* correct */ }' });

    const review = await getJson(app, `/api/reviews/${problemId}`);
    expect(review.status).toBe(404);
  });

  it('GET /api/reviews/today returns problems due today (including overdue)', async () => {
    // 昨日が復習日になるよう、提出時刻を2日前に固定する
    let currentNow = new Date('2026-07-09T12:00:00.000Z');
    const { app } = createTestApp({ now: () => currentNow });
    const problemId = await createProblem(app);
    await postJson(app, '/api/submissions', { problemId, code: 'WRONG' });

    // 提出直後(当日)はまだ復習対象ではない
    let today = await getJson(app, '/api/reviews/today');
    expect(today.json.data).toHaveLength(0);

    // 2日後: 復習日(7/10)を過ぎているので対象になる
    currentNow = FIXED_NOW;
    today = await getJson(app, '/api/reviews/today');
    expect(today.json.data).toHaveLength(1);
    expect(today.json.data[0].problemId).toBe(problemId);
    expect(today.json.data[0].problem.title).toBe(sumOfTwoProblem.title);
  });

  it('grading with quality >= 3 extends the interval; <= 2 resets it', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const problemId = await createProblem(app);
    await postJson(app, '/api/submissions', { problemId, code: 'WRONG' });

    const good = await postJson(app, `/api/reviews/${problemId}`, { quality: 4 });
    expect(good.status).toBe(200);
    expect(good.json.data.interval).toBeGreaterThan(1);
    expect(good.json.data.nextReviewDate).toBe(addDays(TODAY, good.json.data.interval));
    const intervalAfterGood = good.json.data.interval;

    const bad = await postJson(app, `/api/reviews/${problemId}`, { quality: 2 });
    expect(bad.json.data.interval).toBe(1);
    expect(bad.json.data.interval).toBeLessThan(intervalAfterGood);
    expect(bad.json.data.nextReviewDate).toBe(TOMORROW);
  });

  it('persists SM-2 results and serves them via GET /api/reviews/:problemId', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const problemId = await createProblem(app);
    await postJson(app, '/api/submissions', { problemId, code: 'WRONG' });
    await postJson(app, `/api/reviews/${problemId}`, { quality: 5 });

    const review = await getJson(app, `/api/reviews/${problemId}`);
    expect(review.status).toBe(200);
    const r = review.json.data;
    expect(r.nextReviewDate).toBeTypeOf('string');
    expect(r.interval).toBeTypeOf('number');
    expect(r.easinessFactor).toBeTypeOf('number');
    expect(r.repetition).toBeTypeOf('number');
    expect(r.easinessFactor).toBeCloseTo(2.6);
    expect(r.repetition).toBe(2);
  });

  it('rejects an invalid quality with 400 and unknown problem with 404', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const problemId = await createProblem(app);
    await postJson(app, '/api/submissions', { problemId, code: 'WRONG' });

    const invalid = await postJson(app, `/api/reviews/${problemId}`, { quality: 6 });
    expect(invalid.status).toBe(400);

    const missing = await postJson(app, '/api/reviews/99999', { quality: 3 });
    expect(missing.status).toBe(404);
  });

  it('a repeat wrong submission does not reset an existing review state', async () => {
    const { app } = createTestApp({ now: () => FIXED_NOW });
    const problemId = await createProblem(app);
    await postJson(app, '/api/submissions', { problemId, code: 'WRONG' });
    await postJson(app, `/api/reviews/${problemId}`, { quality: 4 });
    const before = await getJson(app, `/api/reviews/${problemId}`);

    await postJson(app, '/api/submissions', { problemId, code: 'WRONG again' });
    const after = await getJson(app, `/api/reviews/${problemId}`);
    expect(after.json.data).toEqual(before.json.data);
  });
});
