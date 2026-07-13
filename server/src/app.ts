import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type { Db } from './db.js';
import { resetDb } from './db.js';
import type { CodeExecutor } from './services/executor.js';
import type { ProblemGenerator } from './services/llm.js';
import { LlmUnavailableError, isValidDifficulty } from './services/llm.js';
import { addDays, applySm2, initialSm2State, toDateString } from './services/sm2.js';
import { createGraderRegistry, UnknownGraderError } from './graders/index.js';
import type { GraderRegistry } from './graders/index.js';
import {
  getSettings,
  parseSettingsUpdate,
  toPublicSettings,
  updateSettings,
} from './services/settings.js';
import { createTodoistHttpClient } from './integrations/todoist.js';
import { runGenerationJob } from './services/generationJob.js';
import { runReviewDigestJob } from './services/reviewNotifier.js';
import type { TodoistClientFactory } from './integrations/todoist.js';
import { createLangfuseTracer, noopTracer } from './integrations/langfuse.js';
import type { LlmTracer } from './integrations/langfuse.js';
import * as repo from './repo.js';
import { DIFFICULTIES, FRAMEWORKS, GRADER_TYPES, LANGUAGES, PROBLEM_STATUSES, PROBLEM_TYPES } from './types.js';
import type { Framework, GraderType, Language, ProblemStatus, ProblemType, Verdict } from './types.js';
import type { RubricJudge } from './services/rubricJudge.js';
import { logger } from './logger.js';

export interface AppDeps {
  db: Db;
  generator: ProblemGenerator;
  executor: CodeExecutor;
  /** 採点レジストリ。省略時は executor から標準構成(test-exec / result-set)を組み立てる */
  graders?: GraderRegistry;
  /** 機能12: 言語別の実行器(例: { typescript: new TypeScriptExecutor() })。テストでは省略可 */
  languageExecutors?: Record<string, CodeExecutor>;
  /** 機能14: llm-rubric 採点の LLM。未指定なら llm-rubric は未登録(テストではフェイクを注入) */
  rubricJudge?: RubricJudge;
  /** Todoist クライアント生成(テストでモックに差し替える) */
  todoistClientFactory?: TodoistClientFactory;
  /** Langfuse トレーサー生成(テストでモックに差し替える)。設定が無効なら呼ばれない */
  tracerFactory?: (options: { publicKey: string; secretKey: string; host: string }) => LlmTracer;
  /** 設定変更時のフック(スケジューラの再スケジュール等) */
  onSettingsChanged?: () => void;
  /** 生成ジョブのリトライ間隔(ms)。テストで 0 を注入 */
  generationRetryDelayMs?: number;
  /** テストで日付を固定するための注入ポイント */
  now?: () => Date;
}

const testCaseSchema = z.object({
  input: z.string(),
  expectedOutput: z.string(),
  description: z.string(),
});

const problemBodySchema = z
  .object({
    title: z.string().min(1),
    description: z.string().min(1),
    /** 出題テーマ(自由記述)。旧 category キーも別名として受理する(後方互換) */
    theme: z.string().optional(),
    category: z.string().optional(),
    difficulty: z.enum(DIFFICULTIES),
    graderType: z.enum(GRADER_TYPES).default('test-exec'),
    language: z.enum(LANGUAGES).default('kotlin'),
    problemType: z.enum(PROBLEM_TYPES).default('coding'),
    framework: z.enum(FRAMEWORKS).default('none'),
    starterCode: z.string().min(1),
    // result-set(SQL)はデータセット1件から許可、test-exec は従来どおり3件以上
    testCases: z.array(testCaseSchema).min(1),
    solutionCode: z.string().min(1),
    explanation: z.string(),
  })
  .superRefine((p, ctx) => {
    if (p.graderType === 'test-exec' && p.testCases.length < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['testCases'],
        message: 'test-exec の問題はテストケースを3件以上指定してください',
      });
    }
  });

const submissionBodySchema = z.object({
  problemId: z.number().int().positive(),
  code: z.string().min(1),
});

const gradeBodySchema = z.object({
  quality: z.number().int().min(1).max(5),
});

export function createApp(deps: AppDeps): Hono {
  const { db, generator, executor } = deps;
  const graders =
    deps.graders ??
    createGraderRegistry({
      executor,
      languageExecutors: deps.languageExecutors,
      rubricJudge: deps.rubricJudge,
      resolveTracer,
    });
  const todoistClientFactory = deps.todoistClientFactory ?? createTodoistHttpClient;
  const tracerFactory = deps.tracerFactory ?? createLangfuseTracer;
  const now = deps.now ?? (() => new Date());
  const app = new Hono();

  /** 機能10: 現在の設定から LLM トレーサーを解決する。OFF/キー未設定なら noop(送信 0)。 */
  function resolveTracer(): LlmTracer {
    const { langfuse } = getSettings(db).integrations;
    if (!langfuse.enabled || !langfuse.publicKey || !langfuse.secretKey) {
      return noopTracer;
    }
    return tracerFactory({
      publicKey: langfuse.publicKey,
      secretKey: langfuse.secretKey,
      host: langfuse.host,
    });
  }

  app.use('/api/*', cors());

  app.get('/api/health', (c) => c.json({ success: true, data: { status: 'ok' } }));

  // ---- 機能1: 問題自動生成 ----
  app.post('/api/problems/generate', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: 'リクエストボディが不正です' }, 400);
    }
    const { difficulty, language, problemType, framework } = (body ?? {}) as Record<string, unknown>;
    if (!isValidDifficulty(difficulty)) {
      return c.json(
        { success: false, error: `difficulty は ${DIFFICULTIES.join(', ')} のいずれかを指定してください` },
        400,
      );
    }
    // 機能12/13: 生成言語の選択(省略時は kotlin)
    const genLanguage = language === undefined ? 'kotlin' : language;
    if (!(LANGUAGES as readonly unknown[]).includes(genLanguage)) {
      return c.json(
        { success: false, error: `language は ${LANGUAGES.join(', ')} のいずれかを指定してください` },
        400,
      );
    }
    // 機能14: 問題タイプの選択(coding=従来 / review・design=llm-rubric 採点)
    const genProblemType = problemType === undefined ? 'coding' : problemType;
    if (!(PROBLEM_TYPES as readonly unknown[]).includes(genProblemType)) {
      return c.json(
        {
          success: false,
          error: `problemType は ${PROBLEM_TYPES.join(', ')} のいずれかを指定してください`,
        },
        400,
      );
    }
    // フレームワーク軸: vue / react は TypeScript のコーディング問題としてのみ生成できる
    const genFramework = framework === undefined ? 'none' : framework;
    if (!(FRAMEWORKS as readonly unknown[]).includes(genFramework)) {
      return c.json(
        { success: false, error: `framework は ${FRAMEWORKS.join(', ')} のいずれかを指定してください` },
        400,
      );
    }
    if (genFramework !== 'none' && (genLanguage !== 'typescript' || genProblemType !== 'coding')) {
      return c.json(
        {
          success: false,
          error: 'framework は language=typescript かつ problemType=coding とのみ組み合わせられます',
        },
        400,
      );
    }
    try {
      const problem = await generator.generateProblem(difficulty, {
        tracer: resolveTracer(),
        // 機能9: 重複出題回避(直近30日の同一プロンプト種別の出題を別メッセージで渡す)
        recentTitles: repo.recentProblemTitles(db, {
          language: genLanguage as Language,
          problemType: genProblemType as ProblemType,
          framework: genFramework as Framework,
        }),
        language: genLanguage as Language,
        problemType: genProblemType as ProblemType,
        framework: genFramework as Framework,
      });
      // 言語・問題タイプ・フレームワークと採点方式を付与して返す
      const graderType =
        genProblemType !== 'coding' || genFramework !== 'none'
          ? 'llm-rubric'
          : genLanguage === 'sql'
            ? 'result-set'
            : 'test-exec';
      return c.json({
        success: true,
        data: {
          ...problem,
          language: genLanguage,
          problemType: genProblemType,
          framework: genFramework,
          graderType,
        },
      });
    } catch (err) {
      if (err instanceof LlmUnavailableError) {
        return c.json({ success: false, error: err.message, retryable: true }, 503);
      }
      throw err;
    }
  });

  // ---- UI改善: 進捗ストリーミング付きの問題生成(SSE) ----
  // progress イベントで LLM 応答の受信文字数を流し、done で完成した問題を返す。
  // LLM 失敗は error イベント(retryable)で通知する。パラメータ検証は通常版と同じ。
  app.post('/api/problems/generate/stream', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: 'リクエストボディが不正です' }, 400);
    }
    const { difficulty, language, problemType, framework } = (body ?? {}) as Record<string, unknown>;
    if (!isValidDifficulty(difficulty)) {
      return c.json(
        { success: false, error: `difficulty は ${DIFFICULTIES.join(', ')} のいずれかを指定してください` },
        400,
      );
    }
    const genLanguage = language === undefined ? 'kotlin' : language;
    if (!(LANGUAGES as readonly unknown[]).includes(genLanguage)) {
      return c.json(
        { success: false, error: `language は ${LANGUAGES.join(', ')} のいずれかを指定してください` },
        400,
      );
    }
    const genProblemType = problemType === undefined ? 'coding' : problemType;
    if (!(PROBLEM_TYPES as readonly unknown[]).includes(genProblemType)) {
      return c.json(
        {
          success: false,
          error: `problemType は ${PROBLEM_TYPES.join(', ')} のいずれかを指定してください`,
        },
        400,
      );
    }
    // フレームワーク軸: vue / react は TypeScript のコーディング問題としてのみ生成できる
    const genFramework = framework === undefined ? 'none' : framework;
    if (!(FRAMEWORKS as readonly unknown[]).includes(genFramework)) {
      return c.json(
        { success: false, error: `framework は ${FRAMEWORKS.join(', ')} のいずれかを指定してください` },
        400,
      );
    }
    if (genFramework !== 'none' && (genLanguage !== 'typescript' || genProblemType !== 'coding')) {
      return c.json(
        {
          success: false,
          error: 'framework は language=typescript かつ problemType=coding とのみ組み合わせられます',
        },
        400,
      );
    }

    return streamSSE(c, async (stream) => {
      // onProgress は同期コールバックなので、SSE 書き込みは直列キューに載せる
      let queue: Promise<void> = Promise.resolve();
      const send = (event: string, data: unknown) => {
        queue = queue.then(() =>
          stream.writeSSE({ event, data: JSON.stringify(data) }).catch(() => {}),
        );
        return queue;
      };
      let lastSent = 0;
      try {
        const problem = await generator.generateProblem(difficulty, {
          tracer: resolveTracer(),
          recentTitles: repo.recentProblemTitles(db, {
            language: genLanguage as Language,
            problemType: genProblemType as ProblemType,
            framework: genFramework as Framework,
          }),
          language: genLanguage as Language,
          problemType: genProblemType as ProblemType,
          framework: genFramework as Framework,
          onProgress: (chars) => {
            // 100文字ごとに間引いて送る
            if (chars - lastSent >= 100) {
              lastSent = chars;
              void send('progress', { chars });
            }
          },
        });
        const graderType =
          genProblemType !== 'coding' || genFramework !== 'none'
            ? 'llm-rubric'
            : genLanguage === 'sql'
              ? 'result-set'
              : 'test-exec';
        await send('done', {
          ...problem,
          language: genLanguage,
          problemType: genProblemType,
          framework: genFramework,
          graderType,
        });
      } catch (err) {
        const retryable = err instanceof LlmUnavailableError;
        await send('error', {
          error: err instanceof Error ? err.message : String(err),
          retryable,
        });
        if (!retryable) logger.error('generate/stream failed', err);
      }
      await queue;
    });
  });

  // ---- 機能2: 問題CRUD ----
  app.post('/api/problems', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: 'リクエストボディが不正です' }, 400);
    }
    const parsed = problemBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ success: false, error: `問題の形式が不正です: ${parsed.error.message}` }, 400);
    }
    const { category, ...rest } = parsed.data;
    const problem = repo.insertProblem(db, { ...rest, theme: rest.theme ?? category ?? '' });
    return c.json({ success: true, data: problem }, 201);
  });

  app.get('/api/problems', (c) => {
    const page = Math.max(1, Number(c.req.query('page') ?? '1') || 1);
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') ?? '20') || 20));
    const difficulty = c.req.query('difficulty');
    const language = c.req.query('language');
    const graderType = c.req.query('graderType');
    const framework = c.req.query('framework');
    const status = c.req.query('status');
    if (difficulty !== undefined && !isValidDifficulty(difficulty)) {
      return c.json({ success: false, error: 'difficulty が不正です' }, 400);
    }
    if (language !== undefined && !(LANGUAGES as readonly string[]).includes(language)) {
      return c.json({ success: false, error: 'language が不正です' }, 400);
    }
    if (graderType !== undefined && !(GRADER_TYPES as readonly string[]).includes(graderType)) {
      return c.json({ success: false, error: 'graderType が不正です' }, 400);
    }
    if (framework !== undefined && !(FRAMEWORKS as readonly string[]).includes(framework)) {
      return c.json({ success: false, error: 'framework が不正です' }, 400);
    }
    if (status !== undefined && !(PROBLEM_STATUSES as readonly string[]).includes(status)) {
      return c.json({ success: false, error: 'status が不正です' }, 400);
    }
    const result = repo.listProblems(
      db,
      {
        difficulty,
        language: language as Language | undefined,
        graderType: graderType as GraderType | undefined,
        framework: framework as Framework | undefined,
        status: status as ProblemStatus | undefined,
        page,
        limit,
      },
      toDateString(now()),
    );
    return c.json({ success: true, data: result });
  });

  app.get('/api/problems/:id', (c) => {
    const id = Number(c.req.param('id'));
    const problem = Number.isInteger(id) ? repo.getProblem(db, id) : null;
    if (!problem) {
      return c.json({ success: false, error: '問題が見つかりません' }, 404);
    }
    return c.json({ success: true, data: problem });
  });

  app.delete('/api/problems/:id', (c) => {
    const id = Number(c.req.param('id'));
    const deleted = Number.isInteger(id) && repo.deleteProblem(db, id);
    if (!deleted) {
      return c.json({ success: false, error: '問題が見つかりません' }, 404);
    }
    return c.json({ success: true, data: { id } });
  });

  // ---- 機能4: コード実行(提出) ----
  app.post('/api/submissions', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: 'リクエストボディが不正です' }, 400);
    }
    const parsed = submissionBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ success: false, error: `提出の形式が不正です: ${parsed.error.message}` }, 400);
    }
    const problem = repo.getProblem(db, parsed.data.problemId);
    if (!problem) {
      return c.json({ success: false, error: '問題が見つかりません' }, 404);
    }

    // 機能8: 問題の graderType に対応する Grader を選択して採点する。
    // 未知・未実装の採点方式は明示的なエラーで返す(基準8-5)。
    let grade;
    try {
      const grader = graders.get(problem.graderType);
      grade = await grader.grade(problem, { code: parsed.data.code });
    } catch (err) {
      if (err instanceof UnknownGraderError) {
        return c.json({ success: false, error: err.message }, 422);
      }
      // 機能14: LLM 採点の一時的な失敗は 503(リトライ可能)。提出は保存しない
      if (err instanceof LlmUnavailableError) {
        return c.json({ success: false, error: err.message, retryable: true }, 503);
      }
      throw err;
    }

    // 初回提出かどうかは採点結果の保存前に判定する(復習キュー投入条件)
    const isFirstSubmission = !repo.hasAnySubmission(db, problem.id);
    const submission = repo.insertSubmission(db, {
      problemId: problem.id,
      code: parsed.data.code,
      status: grade.verdict,
      testResults: grade.details,
      score: grade.score,
      feedback: grade.feedback,
      compileError: grade.verdict === 'compile_error' ? grade.feedback : undefined,
      error: grade.verdict === 'forbidden' ? grade.feedback : undefined,
    });

    // ---- 機能6: 不正解なら復習キューへ(既にあれば触らない) ----
    if (grade.verdict !== 'accepted' && !repo.getReview(db, problem.id)) {
      const state = initialSm2State();
      repo.upsertReview(db, {
        problemId: problem.id,
        nextReviewDate: addDays(toDateString(now()), state.interval),
        interval: state.interval,
        easinessFactor: state.easinessFactor,
        repetition: state.repetition,
      });
      logger.info(`problem ${problem.id} added to review queue`);
    }

    return c.json({
      success: true,
      data: {
        ...submission,
        isFirstSubmission,
        // 機能8: 統一形式 GradeResult(status/testResults は後方互換のための別名)
        verdict: grade.verdict,
        details: grade.details,
      },
    });
  });

  // UI刷新: 学習記録詳細の直リンク用。問題メタ付きで提出1件を返す
  app.get('/api/submissions/:id', (c) => {
    const id = Number(c.req.param('id'));
    const submission = Number.isInteger(id) ? repo.getSubmission(db, id) : null;
    if (!submission) {
      return c.json({ success: false, error: '提出が見つかりません' }, 404);
    }
    const problem = repo.getProblem(db, submission.problemId);
    return c.json({
      success: true,
      data: {
        ...submission,
        problemTitle: problem?.title ?? '(削除された問題)',
        problemLanguage: problem?.language ?? 'kotlin',
        problemType: problem?.problemType ?? 'coding',
        problemDifficulty: problem?.difficulty ?? 'easy',
        problemTheme: problem?.theme ?? '',
        problemGraderType: problem?.graderType ?? 'test-exec',
        problemFramework: problem?.framework ?? 'none',
      },
    });
  });

  // ---- 機能14: LLM 採点への自己判定上書き(基準14-5) ----
  // LLM 採点は誤りうるため、ユーザーの自己判定を記録し、復習スケジュールはそれを優先する。
  app.post('/api/submissions/:id/self-assessment', async (c) => {
    const id = Number(c.req.param('id'));
    const submission = Number.isInteger(id) ? repo.getSubmission(db, id) : null;
    if (!submission) {
      return c.json({ success: false, error: '提出が見つかりません' }, 404);
    }
    const problem = repo.getProblem(db, submission.problemId);
    if (!problem || problem.graderType !== 'llm-rubric') {
      return c.json(
        { success: false, error: '自己判定は LLM 採点(llm-rubric)の提出にのみ使えます' },
        400,
      );
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: 'リクエストボディが不正です' }, 400);
    }
    const verdict = (body as Record<string, unknown>).verdict;
    if (verdict !== 'accepted' && verdict !== 'wrong_answer') {
      return c.json(
        { success: false, error: 'verdict は accepted か wrong_answer を指定してください' },
        400,
      );
    }

    const updated = repo.setSelfVerdict(db, id, verdict)!;

    // 復習スケジュールへの反映は自己判定を優先する
    const review = repo.getReview(db, problem.id);
    if (verdict === 'wrong_answer') {
      // 「できていなかった」→ 復習キューに載せる(既にあれば触らない = SM-2 履歴を保つ)
      if (!review) {
        const state = initialSm2State();
        repo.upsertReview(db, {
          problemId: problem.id,
          nextReviewDate: addDays(toDateString(now()), state.interval),
          interval: state.interval,
          easinessFactor: state.easinessFactor,
          repetition: state.repetition,
        });
      }
    } else if (
      review &&
      review.repetition === initialSm2State().repetition &&
      review.interval === initialSm2State().interval
    ) {
      // 「できていた」→ LLM 採点が今回作った初期状態の復習エントリは取り下げる。
      // 復習を重ねた履歴(repetition > 初期値)は壊さない
      repo.deleteReview(db, problem.id);
    }

    return c.json({
      success: true,
      data: { ...updated, review: repo.getReview(db, problem.id) },
    });
  });

  app.get('/api/submissions', (c) => {
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? '100') || 100));
    // 機能15: 解答画面の「提出履歴」タブ用に問題単位で絞り込める
    const problemIdRaw = c.req.query('problemId');
    const problemId = problemIdRaw !== undefined ? Number(problemIdRaw) : undefined;
    if (problemId !== undefined && !Number.isInteger(problemId)) {
      return c.json({ success: false, error: 'problemId が不正です' }, 400);
    }
    return c.json({ success: true, data: repo.listSubmissions(db, limit, problemId) });
  });

  // ---- 機能6: 復習スケジューリング ----
  app.get('/api/reviews/today', (c) => {
    const today = toDateString(now());
    // 機能11: 期限超過(復習予定日を過ぎた)問題を UI が視覚的に区別できるようフラグを付ける
    const reviews = repo
      .listDueReviews(db, today)
      .map((r) => ({ ...r, isOverdue: r.nextReviewDate < today }));
    return c.json({ success: true, data: reviews });
  });

  app.get('/api/reviews/:problemId', (c) => {
    const problemId = Number(c.req.param('problemId'));
    const review = Number.isInteger(problemId) ? repo.getReview(db, problemId) : null;
    if (!review) {
      return c.json({ success: false, error: '復習データが見つかりません' }, 404);
    }
    return c.json({ success: true, data: review });
  });

  app.post('/api/reviews/:problemId', async (c) => {
    const problemId = Number(c.req.param('problemId'));
    const review = Number.isInteger(problemId) ? repo.getReview(db, problemId) : null;
    if (!review) {
      return c.json({ success: false, error: '復習データが見つかりません' }, 404);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: 'リクエストボディが不正です' }, 400);
    }
    const parsed = gradeBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ success: false, error: 'quality は 1〜5 の整数を指定してください' }, 400);
    }
    const next = applySm2(
      {
        repetition: review.repetition,
        interval: review.interval,
        easinessFactor: review.easinessFactor,
      },
      parsed.data.quality,
    );
    const updated = repo.upsertReview(db, {
      problemId,
      nextReviewDate: addDays(toDateString(now()), next.interval),
      interval: next.interval,
      easinessFactor: next.easinessFactor,
      repetition: next.repetition,
    });
    return c.json({ success: true, data: updated });
  });

  // ---- 機能10: 設定(外部連携トグル・認証情報) ----
  app.get('/api/settings', (c) => {
    return c.json({ success: true, data: toPublicSettings(getSettings(db)) });
  });

  app.put('/api/settings', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ success: false, error: 'リクエストボディが不正です' }, 400);
    }
    const parsed = parseSettingsUpdate(body);
    if (!parsed.ok) {
      return c.json({ success: false, error: `設定の形式が不正です: ${parsed.error}` }, 400);
    }
    const updated = updateSettings(db, parsed.value);
    deps.onSettingsChanged?.();
    return c.json({ success: true, data: toPublicSettings(updated) });
  });

  // ---- 機能9: 手動トリガー(「今すぐ生成」)。スケジューラと同じ生成フローを通る ----
  app.post('/api/generation/run-now', async (c) => {
    const settings = getSettings(db);
    const result = await runGenerationJob(
      {
        db,
        generator,
        resolveTracer,
        retryDelayMs: deps.generationRetryDelayMs,
      },
      settings.generation,
    );
    return c.json({ success: true, data: result });
  });

  // ---- 機能10/11: 復習ダイジェスト通知(手動トリガー。スケジューラと同一フロー) ----
  app.post('/api/notifications/review-digest', async (c) => {
    const result = await runReviewDigestJob({ db, clientFactory: todoistClientFactory, now });
    return c.json({ success: true, data: result });
  });

  // ---- 機能7: ダッシュボード統計 ----
  app.get('/api/stats', (c) => {
    const submissions = repo.listSubmissions(db, 500);
    const total = submissions.length;
    const accepted = submissions.filter((s) => s.status === 'accepted').length;
    const today = toDateString(now());
    const todayReviewCount = repo.listDueReviews(db, today).length;

    // 直近30日の日別解答数
    const daily: Array<{ date: string; count: number }> = [];
    for (let i = 29; i >= 0; i--) {
      const date = addDays(today, -i);
      daily.push({ date, count: 0 });
    }
    const dailyIndex = new Map(daily.map((d, i) => [d.date, i]));
    for (const s of submissions) {
      const date = s.createdAt.slice(0, 10);
      const idx = dailyIndex.get(date);
      if (idx !== undefined) daily[idx]!.count += 1;
    }

    // 言語別/タイプ別/難易度別の正答率(提出単位)。テーマタグ化でカテゴリ別は廃止
    const problems = repo.listProblems(db, { page: 1, limit: 100 }, today);
    const problemMeta = new Map(problems.items.map((p) => [p.id, p]));
    const byLanguage = LANGUAGES.map((language) => {
      const subs = submissions.filter((s) => problemMeta.get(s.problemId)?.language === language);
      const ok = subs.filter((s) => s.status === 'accepted').length;
      return {
        language,
        total: subs.length,
        accepted: ok,
        accuracy: subs.length > 0 ? ok / subs.length : 0,
      };
    });
    const byProblemType = PROBLEM_TYPES.map((problemType) => {
      const subs = submissions.filter(
        (s) => problemMeta.get(s.problemId)?.problemType === problemType,
      );
      const ok = subs.filter((s) => s.status === 'accepted').length;
      return {
        problemType,
        total: subs.length,
        accepted: ok,
        accuracy: subs.length > 0 ? ok / subs.length : 0,
      };
    });
    const byDifficulty = DIFFICULTIES.map((difficulty) => {
      const subs = submissions.filter(
        (s) => problemMeta.get(s.problemId)?.difficulty === difficulty,
      );
      const ok = subs.filter((s) => s.status === 'accepted').length;
      return {
        difficulty,
        total: subs.length,
        accepted: ok,
        accuracy: subs.length > 0 ? ok / subs.length : 0,
      };
    });

    const history = submissions.map((s) => ({
      id: s.id,
      problemId: s.problemId,
      problemTitle: s.problemTitle,
      status: s.status,
      createdAt: s.createdAt,
    }));

    return c.json({
      success: true,
      data: {
        totalSubmissions: total,
        accepted,
        accuracy: total > 0 ? accepted / total : 0,
        todayReviewCount,
        daily,
        byLanguage,
        byProblemType,
        byDifficulty,
        history,
      },
    });
  });

  // ---- E2E/開発用: DBリセット等(ALLOW_TEST_RESET=1 のときのみ有効) ----
  if (process.env.ALLOW_TEST_RESET === '1') {
    app.post('/api/testing/reset', (c) => {
      resetDb(db);
      return c.json({ success: true, data: { reset: true } });
    });
    // 提出結果を直接挿入する(E2Eで「正解済み」等の解答状況を Kotlin コンパイルなしで作るため)
    app.post('/api/testing/submissions', async (c) => {
      const body = (await c.req.json()) as { problemId: number; status?: string };
      const submission = repo.insertSubmission(db, {
        problemId: body.problemId,
        code: '// inserted by e2e helper',
        status: (body.status ?? 'accepted') as Verdict,
        testResults: [],
        score: body.status === 'accepted' || body.status === undefined ? 1 : 0,
        feedback: 'e2e fixture',
      });
      return c.json({ success: true, data: submission }, 201);
    });
    // 復習日を任意に設定する(E2Eで「今日が復習日」の状態を作るため)
    app.post('/api/testing/reviews', async (c) => {
      const body = (await c.req.json()) as {
        problemId: number;
        nextReviewDate: string;
        interval?: number;
        easinessFactor?: number;
        repetition?: number;
      };
      const review = repo.upsertReview(db, {
        problemId: body.problemId,
        nextReviewDate: body.nextReviewDate,
        interval: body.interval ?? 1,
        easinessFactor: body.easinessFactor ?? 2.5,
        repetition: body.repetition ?? 1,
      });
      return c.json({ success: true, data: review });
    });
  }

  app.onError((err, c) => {
    logger.error('unhandled error', err);
    return c.json({ success: false, error: 'サーバー内部エラーが発生しました' }, 500);
  });

  return app;
}
