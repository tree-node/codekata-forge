import { describe, expect, it } from 'vitest';
import { createTestApp, failingGenerator, postJson } from './helpers.js';

// 機能1: 問題自動生成API
describe('problem-generation', () => {
  it('POST /api/problems/generate returns a structured problem', async () => {
    const { app, generator } = createTestApp();
    const { status, json } = await postJson(app, '/api/problems/generate', {
      category: 'array',
      difficulty: 'easy',
    });
    expect(status).toBe(200);
    expect(json.success).toBe(true);
    const p = json.data;
    expect(p.title).toBeTypeOf('string');
    expect(p.title.length).toBeGreaterThan(0);
    expect(p.description).toBeTypeOf('string');
    expect(p.description.length).toBeGreaterThan(0);
    expect(p.starterCode).toBeTypeOf('string');
    expect(Array.isArray(p.testCases)).toBe(true);
    expect(p.testCases.length).toBeGreaterThanOrEqual(3);
    for (const tc of p.testCases) {
      expect(tc).toHaveProperty('input');
      expect(tc).toHaveProperty('expectedOutput');
      expect(tc).toHaveProperty('description');
    }
    expect(p.solutionCode).toBeTypeOf('string');
    expect(p.explanation).toBeTypeOf('string');
    // テーマタグ化: 生成の指定は難易度(+言語・問題タイプ)のみ。カテゴリは廃止
    expect(generator.calls).toHaveLength(1);
    expect(generator.calls[0]!.difficulty).toBe('easy');
    expect(generator.calls[0]!.options?.language).toBe('kotlin');
  });

  it.each(['easy', 'medium', 'hard'])('accepts difficulty %s', async (difficulty) => {
    const { app } = createTestApp();
    const { status } = await postJson(app, '/api/problems/generate', { difficulty });
    expect(status).toBe(200);
  });

  it('rejects an invalid difficulty with 400', async () => {
    const { app } = createTestApp();
    const { status, json } = await postJson(app, '/api/problems/generate', {
      difficulty: 'extreme',
    });
    expect(status).toBe(400);
    expect(json.success).toBe(false);
  });

  it('rejects missing parameters with 400', async () => {
    const { app } = createTestApp();
    const { status } = await postJson(app, '/api/problems/generate', {});
    expect(status).toBe(400);
  });

  // UI改善: 進捗ストリーミング付き生成(SSE)
  describe('POST /api/problems/generate/stream (SSE)', () => {
    async function postStream(app: import('hono').Hono, body: unknown) {
      const res = await app.request('/api/problems/generate/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, contentType: res.headers.get('content-type'), text: await res.text() };
    }

    it('done イベントで生成された問題(language/graderType 付き)が届く', async () => {
      const { app } = createTestApp();
      const { status, contentType, text } = await postStream(app, {
        difficulty: 'easy',
        language: 'sql',
      });
      expect(status).toBe(200);
      expect(contentType).toContain('text/event-stream');
      expect(text).toContain('event: done');
      const data = /event: done\ndata: (.*)/.exec(text)![1]!;
      const problem = JSON.parse(data);
      expect(problem.title.length).toBeGreaterThan(0);
      expect(problem.language).toBe('sql');
      expect(problem.graderType).toBe('result-set');
    });

    it('LLM 失敗は error イベント(retryable)で通知される', async () => {
      const { app } = createTestApp({ generator: failingGenerator() });
      const { status, text } = await postStream(app, { difficulty: 'easy' });
      expect(status).toBe(200); // ストリーム自体は開始される
      expect(text).toContain('event: error');
      expect(text).toContain('"retryable":true');
    });

    it('パラメータ不正はストリーム開始前に 400 を返す', async () => {
      const { app } = createTestApp();
      const { status } = await postStream(app, { difficulty: 'extreme' });
      expect(status).toBe(400);
    });
  });

  it('returns 503 with retryable=true when the LLM call fails', async () => {
    const { app } = createTestApp({ generator: failingGenerator() });
    const { status, json } = await postJson(app, '/api/problems/generate', {
      category: 'array',
      difficulty: 'easy',
    });
    expect(status).toBe(503);
    expect(json.success).toBe(false);
    expect(json.retryable).toBe(true);
    expect(json.error).toBeTypeOf('string');
  });
});
