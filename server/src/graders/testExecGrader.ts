// test-exec Grader: テストケース実行型の採点(Kotlin。機能12 で TypeScript も担う)。
// v1 の KotlinExecutor(コンパイル・実行・タイムアウト・危険操作検査)をラップし、
// 実行結果を統一形式 GradeResult に変換する。
import type { CodeExecutor } from '../services/executor.js';
import type { ExecutionResult, GradeResult, Problem } from '../types.js';
import type { Grader, GraderSubmission } from './index.js';

function buildFeedback(result: ExecutionResult): string {
  switch (result.status) {
    case 'accepted':
      return `全 ${result.testResults.length} 件のテストケースを通過しました。`;
    case 'wrong_answer': {
      const failed = result.testResults.filter((r) => !r.passed).length;
      return `${result.testResults.length} 件中 ${failed} 件のテストケースが失敗しました。`;
    }
    case 'compile_error':
      return result.compileError ?? 'コンパイルに失敗しました。';
    case 'timeout':
      return '実行時間制限を超えました。';
    case 'forbidden':
      return result.error ?? '許可されていない操作が含まれています。';
  }
}

export function executionToGradeResult(result: ExecutionResult): GradeResult {
  const total = result.testResults.length;
  const passed = result.testResults.filter((r) => r.passed).length;
  return {
    verdict: result.status,
    score: total > 0 ? passed / total : 0,
    details: result.testResults,
    feedback: buildFeedback(result),
  };
}

export class TestExecGrader implements Grader {
  readonly type = 'test-exec';

  /**
   * @param defaultExecutor 言語別の指定がない場合に使う実行器(テストではフェイクを全言語に適用)
   * @param languageExecutors 機能12: 問題の language に応じた実行器(kotlin / typescript)
   */
  constructor(
    private readonly defaultExecutor: CodeExecutor,
    private readonly languageExecutors: Record<string, CodeExecutor> = {},
  ) {}

  async grade(problem: Problem, submission: GraderSubmission): Promise<GradeResult> {
    const executor = this.languageExecutors[problem.language] ?? this.defaultExecutor;
    const result = await executor.execute(submission.code, problem.testCases);
    return executionToGradeResult(result);
  }
}
