// 機能9: 問題自動生成ジョブ。
// スケジューラ(node-cron)と手動トリガー(「今すぐ生成」)の両方がこの同一フローを通る。
// - 言語・難易度は設定の重みで抽選(テーマはプロンプト内の一覧から LLM が選ぶ)
// - LLM 失敗はリトライし、最終失敗は generation_log に記録(アプリは落ちない)
// - 生成された問題は既存の問題 DB に保存され、一覧に即座に表示される
import type { Db } from '../db.js';
import type { ProblemGenerator } from './llm.js';
import type { LlmTracer } from '../integrations/langfuse.js';
import type { GenerationSettings } from './settings.js';
import type { Difficulty, Language, Problem } from '../types.js';
import * as repo from '../repo.js';
import { logger } from '../logger.js';

/** 重み付き抽選。rng は 0〜1(テストで固定注入できる)。重みが全て 0 なら均等扱い。 */
export function weightedPick<K extends string>(
  weights: Record<K, number>,
  rng: () => number,
): K {
  const entries = Object.entries(weights) as Array<[K, number]>;
  const total = entries.reduce((acc, [, w]) => acc + Math.max(0, w), 0);
  if (total <= 0) {
    return entries[Math.floor(rng() * entries.length)]![0];
  }
  let cursor = rng() * total;
  for (const [key, weight] of entries) {
    cursor -= Math.max(0, weight);
    if (cursor < 0) return key;
  }
  return entries[entries.length - 1]![0];
}

export interface GenerationJobDeps {
  db: Db;
  generator: ProblemGenerator;
  resolveTracer: () => LlmTracer;
  /** リトライ回数(初回を含めた総試行 = retries + 1) */
  retries?: number;
  /** リトライ間隔(ms)。テストでは 0 を注入 */
  retryDelayMs?: number;
  rng?: () => number;
}

export interface GenerationItemResult {
  status: 'success' | 'failed';
  language: Language;
  difficulty: Difficulty;
  problemId?: number;
  title?: string;
  attempts: number;
  error?: string;
}

export interface GenerationJobResult {
  requested: number;
  succeeded: number;
  failed: number;
  items: GenerationItemResult[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function logGeneration(
  db: Db,
  // generation_log の category 列は言語の記録に再利用する(テーマタグ化)
  entry: { status: string; language: string; difficulty: string; problemId?: number; detail: string },
): void {
  db.prepare(
    `INSERT INTO generation_log (status, category, difficulty, problem_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.status,
    entry.language,
    entry.difficulty,
    entry.problemId ?? null,
    entry.detail,
    new Date().toISOString(),
  );
}

async function generateOne(
  deps: Required<Pick<GenerationJobDeps, 'db' | 'generator' | 'resolveTracer' | 'retries' | 'retryDelayMs'>>,
  language: Language,
  difficulty: Difficulty,
): Promise<GenerationItemResult> {
  const { db, generator, resolveTracer, retries, retryDelayMs } = deps;
  const totalAttempts = retries + 1;
  let lastError = '';
  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    try {
      const recentTitles = repo.recentProblemTitles(db, { language, problemType: 'coding' }, 30);
      const generated = await generator.generateProblem(difficulty, {
        tracer: resolveTracer(),
        recentTitles,
        language,
      });
      const problem: Problem = repo.insertProblem(db, {
        ...generated,
        language,
        graderType: language === 'sql' ? 'result-set' : 'test-exec',
      });
      logGeneration(db, {
        status: 'success',
        language,
        difficulty,
        problemId: problem.id,
        detail: problem.title,
      });
      return { status: 'success', language, difficulty, problemId: problem.id, title: problem.title, attempts: attempt };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      logger.warn(
        `問題生成に失敗 (attempt ${attempt}/${totalAttempts}, language=${language}): ${lastError}`,
      );
      if (attempt < totalAttempts && retryDelayMs > 0) await sleep(retryDelayMs);
    }
  }
  // 最終失敗: ログに記録して継続(アプリは落ちない)
  logGeneration(db, { status: 'failed', language, difficulty, detail: lastError });
  logger.error(`問題生成が最終的に失敗しました (language=${language}): ${lastError}`);
  return { status: 'failed', language, difficulty, attempts: totalAttempts, error: lastError };
}

/**
 * 設定の重みに従い count 問を生成する。1問ごとに独立してリトライ・記録し、
 * 一部の失敗が残りの生成を止めない。この関数自体は例外を投げない。
 */
export async function runGenerationJob(
  deps: GenerationJobDeps,
  settings: Pick<GenerationSettings, 'count' | 'languageWeights' | 'difficultyWeights'>,
): Promise<GenerationJobResult> {
  const retries = deps.retries ?? 2;
  const retryDelayMs = deps.retryDelayMs ?? 2000;
  const rng = deps.rng ?? Math.random;

  const items: GenerationItemResult[] = [];
  for (let i = 0; i < settings.count; i++) {
    const language = weightedPick(settings.languageWeights, rng);
    const difficulty = weightedPick(settings.difficultyWeights, rng);
    items.push(
      await generateOne(
        { db: deps.db, generator: deps.generator, resolveTracer: deps.resolveTracer, retries, retryDelayMs },
        language,
        difficulty,
      ),
    );
  }
  const succeeded = items.filter((i) => i.status === 'success').length;
  return { requested: settings.count, succeeded, failed: settings.count - succeeded, items };
}
