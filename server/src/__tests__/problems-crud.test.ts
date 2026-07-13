import { describe, expect, it } from 'vitest';
import { sumOfTwoProblem, reverseStringProblem, maxOfArrayProblem } from '../fixtures.js';
import { createTestApp, deleteJson, getJson, postJson } from './helpers.js';

// 機能2: 問題DB保存/取得
describe('problems-crud', () => {
  it('POST /api/problems saves a problem and returns 201 with an id', async () => {
    const { app } = createTestApp();
    const { status, json } = await postJson(app, '/api/problems', sumOfTwoProblem);
    expect(status).toBe(201);
    expect(json.success).toBe(true);
    expect(json.data.id).toBeTypeOf('number');
    expect(json.data.title).toBe(sumOfTwoProblem.title);
  });

  it('rejects an invalid problem body with 400', async () => {
    const { app } = createTestApp();
    const { status, json } = await postJson(app, '/api/problems', { title: '' });
    expect(status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error).toBeTypeOf('string');
  });

  it('GET /api/problems returns a paginated list', async () => {
    const { app } = createTestApp();
    for (let i = 0; i < 25; i++) {
      await postJson(app, '/api/problems', { ...sumOfTwoProblem, title: `問題${i}` });
    }
    const page1 = await getJson(app, '/api/problems?page=1&limit=20');
    expect(page1.status).toBe(200);
    expect(page1.json.data.items).toHaveLength(20);
    expect(page1.json.data.total).toBe(25);
    const page2 = await getJson(app, '/api/problems?page=2&limit=20');
    expect(page2.json.data.items).toHaveLength(5);
  });

  it('GET /api/problems/:id returns the problem; unknown id returns 404', async () => {
    const { app } = createTestApp();
    const created = await postJson(app, '/api/problems', sumOfTwoProblem);
    const found = await getJson(app, `/api/problems/${created.json.data.id}`);
    expect(found.status).toBe(200);
    expect(found.json.data.id).toBe(created.json.data.id);

    const missing = await getJson(app, '/api/problems/99999');
    expect(missing.status).toBe(404);
    expect(missing.json.success).toBe(false);
  });

  it('filters by difficulty (テーマタグ化でカテゴリフィルタは廃止)', async () => {
    const { app } = createTestApp();
    await postJson(app, '/api/problems', { ...sumOfTwoProblem, difficulty: 'easy' });
    await postJson(app, '/api/problems', { ...reverseStringProblem, difficulty: 'medium' });
    await postJson(app, '/api/problems', { ...maxOfArrayProblem, theme: '配列の走査', difficulty: 'easy' });

    const filtered = await getJson(app, '/api/problems?difficulty=easy');
    expect(filtered.status).toBe(200);
    expect(filtered.json.data.items).toHaveLength(2);
    expect(filtered.json.data.items.every((p: { difficulty: string }) => p.difficulty === 'easy')).toBe(true);
    // テーマは自由記述タグとして保存される
    expect(filtered.json.data.items[0].theme).toBe('配列の走査');
  });

  it('DELETE /api/problems/:id removes the problem; subsequent GET returns 404', async () => {
    const { app } = createTestApp();
    const created = await postJson(app, '/api/problems', sumOfTwoProblem);
    const id = created.json.data.id;

    const del = await deleteJson(app, `/api/problems/${id}`);
    expect(del.status).toBe(200);
    expect(del.json.success).toBe(true);

    const after = await getJson(app, `/api/problems/${id}`);
    expect(after.status).toBe(404);

    const delAgain = await deleteJson(app, `/api/problems/${id}`);
    expect(delAgain.status).toBe(404);
  });

  it('round-trips every field without data loss', async () => {
    const { app } = createTestApp();
    const created = await postJson(app, '/api/problems', sumOfTwoProblem);
    const fetched = await getJson(app, `/api/problems/${created.json.data.id}`);
    const p = fetched.json.data;
    expect(p.title).toBe(sumOfTwoProblem.title);
    expect(p.description).toBe(sumOfTwoProblem.description);
    expect(p.theme).toBe(sumOfTwoProblem.theme);
    expect(p.difficulty).toBe(sumOfTwoProblem.difficulty);
    expect(p.starterCode).toBe(sumOfTwoProblem.starterCode);
    expect(p.testCases).toEqual(sumOfTwoProblem.testCases);
    expect(p.solutionCode).toBe(sumOfTwoProblem.solutionCode);
    expect(p.explanation).toBe(sumOfTwoProblem.explanation);
  });
});
