import { describe, expect, it } from 'vitest';
import { sumOfTwoProblem } from '../fixtures.js';
import { createTestApp, getJson, postJson } from './helpers.js';

const DAY1 = new Date('2026-07-12T12:00:00.000Z');
const DAY2 = new Date('2026-07-13T12:00:00.000Z');

// 機能15: 問題一覧の解答状況とフィルタ
describe('feature15-ui: 解答状況 (未着手/正解/要復習)', () => {
  it('提出なし=untouched → 不正解=review → 正解=solved → 復習期日到来=review と遷移する', async () => {
    let currentNow = DAY1;
    const { app } = createTestApp({ now: () => currentNow });
    const id = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;

    async function status(): Promise<string> {
      const { json } = await getJson(app, '/api/problems');
      return json.data.items.find((p: { id: number }) => p.id === id).status;
    }

    // 提出なし
    expect(await status()).toBe('untouched');

    // 不正解を提出 → 復習待ち(要復習)
    await postJson(app, '/api/submissions', { problemId: id, code: 'WRONG' });
    expect(await status()).toBe('review');

    // 正解を提出 → 正解(復習日はまだ来ていない)
    await postJson(app, '/api/submissions', { problemId: id, code: 'fun main() {}' });
    expect(await status()).toBe('solved');

    // 復習期日が来たら要復習に戻る
    currentNow = DAY2;
    expect(await status()).toBe('review');
  });

  it('language / graderType / status を含む複合フィルタが動作する', async () => {
    const { app } = createTestApp({ now: () => DAY1 });
    const make = async (overrides: object) =>
      (await postJson(app, '/api/problems', { ...sumOfTwoProblem, ...overrides })).json.data
        .id as number;

    const a = await make({ title: 'A', category: 'array', difficulty: 'easy' });
    const b = await make({ title: 'B', category: 'string', difficulty: 'hard', language: 'typescript' });
    const c = await make({ title: 'C', category: 'math', difficulty: 'easy', graderType: 'result-set' });

    async function ids(query: string): Promise<number[]> {
      const { json } = await getJson(app, `/api/problems?${query}`);
      return json.data.items.map((p: { id: number }) => p.id).sort();
    }

    expect(await ids('difficulty=easy&language=kotlin')).toEqual([a, c].sort());
    expect(await ids('difficulty=easy&graderType=result-set')).toEqual([c]);
    expect(await ids('language=typescript')).toEqual([b]);
    expect(await ids('language=kotlin&difficulty=hard')).toEqual([]);

    // A だけ正解にして status を組み合わせる
    await postJson(app, '/api/submissions', { problemId: a, code: 'fun main() {}' });
    expect(await ids('status=solved')).toEqual([a]);
    expect(await ids('status=untouched&difficulty=easy')).toEqual([c]);
    expect(await ids('status=untouched&language=typescript')).toEqual([b]);
  });

  it('不正なフィルタ値は 400', async () => {
    const { app } = createTestApp();
    expect((await getJson(app, '/api/problems?language=cobol')).status).toBe(400);
    expect((await getJson(app, '/api/problems?graderType=nope')).status).toBe(400);
    expect((await getJson(app, '/api/problems?status=nope')).status).toBe(400);
  });
});

describe('feature15-ui: 提出履歴タブ用 API', () => {
  it('GET /api/submissions?problemId= で問題単位の履歴だけ返る', async () => {
    const { app } = createTestApp({ now: () => DAY1 });
    const p1 = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    const p2 = (await postJson(app, '/api/problems', { ...sumOfTwoProblem, title: '別問題' })).json
      .data.id;
    await postJson(app, '/api/submissions', { problemId: p1, code: 'WRONG' });
    await postJson(app, '/api/submissions', { problemId: p1, code: 'fun main() {}' });
    await postJson(app, '/api/submissions', { problemId: p2, code: 'WRONG' });

    const { json } = await getJson(app, `/api/submissions?problemId=${p1}`);
    expect(json.data).toHaveLength(2);
    expect(json.data.every((s: { problemId: number }) => s.problemId === p1)).toBe(true);
    // 新しい順
    expect(json.data[0].status).toBe('accepted');

    expect((await getJson(app, '/api/submissions?problemId=abc')).status).toBe(400);
  });
});
