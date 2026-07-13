// 共有型定義

export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

export interface TestCase {
  input: string;
  expectedOutput: string;
  description: string;
}

// 採点方式(機能8)。問題タイプの追加 = Grader の追加で完結させる。
export const GRADER_TYPES = ['test-exec', 'result-set', 'llm-rubric'] as const;
export type GraderType = (typeof GRADER_TYPES)[number];

// 出題言語(機能15 でフィルタ導入、機能12/13 で typescript / sql の実行を追加予定)
export const LANGUAGES = ['kotlin', 'typescript', 'sql'] as const;
export type Language = (typeof LANGUAGES)[number];

// 解答状況(機能15 の問題一覧アイコン/フィルタ)。
// review(要復習) > solved(正解) > untouched(未着手) の優先で1つに決まる。
export const PROBLEM_STATUSES = ['untouched', 'solved', 'review'] as const;
export type ProblemStatus = (typeof PROBLEM_STATUSES)[number];

// 問題タイプ(機能14)。coding=従来のコーディング問題、
// review=コードレビュー問題、design=設計問題(いずれもテキスト解答 + llm-rubric 採点)
export const PROBLEM_TYPES = ['coding', 'review', 'design'] as const;
export type ProblemType = (typeof PROBLEM_TYPES)[number];

// フレームワーク/ライブラリ軸(言語とは直交)。vue / react は TypeScript 上の
// コンポーネント実装問題で、Phase 1 では llm-rubric(観点別採点)で採点する。
export const FRAMEWORKS = ['none', 'vue', 'react'] as const;
export type Framework = (typeof FRAMEWORKS)[number];

export interface GeneratedProblem {
  title: string;
  description: string;
  /** 出題テーマ(LLM が生成時に選ぶ自由記述。旧「カテゴリ」を置き換え) */
  theme: string;
  difficulty: Difficulty;
  starterCode: string;
  testCases: TestCase[];
  solutionCode: string;
  explanation: string;
}

export interface Problem extends GeneratedProblem {
  id: number;
  graderType: GraderType;
  language: Language;
  problemType: ProblemType;
  framework: Framework;
  createdAt: string;
}

/** 問題一覧の1件(機能15): 解答状況付き。 */
export interface ProblemListItem extends Problem {
  status: ProblemStatus;
  /** 最終提出日時(未提出なら undefined)。UI刷新で問題バンクカードに表示 */
  lastSubmittedAt?: string;
}

export type SubmissionStatus =
  | 'accepted'
  | 'wrong_answer'
  | 'compile_error'
  | 'timeout'
  | 'forbidden';

/** 採点の内訳1件(統一形式)。test-exec ではテストケース1件、llm-rubric では採点観点1件に対応する。 */
export interface GradeDetail {
  index: number;
  description: string;
  passed: boolean;
  input?: string;
  expected?: string;
  actual?: string;
  timeMs?: number;
  timedOut?: boolean;
  /** 機能14: llm-rubric の観点ごとのスコア(獲得点/配点) */
  score?: number;
  maxScore?: number;
}

/** test-exec(テストケース実行)の詳細。GradeDetail の全フィールドが必須になる。 */
export interface TestResult extends GradeDetail {
  input: string;
  expected: string;
  actual: string;
  timeMs: number;
  timedOut: boolean;
}

export interface ExecutionResult {
  status: SubmissionStatus;
  compileError?: string;
  error?: string;
  testResults: TestResult[];
}

// ---- 機能8: 統一採点結果 ----
// どの Grader も GradeResult を返し、結果表示 UI は同一コンポーネントで描画する。

export type Verdict = SubmissionStatus | 'partial';

export interface GradeResult {
  verdict: Verdict;
  /** 0〜1 の得点率 */
  score: number;
  details: GradeDetail[];
  /** 人間向けの要約・フィードバック(コンパイルエラー本文など) */
  feedback: string;
}

export interface Submission {
  id: number;
  problemId: number;
  code: string;
  /** GradeResult.verdict と同値(後方互換のため status 名で保持) */
  status: Verdict;
  testResults: GradeDetail[];
  score: number;
  feedback: string;
  compileError?: string;
  error?: string;
  /** 機能14: LLM 採点への自己判定上書き(復習スケジュールはこちらを優先) */
  selfVerdict?: 'accepted' | 'wrong_answer';
  createdAt: string;
}

export interface ReviewState {
  problemId: number;
  nextReviewDate: string; // YYYY-MM-DD
  interval: number;
  easinessFactor: number;
  repetition: number;
  updatedAt: string;
}

export interface ApiSuccess<T> {
  success: true;
  data: T;
}

export interface ApiError {
  success: false;
  error: string;
  retryable?: boolean;
}
