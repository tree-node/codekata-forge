import { describe, expect, it } from 'vitest';
import { AnthropicProblemGenerator, loadPromptFile } from '../services/llm.js';
import { buildJudgePrompt } from '../services/rubricJudge.js';
import { parseRubric } from '../graders/llmRubricGrader.js';
import { sumOfTwoProblem } from '../fixtures.js';
import type { Problem } from '../types.js';
import { createTestApp, getJson, postJson } from './helpers.js';

// Vue コンポーネント実装問題のフィクスチャ(testCases = ルーブリック)
const VUE_PROBLEM = {
  title: '商品リストのフィルタ実装',
  description: '## 問題\n\n以下の SFC を要件どおりに実装してください。\n\n```vue\n<template>...</template>\n```',
  theme: 'computedによる導出',
  difficulty: 'medium',
  graderType: 'llm-rubric',
  language: 'typescript',
  problemType: 'coding',
  framework: 'vue',
  starterCode: '<template>\n</template>\n<script>\nexport default {}\n</script>',
  testCases: [
    {
      input: '10',
      expectedOutput: 'フィルタ結果を data に持たず computed で導出していれば満点',
      description: 'リアクティビティを設計の起点にする',
    },
    { input: '10', expectedOutput: '要件どおりに動作するか', description: '要件の充足' },
  ],
  solutionCode: 'Vue2 での解答...',
  explanation: '解説',
};

// フレームワーク軸(Vue/React): Phase 1 = llm-rubric 採点
describe('framework-axis: 問題データとフィルタ', () => {
  it('framework 付きで問題を保存でき、一覧のフィルタが効く', async () => {
    const { app } = createTestApp();
    const created = await postJson(app, '/api/problems', VUE_PROBLEM);
    expect(created.status).toBe(201);
    expect(created.json.data.framework).toBe('vue');

    // 既定は none
    const plain = await postJson(app, '/api/problems', sumOfTwoProblem);
    expect(plain.json.data.framework).toBe('none');

    const vueOnly = await getJson(app, '/api/problems?framework=vue');
    expect(vueOnly.json.data.items).toHaveLength(1);
    expect(vueOnly.json.data.items[0].framework).toBe('vue');

    const noneOnly = await getJson(app, '/api/problems?framework=none');
    expect(noneOnly.json.data.items).toHaveLength(1);

    expect((await getJson(app, '/api/problems?framework=angular')).status).toBe(400);
  });
});

describe('framework-axis: 生成 (Phase 1 = llm-rubric)', () => {
  it('framework=vue/react の生成は llm-rubric 問題になり framework が付与される', async () => {
    const { app } = createTestApp();
    for (const framework of ['vue', 'react'] as const) {
      const { status, json } = await postJson(app, '/api/problems/generate', {
        difficulty: 'medium',
        language: 'typescript',
        framework,
      });
      expect(status).toBe(200);
      expect(json.data.framework).toBe(framework);
      expect(json.data.graderType).toBe('llm-rubric');
      expect(json.data.language).toBe('typescript');
    }
  });

  it('framework は typescript のコーディング問題としか組み合わせられない', async () => {
    const { app } = createTestApp();
    // kotlin + vue → 400
    expect(
      (
        await postJson(app, '/api/problems/generate', {
          difficulty: 'easy',
          language: 'kotlin',
          framework: 'vue',
        })
      ).status,
    ).toBe(400);
    // review + react → 400
    expect(
      (
        await postJson(app, '/api/problems/generate', {
          difficulty: 'easy',
          language: 'typescript',
          problemType: 'review',
          framework: 'react',
        })
      ).status,
    ).toBe(400);
    // 不正値 → 400
    expect(
      (
        await postJson(app, '/api/problems/generate', {
          difficulty: 'easy',
          framework: 'angular',
        })
      ).status,
    ).toBe(400);
    // framework 指定なしの従来生成は無変更
    const normal = await postJson(app, '/api/problems/generate', { difficulty: 'easy' });
    expect(normal.json.data.framework).toBe('none');
    expect(normal.json.data.graderType).toBe('test-exec');
  });

  it('SSE 版でも framework が done イベントに付与される', async () => {
    const { app } = createTestApp();
    const res = await app.request('/api/problems/generate/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ difficulty: 'medium', language: 'typescript', framework: 'react' }),
    });
    const text = await res.text();
    expect(text).toContain('event: done');
    const data = /event: done\ndata: (.*)/.exec(text)![1]!;
    const problem = JSON.parse(data);
    expect(problem.framework).toBe('react');
    expect(problem.graderType).toBe('llm-rubric');
  });

  it('vue/react プロンプトが選択され、LLM 入力に使われる', async () => {
    // vue.md: 原文の方針を保持しつつルーブリック生成指示を追加
    const vue = loadPromptFile('vue');
    expect(vue).toContain('Vueらしさの5つの観点');
    expect(vue).toContain('リアクティビティを設計の起点にする');
    expect(vue).toContain('ルーブリック');
    expect(vue).toContain('starterCode');
    expect(vue).not.toContain('problem_md');
    // react.md: 新規作成
    const react = loadPromptFile('react');
    expect(react).toContain('Reactらしさの5つの観点');
    expect(react).toContain('ルーブリック');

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
                  theme: '状態設計',
                  starterCode: 's',
                  testCases: [{ input: '10', expectedOutput: 'g', description: '観点' }],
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
    // フレームワーク問題はルーブリック観点1件でも許容される(コード問題の3件要求は適用しない)
    await generator.generateProblem('medium', { language: 'typescript', framework: 'react' });
    expect(captured[0]).toContain('React 学習用問題生成プロンプト');
    await generator.generateProblem('medium', { language: 'typescript', framework: 'vue' });
    expect(captured[1]).toContain('Vue 学習用問題生成プロンプト');
  });
});

describe('framework-axis: llm-rubric 採点との統合', () => {
  it('採点プロンプトの問題種別がフレームワークを反映する', () => {
    const problem = {
      ...(VUE_PROBLEM as unknown as Problem),
      id: 1,
      createdAt: '2026-07-12T00:00:00.000Z',
    };
    const prompt = buildJudgePrompt(problem, parseRubric(problem), '<template>解答</template>');
    expect(prompt).toContain('Vue コンポーネント実装問題');
    expect(prompt).toContain('リアクティビティを設計の起点にする');
    expect(prompt).toContain('<template>解答</template>');
  });

  it('Vue 問題の提出が llm-rubric で採点され、SM-2 復習サイクルに乗る', async () => {
    // FakeJudge 相当の最小実装(部分点 → 復習キュー入り)
    const judge = {
      async judge() {
        return {
          criteria: [
            { index: 0, score: 5, feedback: 'computed 導出は一部のみ' },
            { index: 1, score: 10, feedback: '要件は満たしている' },
          ],
          summary: '要件は満たすが Vue らしさに改善余地があります。',
        };
      },
    };
    let currentNow = new Date('2026-07-11T12:00:00.000Z');
    const { app } = createTestApp({ rubricJudge: judge, now: () => currentNow });
    const problemId = (await postJson(app, '/api/problems', VUE_PROBLEM)).json.data.id;

    const { status, json } = await postJson(app, '/api/submissions', {
      problemId,
      code: '<template>...</template>',
    });
    expect(status).toBe(200);
    expect(json.data.verdict).toBe('partial');
    expect(json.data.details[0].maxScore).toBe(10);

    // 翌日、復習キューに現れる
    currentNow = new Date('2026-07-12T12:00:00.000Z');
    const reviews = await getJson(app, '/api/reviews/today');
    expect(reviews.json.data.map((r: { problemId: number }) => r.problemId)).toContain(problemId);
  });
});
