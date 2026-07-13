import type { Db } from './db.js';
import type {
  Difficulty,
  Framework,
  GeneratedProblem,
  GraderType,
  Language,
  Problem,
  ProblemListItem,
  ProblemStatus,
  ProblemType,
  ReviewState,
  Submission,
  TestCase,
  TestResult,
  Verdict,
} from './types.js';

interface ProblemRow {
  id: number;
  title: string;
  description: string;
  category: string;
  difficulty: string;
  grader_type: string;
  language: string;
  problem_type: string;
  framework: string;
  starter_code: string;
  test_cases: string;
  solution_code: string;
  explanation: string;
  created_at: string;
}

function rowToProblem(row: ProblemRow): Problem {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    // DB の category 列はテーマ格納に再利用している(UI再構成でテーマタグ化)
    theme: row.category,
    difficulty: row.difficulty as Difficulty,
    graderType: (row.grader_type || 'test-exec') as GraderType,
    language: (row.language || 'kotlin') as Language,
    problemType: (row.problem_type || 'coding') as ProblemType,
    framework: (row.framework || 'none') as Framework,
    starterCode: row.starter_code,
    testCases: JSON.parse(row.test_cases) as TestCase[],
    solutionCode: row.solution_code,
    explanation: row.explanation,
    createdAt: row.created_at,
  };
}

export function insertProblem(
  db: Db,
  p: GeneratedProblem & {
    graderType?: GraderType;
    language?: Language;
    problemType?: ProblemType;
    framework?: Framework;
  },
): Problem {
  const createdAt = new Date().toISOString();
  const graderType: GraderType = p.graderType ?? 'test-exec';
  const language: Language = p.language ?? 'kotlin';
  const problemType: ProblemType = p.problemType ?? 'coding';
  const framework: Framework = p.framework ?? 'none';
  const result = db
    .prepare(
      `INSERT INTO problems (title, description, category, difficulty, grader_type, language, problem_type, framework, starter_code, test_cases, solution_code, explanation, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      p.title,
      p.description,
      p.theme,
      p.difficulty,
      graderType,
      language,
      problemType,
      framework,
      p.starterCode,
      JSON.stringify(p.testCases),
      p.solutionCode,
      p.explanation,
      createdAt,
    );
  return {
    ...p,
    graderType,
    language,
    problemType,
    framework,
    id: Number(result.lastInsertRowid),
    createdAt,
  };
}

export function getProblem(db: Db, id: number): Problem | null {
  const row = db.prepare('SELECT * FROM problems WHERE id = ?').get(id) as ProblemRow | undefined;
  return row ? rowToProblem(row) : null;
}

export interface ProblemFilter {
  difficulty?: Difficulty;
  language?: Language;
  graderType?: GraderType;
  framework?: Framework;
  /** 解答状況フィルタ(機能15)。today(YYYY-MM-DD)とセットで解決する */
  status?: ProblemStatus;
  page: number;
  limit: number;
}

// 解答状況(機能15): 復習期日が来ていれば review、正解済みなら solved、
// 提出があるが未正解(復習待ち)も review、提出なしは untouched。
const STATUS_SQL = `
  CASE
    WHEN EXISTS (SELECT 1 FROM reviews r WHERE r.problem_id = problems.id AND r.next_review_date <= @today)
      THEN 'review'
    WHEN EXISTS (SELECT 1 FROM submissions s WHERE s.problem_id = problems.id AND s.status = 'accepted')
      THEN 'solved'
    WHEN EXISTS (SELECT 1 FROM submissions s WHERE s.problem_id = problems.id)
      THEN 'review'
    ELSE 'untouched'
  END`;

export function listProblems(
  db: Db,
  filter: ProblemFilter,
  today: string,
): { items: ProblemListItem[]; total: number; page: number; limit: number } {
  const conditions: string[] = [];
  const params: Record<string, unknown> = { today };
  if (filter.difficulty) {
    conditions.push('difficulty = @difficulty');
    params.difficulty = filter.difficulty;
  }
  if (filter.language) {
    conditions.push('language = @language');
    params.language = filter.language;
  }
  if (filter.graderType) {
    conditions.push('grader_type = @graderType');
    params.graderType = filter.graderType;
  }
  if (filter.framework) {
    conditions.push('framework = @framework');
    params.framework = filter.framework;
  }
  if (filter.status) {
    conditions.push(`(${STATUS_SQL}) = @status`);
    params.status = filter.status;
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  // COUNT 側は status フィルタがあるときだけ @today を参照する(未使用の名前付きパラメータはエラーになる)
  const countParams: Record<string, unknown> = { ...params };
  if (!filter.status) delete countParams.today;
  const total = (
    db.prepare(`SELECT COUNT(*) AS c FROM problems ${where}`).get(countParams) as { c: number }
  ).c;
  const rows = db
    .prepare(
      `SELECT *, (${STATUS_SQL}) AS status,
        (SELECT MAX(created_at) FROM submissions s WHERE s.problem_id = problems.id) AS last_submitted_at
       FROM problems ${where}
       ORDER BY id DESC LIMIT @limit OFFSET @offset`,
    )
    .all({ ...params, limit: filter.limit, offset: (filter.page - 1) * filter.limit }) as Array<
    ProblemRow & { status: ProblemStatus; last_submitted_at: string | null }
  >;
  return {
    items: rows.map((r) => ({
      ...rowToProblem(r),
      status: r.status,
      lastSubmittedAt: r.last_submitted_at ?? undefined,
    })),
    total,
    page: filter.page,
    limit: filter.limit,
  };
}

export function deleteProblem(db: Db, id: number): boolean {
  return db.prepare('DELETE FROM problems WHERE id = ?').run(id).changes > 0;
}

/** 機能9: 重複出題回避用。直近 days 日の同一プロンプト種別(言語+問題タイプ+フレームワーク)の出題タイトル(新しい順)。 */
export function recentProblemTitles(
  db: Db,
  kind: { language: Language; problemType: ProblemType; framework?: Framework },
  days = 30,
): string[] {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = db
    .prepare(
      `SELECT title FROM problems
       WHERE language = ? AND problem_type = ? AND framework = ? AND created_at >= ?
       ORDER BY created_at DESC`,
    )
    .all(kind.language, kind.problemType, kind.framework ?? 'none', cutoff) as Array<{
    title: string;
  }>;
  return rows.map((r) => r.title);
}

interface SubmissionRow {
  id: number;
  problem_id: number;
  code: string;
  status: string;
  test_results: string;
  score: number;
  feedback: string;
  compile_error: string | null;
  error: string | null;
  self_verdict: string | null;
  created_at: string;
}

function rowToSubmission(row: SubmissionRow): Submission {
  return {
    id: row.id,
    problemId: row.problem_id,
    code: row.code,
    status: row.status as Verdict,
    testResults: JSON.parse(row.test_results) as TestResult[],
    score: row.score ?? 0,
    feedback: row.feedback ?? '',
    compileError: row.compile_error ?? undefined,
    error: row.error ?? undefined,
    selfVerdict: (row.self_verdict as Submission['selfVerdict']) ?? undefined,
    createdAt: row.created_at,
  };
}

export function insertSubmission(
  db: Db,
  s: Omit<Submission, 'id' | 'createdAt'>,
): Submission {
  const createdAt = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO submissions (problem_id, code, status, test_results, score, feedback, compile_error, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      s.problemId,
      s.code,
      s.status,
      JSON.stringify(s.testResults),
      s.score,
      s.feedback,
      s.compileError ?? null,
      s.error ?? null,
      createdAt,
    );
  return { ...s, id: Number(result.lastInsertRowid), createdAt };
}

/** 提出一覧の1件に付く問題メタ(学習記録画面のフィルタ・表示用) */
export interface SubmissionListItem extends Submission {
  problemTitle: string;
  problemLanguage: Language;
  problemType: ProblemType;
  problemDifficulty: Difficulty;
  problemTheme: string;
  problemGraderType: GraderType;
  problemFramework: Framework;
}

export function listSubmissions(db: Db, limit = 100, problemId?: number): SubmissionListItem[] {
  const where = problemId !== undefined ? 'WHERE s.problem_id = ?' : '';
  const params = problemId !== undefined ? [problemId, limit] : [limit];
  const rows = db
    .prepare(
      `SELECT s.*, p.title AS problem_title, p.language AS problem_language,
              p.problem_type AS problem_problem_type, p.difficulty AS problem_difficulty,
              p.category AS problem_theme, p.grader_type AS problem_grader_type
       FROM submissions s
       JOIN problems p ON p.id = s.problem_id
       ${where}
       ORDER BY s.id DESC LIMIT ?`,
    )
    .all(...params) as Array<
    SubmissionRow & {
      problem_title: string;
      problem_language: string;
      problem_problem_type: string;
      problem_difficulty: string;
      problem_theme: string;
      problem_framework: string;
      problem_grader_type: string;
    }
  >;
  return rows.map((r) => ({
    ...rowToSubmission(r),
    problemTitle: r.problem_title,
    problemLanguage: (r.problem_language || 'kotlin') as Language,
    problemType: (r.problem_problem_type || 'coding') as ProblemType,
    problemDifficulty: r.problem_difficulty as Difficulty,
    problemTheme: r.problem_theme,
    problemGraderType: (r.problem_grader_type || 'test-exec') as GraderType,
    problemFramework: (r.problem_framework || 'none') as Framework,
  }));
}

export function getSubmission(db: Db, id: number): Submission | null {
  const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(id) as
    | SubmissionRow
    | undefined;
  return row ? rowToSubmission(row) : null;
}

/** 機能14: LLM 採点への自己判定を記録する(復習スケジュールはこちらを優先) */
export function setSelfVerdict(
  db: Db,
  id: number,
  verdict: 'accepted' | 'wrong_answer',
): Submission | null {
  const changed = db
    .prepare('UPDATE submissions SET self_verdict = ? WHERE id = ?')
    .run(verdict, id).changes;
  return changed > 0 ? getSubmission(db, id) : null;
}

/** 機能14: 自己判定「正解」で初期状態の復習エントリを取り下げるために使う */
export function deleteReview(db: Db, problemId: number): boolean {
  return db.prepare('DELETE FROM reviews WHERE problem_id = ?').run(problemId).changes > 0;
}

export function hasAnySubmission(db: Db, problemId: number): boolean {
  return (
    db.prepare('SELECT 1 FROM submissions WHERE problem_id = ? LIMIT 1').get(problemId) !==
    undefined
  );
}

interface ReviewRow {
  problem_id: number;
  next_review_date: string;
  interval: number;
  easiness_factor: number;
  repetition: number;
  updated_at: string;
}

function rowToReview(row: ReviewRow): ReviewState {
  return {
    problemId: row.problem_id,
    nextReviewDate: row.next_review_date,
    interval: row.interval,
    easinessFactor: row.easiness_factor,
    repetition: row.repetition,
    updatedAt: row.updated_at,
  };
}

export function getReview(db: Db, problemId: number): ReviewState | null {
  const row = db.prepare('SELECT * FROM reviews WHERE problem_id = ?').get(problemId) as
    | ReviewRow
    | undefined;
  return row ? rowToReview(row) : null;
}

export function upsertReview(db: Db, review: Omit<ReviewState, 'updatedAt'>): ReviewState {
  const updatedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO reviews (problem_id, next_review_date, interval, easiness_factor, repetition, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(problem_id) DO UPDATE SET
       next_review_date = excluded.next_review_date,
       interval = excluded.interval,
       easiness_factor = excluded.easiness_factor,
       repetition = excluded.repetition,
       updated_at = excluded.updated_at`,
  ).run(
    review.problemId,
    review.nextReviewDate,
    review.interval,
    review.easinessFactor,
    review.repetition,
    updatedAt,
  );
  return { ...review, updatedAt };
}

export function listDueReviews(
  db: Db,
  today: string,
): Array<ReviewState & { problem: Problem }> {
  const rows = db
    .prepare(
      `SELECT r.*, p.id AS p_id FROM reviews r
       JOIN problems p ON p.id = r.problem_id
       WHERE r.next_review_date <= ?
       ORDER BY r.next_review_date ASC`,
    )
    .all(today) as Array<ReviewRow & { p_id: number }>;
  return rows.map((r) => {
    const problem = getProblem(db, r.p_id);
    if (!problem) throw new Error(`review row references missing problem ${r.p_id}`);
    return { ...rowToReview(r), problem };
  });
}
