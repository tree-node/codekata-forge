import { describe, expect, it } from 'vitest';
import { LlmRubricGrader, parseRubric } from '../graders/llmRubricGrader.js';
import {
  AnthropicRubricJudge,
  buildJudgePrompt,
} from '../services/rubricJudge.js';
import type {
  JudgeOptions,
  RubricCriterion,
  RubricJudge,
  RubricJudgement,
} from '../services/rubricJudge.js';
import { LlmUnavailableError, loadPromptFile } from '../services/llm.js';
import type { Problem } from '../types.js';
import { createTestApp, getJson, postJson } from './helpers.js';

const YESTERDAY_NOW = new Date('2026-07-11T12:00:00.000Z');
const TODAY_NOW = new Date('2026-07-12T12:00:00.000Z');

// レビュー問題のフィクスチャ。testCases = ルーブリック(観点/配点/採点ガイダンス)
const REVIEW_PROBLEM = {
  title: '注文処理サービスのレビュー',
  description:
    '## 問題\n\n以下のコードをレビューして問題点を指摘してください。\n\n```kotlin\nfun process(orders: List<Order>) { for (i in 0..orders.size) { ... } }\n```',
  category: 'array',
  difficulty: 'medium',
  graderType: 'llm-rubric',
  language: 'kotlin',
  problemType: 'review',
  starterCode: '## 指摘事項\n\n1. \n',
  testCases: [
    {
      input: '10',
      expectedOutput: 'ループ範囲のオフバイワンを指摘し修正案を示していれば満点',
      description: '境界条件のバグを指摘できている',
    },
    {
      input: '10',
      expectedOutput: '例外の握りつぶしを指摘していれば満点',
      description: 'エラーハンドリングの不備を指摘できている',
    },
    {
      input: '20',
      expectedOutput: '指摘に根拠と具体的な修正方針があるか',
      description: '指摘の質',
    },
  ],
  solutionCode: '模範解答: 1. ループ範囲が size を含む...',
  explanation: '解説テキスト',
};

function problemOf(overrides: Partial<Problem> = {}): Problem {
  return {
    ...(REVIEW_PROBLEM as unknown as Problem),
    id: 1,
    createdAt: '2026-07-12T00:00:00.000Z',
    ...overrides,
  };
}

/** 設定した採点結果を返し、呼び出しを記録するフェイク(LLM は呼ばない: 基準「テストでモック」) */
class FakeJudge implements RubricJudge {
  calls: Array<{ problem: Problem; rubric: RubricCriterion[]; answer: string }> = [];
  failWith: Error | null = null;
  result: RubricJudgement = {
    criteria: [
      { index: 0, score: 10, feedback: 'オフバイワンの指摘あり(「i in 0..orders.size」への言及)' },
      { index: 1, score: 5, feedback: '握りつぶしへの言及はあるが修正案がない' },
      { index: 2, score: 10, feedback: '根拠は具体的だが一部修正方針が曖昧' },
    ],
    summary: '主要なバグは指摘できています。修正方針の具体化が課題です。',
  };

  async judge(
    problem: Problem,
    rubric: RubricCriterion[],
    answer: string,
    _options?: JudgeOptions,
  ): Promise<RubricJudgement> {
    this.calls.push({ problem, rubric, answer });
    if (this.failWith) throw this.failWith;
    return this.result;
  }
}

// 機能14: レビュー問題・設計問題(llm-rubric 採点)
describe('feature14-rubric: ルーブリックの復元 (基準14-3)', () => {
  it('testCases から観点・配点・採点ガイダンスを復元する', () => {
    const rubric = parseRubric(problemOf());
    expect(rubric).toHaveLength(3);
    expect(rubric[0]).toEqual({
      index: 0,
      name: '境界条件のバグを指摘できている',
      points: 10,
      guidance: 'ループ範囲のオフバイワンを指摘し修正案を示していれば満点',
    });
    expect(rubric[2]!.points).toBe(20);
  });

  it('配点が不正な問題データは明示エラー', () => {
    const bad = problemOf({
      testCases: [{ input: 'たくさん', expectedOutput: 'g', description: '観点' }],
    });
    expect(() => parseRubric(bad)).toThrowError(/配点が不正/);
  });
});

describe('feature14-rubric: llm-rubric Grader (基準14-4)', () => {
  it('観点ごとのスコアと根拠フィードバックを統一形式で返す', async () => {
    const judge = new FakeJudge();
    const grader = new LlmRubricGrader({ judge });
    const result = await grader.grade(problemOf(), { code: '## 指摘事項\n1. ループ範囲が...' });

    // 配点による重み付け: (10 + 5 + 10) / 40 = 0.625
    expect(result.score).toBeCloseTo(0.625);
    expect(result.verdict).toBe('partial');
    expect(result.details).toHaveLength(3);
    // 観点ごとのスコアと根拠
    expect(result.details[0]).toMatchObject({
      description: '境界条件のバグを指摘できている',
      score: 10,
      maxScore: 10,
      passed: true,
    });
    expect(result.details[1]).toMatchObject({ score: 5, maxScore: 10, passed: false });
    expect(result.details[1]!.actual).toContain('握りつぶし');
    // 全体講評と得点
    expect(result.feedback).toContain('修正方針の具体化');
    expect(result.feedback).toContain('25/40');

    // judge にはルーブリックと解答がそのまま渡る
    expect(judge.calls).toHaveLength(1);
    expect(judge.calls[0]!.rubric).toHaveLength(3);
    expect(judge.calls[0]!.answer).toContain('ループ範囲');
  });

  it('満点近く(80%以上)で accepted、0点で wrong_answer', async () => {
    const judge = new FakeJudge();
    judge.result = {
      criteria: [
        { index: 0, score: 10, feedback: 'ok' },
        { index: 1, score: 8, feedback: 'ok' },
        { index: 2, score: 18, feedback: 'ok' },
      ],
      summary: 'よくできています。',
    };
    const grader = new LlmRubricGrader({ judge });
    expect((await grader.grade(problemOf(), { code: 'a' })).verdict).toBe('accepted');

    judge.result = {
      criteria: [
        { index: 0, score: 0, feedback: '指摘なし' },
        { index: 1, score: 0, feedback: '指摘なし' },
        { index: 2, score: 0, feedback: '記述なし' },
      ],
      summary: '問題点への言及がありません。',
    };
    expect((await grader.grade(problemOf(), { code: 'b' })).verdict).toBe('wrong_answer');
  });

  it('LLM が観点を欠落・配点超過で返しても壊れない(0点扱い・配点で上限)', async () => {
    const judge = new FakeJudge();
    judge.result = {
      criteria: [{ index: 0, score: 999, feedback: '過剰スコア' }],
      summary: '一部のみ。',
    };
    const grader = new LlmRubricGrader({ judge });
    const result = await grader.grade(problemOf(), { code: 'c' });
    expect(result.details[0]!.score).toBe(10); // 配点でクランプ
    expect(result.details[1]!.score).toBe(0); // 欠落は 0 点
    expect(result.details[1]!.actual).toContain('返りませんでした');
  });
});

describe('feature14-rubric: Anthropic 採点クライアント(モック)', () => {
  function fakeClient(responseText: string, capture: string[] = []) {
    return {
      messages: {
        create: async (args: { messages: Array<{ content: string }> }) => {
          capture.push(args.messages[0]!.content);
          return {
            content: [{ type: 'text', text: responseText }],
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        },
      },
    };
  }

  it('採点プロンプトに問題・模範解答・ルーブリック・解答が含まれる', async () => {
    const rubric = parseRubric(problemOf());
    const prompt = buildJudgePrompt(problemOf(), rubric, 'ユーザーの指摘テキスト');
    expect(prompt).toContain('コードレビュー問題');
    expect(prompt).toContain('境界条件のバグを指摘できている');
    expect(prompt).toContain('配点 20 点');
    expect(prompt).toContain('ユーザーの指摘テキスト');
    expect(prompt).toContain('模範解答');
    expect(prompt).toContain('Mermaid');

    const captured: string[] = [];
    const judge = new AnthropicRubricJudge({
      client: fakeClient(
        JSON.stringify({ criteria: [{ index: 0, score: 1, feedback: 'f' }], summary: 's' }),
        captured,
      ) as never,
    });
    const result = await judge.judge(problemOf(), rubric, '解答', {});
    expect(result.summary).toBe('s');
    expect(captured[0]).toContain('採点ルーブリック');
  });

  it('API 失敗・不正応答は LlmUnavailableError', async () => {
    const judge = new AnthropicRubricJudge({
      client: {
        messages: {
          create: async () => {
            throw new Error('boom');
          },
        },
      } as never,
    });
    await expect(judge.judge(problemOf(), parseRubric(problemOf()), 'a')).rejects.toThrowError(
      LlmUnavailableError,
    );

    const badJson = new AnthropicRubricJudge({
      client: fakeClient('not-json') as never,
    });
    await expect(badJson.judge(problemOf(), parseRubric(problemOf()), 'a')).rejects.toThrowError(
      LlmUnavailableError,
    );
  });
});

describe('feature14-rubric: API 統合と SM-2 復習 (基準14-1/14-2/14-6)', () => {
  async function setup(judge: RubricJudge, nowRef: { current: Date }) {
    const { app, db } = createTestApp({ rubricJudge: judge, now: () => nowRef.current });
    const created = await postJson(app, '/api/problems', REVIEW_PROBLEM);
    expect(created.status).toBe(201);
    return { app, db, problemId: created.json.data.id as number };
  }

  it('レビュー問題にテキストで解答し、観点別スコア付きで採点される (基準14-1)', async () => {
    const judge = new FakeJudge();
    const nowRef = { current: TODAY_NOW };
    const { app, problemId } = await setup(judge, nowRef);

    const { status, json } = await postJson(app, '/api/submissions', {
      problemId,
      code: '## 指摘事項\n1. ループ範囲のオフバイワン...',
    });
    expect(status).toBe(200);
    expect(json.data.verdict).toBe('partial');
    expect(json.data.details[0].score).toBe(10);
    expect(json.data.details[0].maxScore).toBe(10);
  });

  it('設計問題は Mermaid 図を含むテキスト解答を受け付ける (基準14-2)', async () => {
    const judge = new FakeJudge();
    const nowRef = { current: TODAY_NOW };
    const { app } = await setup(judge, nowRef);
    const created = await postJson(app, '/api/problems', {
      ...REVIEW_PROBLEM,
      title: '予約システムの設計',
      problemType: 'design',
    });
    const answer = '## 設計方針\n...\n```mermaid\nsequenceDiagram\n  A->>B: reserve\n```';
    const { status } = await postJson(app, '/api/submissions', {
      problemId: created.json.data.id,
      code: answer,
    });
    expect(status).toBe(200);
    expect(judge.calls.at(-1)!.answer).toContain('mermaid');
    expect(judge.calls.at(-1)!.problem.problemType).toBe('design');
  });

  it('不正解相当の LLM 採点で SM-2 復習サイクルに乗る (基準14-6)', async () => {
    const judge = new FakeJudge(); // partial → accepted ではない → 復習キューへ
    const nowRef = { current: YESTERDAY_NOW };
    const { app, problemId } = await setup(judge, nowRef);
    await postJson(app, '/api/submissions', { problemId, code: '指摘' });

    // 翌日、復習キューに現れる
    nowRef.current = TODAY_NOW;
    const reviews = await getJson(app, '/api/reviews/today');
    expect(reviews.json.data.map((r: { problemId: number }) => r.problemId)).toContain(problemId);

    // SM-2 の自己評価も従来どおり機能する
    const graded = await postJson(app, `/api/reviews/${problemId}`, { quality: 4 });
    expect(graded.status).toBe(200);
    expect(graded.json.data.interval).toBeGreaterThan(1);
  });

  it('LLM 採点の失敗は 503(リトライ可能)で、提出は保存されない', async () => {
    const judge = new FakeJudge();
    judge.failWith = new LlmUnavailableError('採点サービスが一時的に利用できません');
    const nowRef = { current: TODAY_NOW };
    const { app, problemId } = await setup(judge, nowRef);

    const { status, json } = await postJson(app, '/api/submissions', { problemId, code: 'x' });
    expect(status).toBe(503);
    expect(json.retryable).toBe(true);
    const list = await getJson(app, `/api/submissions?problemId=${problemId}`);
    expect(list.json.data).toHaveLength(0);
  });
});

describe('feature14-rubric: 自己判定の上書き (基準14-5)', () => {
  async function submitOnce(judge: FakeJudge, nowRef: { current: Date }) {
    const { app, db } = createTestApp({ rubricJudge: judge, now: () => nowRef.current });
    const problemId = (await postJson(app, '/api/problems', REVIEW_PROBLEM)).json.data
      .id as number;
    const submission = await postJson(app, '/api/submissions', { problemId, code: '指摘テキスト' });
    return { app, db, problemId, submissionId: submission.json.data.id as number };
  }

  it('LLM が不正解相当でも自己判定 accepted で復習エントリが取り下げられる', async () => {
    const judge = new FakeJudge(); // partial → 復習キュー入り
    const nowRef = { current: YESTERDAY_NOW };
    const { app, problemId, submissionId } = await submitOnce(judge, nowRef);

    // 復習が予定されている
    const before = await getJson(app, `/api/reviews/${problemId}`);
    expect(before.status).toBe(200);

    // 自己判定: できていた → selfVerdict 記録 + 初期状態の復習エントリ削除
    const res = await postJson(app, `/api/submissions/${submissionId}/self-assessment`, {
      verdict: 'accepted',
    });
    expect(res.status).toBe(200);
    expect(res.json.data.selfVerdict).toBe('accepted');
    expect(res.json.data.review).toBeNull();

    const after = await getJson(app, `/api/reviews/${problemId}`);
    expect(after.status).toBe(404);
  });

  it('LLM が accepted でも自己判定 wrong_answer で復習サイクルに乗る(自己判定優先)', async () => {
    const judge = new FakeJudge();
    judge.result = {
      criteria: [
        { index: 0, score: 10, feedback: 'ok' },
        { index: 1, score: 10, feedback: 'ok' },
        { index: 2, score: 20, feedback: 'ok' },
      ],
      summary: '完璧です。',
    };
    const nowRef = { current: YESTERDAY_NOW };
    const { app, problemId, submissionId } = await submitOnce(judge, nowRef);

    // LLM 満点 → 復習エントリは無い
    expect((await getJson(app, `/api/reviews/${problemId}`)).status).toBe(404);

    const res = await postJson(app, `/api/submissions/${submissionId}/self-assessment`, {
      verdict: 'wrong_answer',
    });
    expect(res.status).toBe(200);
    expect(res.json.data.review).not.toBeNull();

    // 翌日、復習キューに現れる(自己判定が復習スケジュールに反映された)
    nowRef.current = TODAY_NOW;
    const reviews = await getJson(app, '/api/reviews/today');
    expect(reviews.json.data.map((r: { problemId: number }) => r.problemId)).toContain(problemId);
  });

  it('復習履歴が進んだ問題は自己判定 accepted でも履歴を壊さない', async () => {
    const judge = new FakeJudge();
    const nowRef = { current: YESTERDAY_NOW };
    const { app, db, problemId, submissionId } = await submitOnce(judge, nowRef);

    // 復習を1回消化した状態にする(repetition が初期値から進む)
    const repo = await import('../repo.js');
    repo.upsertReview(db, {
      problemId,
      nextReviewDate: '2026-07-20',
      interval: 6,
      easinessFactor: 2.5,
      repetition: 2,
    });

    await postJson(app, `/api/submissions/${submissionId}/self-assessment`, {
      verdict: 'accepted',
    });
    // 履歴の進んだ復習エントリは残る
    const review = repo.getReview(db, problemId);
    expect(review).not.toBeNull();
    expect(review!.repetition).toBe(2);
  });

  it('llm-rubric 以外の提出への自己判定は 400、存在しない提出は 404', async () => {
    const { app } = createTestApp();
    const { sumOfTwoProblem } = await import('../fixtures.js');
    const problemId = (await postJson(app, '/api/problems', sumOfTwoProblem)).json.data.id;
    const submission = await postJson(app, '/api/submissions', { problemId, code: 'code' });

    const res = await postJson(
      app,
      `/api/submissions/${submission.json.data.id}/self-assessment`,
      { verdict: 'accepted' },
    );
    expect(res.status).toBe(400);

    expect(
      (await postJson(app, '/api/submissions/99999/self-assessment', { verdict: 'accepted' }))
        .status,
    ).toBe(404);
  });
});

describe('feature14-rubric: 問題生成 (基準14-3)', () => {
  it('generate API で problemType=review / design を指定すると llm-rubric 問題になる', async () => {
    const { app } = createTestApp();
    for (const problemType of ['review', 'design'] as const) {
      const { status, json } = await postJson(app, '/api/problems/generate', {
        category: 'array',
        difficulty: 'medium',
        problemType,
      });
      expect(status).toBe(200);
      expect(json.data.problemType).toBe(problemType);
      expect(json.data.graderType).toBe('llm-rubric');
    }
    // 従来の生成は変わらない
    const normal = await postJson(app, '/api/problems/generate', {
      category: 'array',
      difficulty: 'easy',
    });
    expect(normal.json.data.graderType).toBe('test-exec');
    expect(normal.json.data.problemType).toBe('coding');

    expect(
      (
        await postJson(app, '/api/problems/generate', {
          category: 'array',
          difficulty: 'easy',
          problemType: 'quiz',
        })
      ).status,
    ).toBe(400);
  });

  it('review / design プロンプトにルーブリック生成指示が含まれ、LLM 入力に使われる', async () => {
    for (const name of ['review', 'design'] as const) {
      const prompt = loadPromptFile(name);
      expect(prompt).toContain('ルーブリック');
      expect(prompt).toContain('配点');
      expect(prompt).toContain('採点ガイダンス');
      expect(prompt).toContain('starterCode');
    }
    expect(loadPromptFile('review')).toContain('バグや改善点を意図的に含んだコード');
    expect(loadPromptFile('design')).toContain('Mermaid');

    const captured: string[] = [];
    const { AnthropicProblemGenerator } = await import('../services/llm.js');
    const generator = new AnthropicProblemGenerator({
      client: {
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
                    theme: '境界条件のレビュー',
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
      } as never,
    });
    // review/design はルーブリック観点1件でも許容される(コード問題の3件要求は適用しない)
    await generator.generateProblem('medium', {
      problemType: 'review',
      language: 'typescript',
    });
    expect(captured[0]).toContain('コードレビュー問題生成プロンプト');
    expect(captured[0]).toContain('対象言語: typescript');
  });
});
