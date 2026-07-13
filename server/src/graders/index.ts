// 機能8: 採点エンジンの抽象化。
// すべての採点は Grader インターフェース経由で行い、結果は統一形式 GradeResult で返す。
// 新しい言語・問題タイプの追加は「新しい Grader の追加」で完結させる。
import type { GradeResult, Problem } from '../types.js';
import type { CodeExecutor } from '../services/executor.js';
import { TestExecGrader } from './testExecGrader.js';
import { ResultSetGrader } from './resultSetGrader.js';
import { LlmRubricGrader } from './llmRubricGrader.js';
import type { RubricJudge } from '../services/rubricJudge.js';
import type { LlmTracer } from '../integrations/langfuse.js';

export interface GraderSubmission {
  code: string;
}

export interface Grader {
  readonly type: string;
  grade(problem: Problem, submission: GraderSubmission): Promise<GradeResult>;
}

/** 未知・未実装の graderType を明示的に表すエラー(機能8-5)。 */
export class UnknownGraderError extends Error {
  constructor(graderType: string, registered: string[]) {
    super(
      `採点方式 '${graderType}' は利用できません。利用可能: ${registered.join(', ')}`,
    );
    this.name = 'UnknownGraderError';
  }
}

export interface GraderRegistry {
  /** 対応する Grader を返す。未登録なら UnknownGraderError を投げる。 */
  get(graderType: string): Grader;
  registeredTypes(): string[];
}

export interface GraderRegistryDeps {
  /** test-exec の既定実行器。languageExecutors に無い言語はこれで実行する */
  executor: CodeExecutor;
  /** 機能12: 言語別の実行器(例: { typescript: new TypeScriptExecutor() }) */
  languageExecutors?: Record<string, CodeExecutor>;
  /** 機能13: SQL 採点のタイムアウト等(テスト用) */
  resultSet?: { runTimeoutMs?: number };
  /** 機能14: llm-rubric 採点の LLM。未指定なら llm-rubric は未登録(=提出時に明示エラー) */
  rubricJudge?: RubricJudge;
  /** 機能14: llm-rubric 採点の Langfuse 計装(呼び出し時点の設定で解決) */
  resolveTracer?: () => LlmTracer;
}

export function createGraderRegistry(deps: GraderRegistryDeps): GraderRegistry {
  const graders = new Map<string, Grader>();
  const register = (grader: Grader) => graders.set(grader.type, grader);

  register(new TestExecGrader(deps.executor, deps.languageExecutors ?? {}));
  register(new ResultSetGrader(deps.resultSet));
  // 機能14: RubricJudge が与えられたときだけ llm-rubric を登録する
  if (deps.rubricJudge) {
    register(new LlmRubricGrader({ judge: deps.rubricJudge, resolveTracer: deps.resolveTracer }));
  }

  return {
    get(graderType: string): Grader {
      const grader = graders.get(graderType);
      if (!grader) {
        throw new UnknownGraderError(graderType, [...graders.keys()]);
      }
      return grader;
    },
    registeredTypes(): string[] {
      return [...graders.keys()];
    },
  };
}
