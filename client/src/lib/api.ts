// APIクライアント。サーバーのレスポンス形式 { success, data?, error? } を扱う。

export type Difficulty = 'easy' | 'medium' | 'hard';

export const DIFFICULTIES: Difficulty[] = ['easy', 'medium', 'hard'];

export interface TestCase {
  input: string;
  expectedOutput: string;
  description: string;
}

export interface GeneratedProblem {
  title: string;
  description: string;
  /** 出題テーマ(LLM が生成時に選ぶ自由記述タグ。旧カテゴリを置き換え) */
  theme: string;
  difficulty: Difficulty;
  starterCode: string;
  testCases: TestCase[];
  solutionCode: string;
  explanation: string;
  /** 機能12/13/14: 生成 API が言語・問題タイプ・採点方式を付与する */
  language?: Language;
  graderType?: GraderType;
  problemType?: ProblemType;
  framework?: Framework;
}

/** 問題タイプ(機能14)。review / design は llm-rubric 採点のテキスト解答問題 */
export type ProblemType = 'coding' | 'review' | 'design';
export const PROBLEM_TYPE_LABELS: Record<ProblemType, string> = {
  coding: 'コーディング',
  review: 'コードレビュー',
  design: '設計',
};

export type Language = 'kotlin' | 'typescript' | 'sql';
export const LANGUAGES: Language[] = ['kotlin', 'typescript', 'sql'];

/** フレームワーク/ライブラリ軸(言語と直交)。vue/react は llm-rubric 採点のコンポーネント実装問題 */
export type Framework = 'none' | 'vue' | 'react';
export const FRAMEWORK_LABELS: Record<Framework, string> = {
  none: 'なし',
  vue: 'Vue',
  react: 'React',
};

/** 解答状況(機能15)。要復習 > 正解 > 未着手 の優先で1つに決まる */
export type ProblemStatus = 'untouched' | 'solved' | 'review';

export interface Problem extends GeneratedProblem {
  id: number;
  graderType: GraderType;
  language: Language;
  problemType: ProblemType;
  framework: Framework;
  createdAt: string;
}

/** 問題一覧の1件: 解答状況付き(機能15)+ 最終提出日時(UI刷新) */
export interface ProblemListItem extends Problem {
  status: ProblemStatus;
  lastSubmittedAt?: string;
}

export type SubmissionStatus =
  | 'accepted'
  | 'wrong_answer'
  | 'compile_error'
  | 'timeout'
  | 'forbidden';

/** 機能8: 統一採点結果の verdict(将来の Grader 用に partial を含む) */
export type Verdict = SubmissionStatus | 'partial';

export type GraderType = 'test-exec' | 'result-set' | 'llm-rubric';

/** 統一採点結果の内訳1件。test-exec ではテストケース1件、llm-rubric では採点観点1件。 */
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

export interface SubmissionResult {
  id: number;
  problemId: number;
  /** 統一形式 GradeResult(機能8) */
  verdict: Verdict;
  score: number;
  details: GradeDetail[];
  feedback: string;
  /** 後方互換の別名(verdict/details と同値) */
  status: Verdict;
  testResults: GradeDetail[];
  compileError?: string;
  error?: string;
  /** 機能14: LLM 採点への自己判定上書き */
  selfVerdict?: 'accepted' | 'wrong_answer';
  createdAt: string;
}

/** 学習記録の1件: 提出+問題メタ(UI刷新) */
export interface SubmissionListItem extends SubmissionResult {
  code: string;
  problemTitle: string;
  problemLanguage: Language;
  problemType: ProblemType;
  problemDifficulty: Difficulty;
  problemTheme: string;
  problemGraderType: GraderType;
  problemFramework: Framework;
}

export interface ReviewState {
  problemId: number;
  nextReviewDate: string;
  interval: number;
  easinessFactor: number;
  repetition: number;
  updatedAt: string;
}

export interface DueReview extends ReviewState {
  problem: Problem;
  /** 機能11: 復習予定日を過ぎている(期限超過) */
  isOverdue: boolean;
}

export interface Stats {
  totalSubmissions: number;
  accepted: number;
  accuracy: number;
  todayReviewCount: number;
  daily: Array<{ date: string; count: number }>;
  byLanguage: Array<{ language: Language; total: number; accepted: number; accuracy: number }>;
  byProblemType: Array<{ problemType: ProblemType; total: number; accepted: number; accuracy: number }>;
  byDifficulty: Array<{ difficulty: Difficulty; total: number; accepted: number; accuracy: number }>;
  history: Array<{
    id: number;
    problemId: number;
    problemTitle: string;
    status: Verdict;
    createdAt: string;
  }>;
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...init,
  });
  const body = (await res.json()) as { success: boolean; data?: T; error?: string; retryable?: boolean };
  if (!res.ok || !body.success) {
    throw new ApiRequestError(
      body.error ?? `リクエストに失敗しました (${res.status})`,
      res.status,
      body.retryable ?? false,
    );
  }
  return body.data as T;
}

// ---- 機能10: 設定 ----

export interface MaskedSecret {
  set: boolean;
  masked: string | null;
}

export interface GenerationSettings {
  enabled: boolean;
  time: string;
  count: number;
  languageWeights: Record<Language, number>;
  difficultyWeights: Record<Difficulty, number>;
}

export interface PublicSettings {
  generation: GenerationSettings;
  integrations: {
    todoist: {
      enabled: boolean;
      apiToken: MaskedSecret;
      projectId: string | null;
      labels: string[];
      notifyTime: string;
    };
    langfuse: {
      enabled: boolean;
      publicKey: MaskedSecret;
      secretKey: MaskedSecret;
      host: string;
    };
  };
  warnings: string[];
}

export interface GenerationJobResult {
  requested: number;
  succeeded: number;
  failed: number;
  items: Array<{
    status: 'success' | 'failed';
    language: Language;
    difficulty: Difficulty;
    problemId?: number;
    title?: string;
    attempts: number;
    error?: string;
  }>;
}

export interface SettingsUpdate {
  generation?: Partial<GenerationSettings>;
  integrations?: {
    todoist?: {
      enabled?: boolean;
      apiToken?: string | null;
      projectId?: string | null;
      labels?: string[];
      notifyTime?: string;
    };
    langfuse?: {
      enabled?: boolean;
      publicKey?: string | null;
      secretKey?: string | null;
      host?: string;
    };
  };
}

export const api = {
  listProblems: (params?: {
    difficulty?: string;
    language?: string;
    graderType?: string;
    framework?: string;
    status?: string;
    page?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.difficulty) qs.set('difficulty', params.difficulty);
    if (params?.language) qs.set('language', params.language);
    if (params?.graderType) qs.set('graderType', params.graderType);
    if (params?.framework) qs.set('framework', params.framework);
    if (params?.status) qs.set('status', params.status);
    if (params?.page) qs.set('page', String(params.page));
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return request<{ items: ProblemListItem[]; total: number; page: number; limit: number }>(
      `/api/problems${q ? `?${q}` : ''}`,
    );
  },
  /** 機能15/UI刷新: 提出履歴タブ・学習記録用(problemId で絞り込み) */
  listSubmissions: (problemId?: number, limit = 50) => {
    const qs = new URLSearchParams();
    if (problemId !== undefined) qs.set('problemId', String(problemId));
    qs.set('limit', String(limit));
    return request<SubmissionListItem[]>(`/api/submissions?${qs.toString()}`);
  },
  /** UI刷新: 学習記録詳細の直リンク用 */
  getSubmission: (id: number) => request<SubmissionListItem>(`/api/submissions/${id}`),
  getProblem: (id: number) => request<Problem>(`/api/problems/${id}`),
  createProblem: (p: GeneratedProblem) =>
    request<Problem>('/api/problems', { method: 'POST', body: JSON.stringify(p) }),
  deleteProblem: (id: number) => request<{ id: number }>(`/api/problems/${id}`, { method: 'DELETE' }),
  generateProblem: (
    difficulty: Difficulty,
    language: Language = 'kotlin',
    problemType: ProblemType = 'coding',
    framework: Framework = 'none',
  ) =>
    request<GeneratedProblem>('/api/problems/generate', {
      method: 'POST',
      body: JSON.stringify({ difficulty, language, problemType, framework }),
    }),
  /**
   * UI改善: 進捗ストリーミング付きの問題生成。
   * SSE(progress/done/error)を読み、受信文字数を onProgress で通知する。
   */
  generateProblemStream: async (
    difficulty: Difficulty,
    language: Language,
    problemType: ProblemType,
    framework: Framework,
    onProgress: (chars: number) => void,
  ): Promise<GeneratedProblem> => {
    const res = await fetch('/api/problems/generate/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ difficulty, language, problemType, framework }),
    });
    // ストリーミング開始前のエラー(バリデーション等)は通常の JSON エラー
    if (!res.ok || !res.body) {
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        retryable?: boolean;
      };
      throw new ApiRequestError(
        body.error ?? `リクエストに失敗しました (${res.status})`,
        res.status,
        body.retryable ?? false,
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let problem: GeneratedProblem | null = null;

    const handleEvent = (block: string) => {
      let event = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!data) return;
      if (event === 'progress') {
        onProgress((JSON.parse(data) as { chars: number }).chars);
      } else if (event === 'done') {
        problem = JSON.parse(data) as GeneratedProblem;
      } else if (event === 'error') {
        const err = JSON.parse(data) as { error: string; retryable?: boolean };
        throw new ApiRequestError(err.error, 503, err.retryable ?? false);
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        handleEvent(block);
      }
    }
    if (buffer.trim()) handleEvent(buffer);
    if (!problem) {
      throw new ApiRequestError('生成結果を受信できませんでした', 502, true);
    }
    return problem;
  },
  /** 機能14: LLM 採点への自己判定(復習スケジュールはこちらを優先) */
  selfAssess: (submissionId: number, verdict: 'accepted' | 'wrong_answer') =>
    request<SubmissionResult & { review: ReviewState | null }>(
      `/api/submissions/${submissionId}/self-assessment`,
      { method: 'POST', body: JSON.stringify({ verdict }) },
    ),
  submit: (problemId: number, code: string) =>
    request<SubmissionResult>('/api/submissions', {
      method: 'POST',
      body: JSON.stringify({ problemId, code }),
    }),
  todayReviews: () => request<DueReview[]>('/api/reviews/today'),
  getReview: (problemId: number) => request<ReviewState>(`/api/reviews/${problemId}`),
  gradeReview: (problemId: number, quality: number) =>
    request<ReviewState>(`/api/reviews/${problemId}`, {
      method: 'POST',
      body: JSON.stringify({ quality }),
    }),
  stats: () => request<Stats>('/api/stats'),
  getSettings: () => request<PublicSettings>('/api/settings'),
  updateSettings: (update: SettingsUpdate) =>
    request<PublicSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(update) }),
  runGenerationNow: () =>
    request<GenerationJobResult>('/api/generation/run-now', { method: 'POST', body: '{}' }),
};
