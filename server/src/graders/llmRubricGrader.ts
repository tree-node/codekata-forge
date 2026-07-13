// 機能14: llm-rubric Grader(コードレビュー問題・設計問題)。
// 問題データの testCases をルーブリックとして流用する(SQL のデータセット流用と同じ発想):
//   testCases[i].description    = 採点観点の名前
//   testCases[i].input          = 配点(数値文字列)
//   testCases[i].expectedOutput = 採点ガイダンス(何が書けていれば得点か)
// LLM(RubricJudge)が観点ごとのスコアと根拠フィードバックを返し、
// 配点で重み付けした合計を GradeResult.score(0〜1)にする。
// LLM 採点は誤りうるため、結果には自己判定での上書き手段が用意される(基準14-5、API 層)。
import type { GradeDetail, GradeResult, Problem } from '../types.js';
import type { Grader, GraderSubmission } from './index.js';
import type { RubricCriterion, RubricJudge } from '../services/rubricJudge.js';
import type { LlmTracer } from '../integrations/langfuse.js';

/** 問題データの testCases からルーブリックを復元する。データ不備は明示エラー */
export function parseRubric(problem: Problem): RubricCriterion[] {
  if (problem.testCases.length === 0) {
    throw new Error('llm-rubric の問題にはルーブリック(採点観点)が必要です');
  }
  return problem.testCases.map((tc, index) => {
    const points = Number(tc.input);
    if (!Number.isFinite(points) || points <= 0) {
      throw new Error(
        `ルーブリックの配点が不正です(観点 ${index}: "${tc.input}")。正の数値が必要です`,
      );
    }
    return { index, name: tc.description, points, guidance: tc.expectedOutput };
  });
}

// LLM 採点の verdict しきい値。得点率がこの値以上なら accepted 扱い。
// 自由記述の採点で満点は稀なため 0.8 とする(最終判断は自己判定で上書き可能: 基準14-5)
const ACCEPT_THRESHOLD = 0.8;

export interface LlmRubricGraderDeps {
  judge: RubricJudge;
  /** 機能10-8: 呼び出し時点の設定で Langfuse トレーサーを解決する */
  resolveTracer?: () => LlmTracer;
}

export class LlmRubricGrader implements Grader {
  readonly type = 'llm-rubric';

  constructor(private readonly deps: LlmRubricGraderDeps) {}

  async grade(problem: Problem, submission: GraderSubmission): Promise<GradeResult> {
    const rubric = parseRubric(problem);
    const judgement = await this.deps.judge.judge(problem, rubric, submission.code, {
      tracer: this.deps.resolveTracer?.(),
    });

    const byIndex = new Map(judgement.criteria.map((c) => [c.index, c]));
    let earned = 0;
    let max = 0;
    const details: GradeDetail[] = rubric.map((criterion) => {
      const judged = byIndex.get(criterion.index);
      // LLM が観点を返し損ねた場合は 0 点として明示する(採点を壊さない)
      const score = Math.min(criterion.points, Math.max(0, judged?.score ?? 0));
      earned += score;
      max += criterion.points;
      return {
        index: criterion.index,
        description: criterion.name,
        passed: score >= criterion.points * ACCEPT_THRESHOLD,
        expected: criterion.guidance,
        actual: judged?.feedback ?? '(この観点の採点結果が返りませんでした)',
        score,
        maxScore: criterion.points,
      };
    });

    const ratio = max > 0 ? earned / max : 0;
    const verdict = ratio >= ACCEPT_THRESHOLD ? 'accepted' : ratio > 0 ? 'partial' : 'wrong_answer';
    return {
      verdict,
      score: ratio,
      details,
      feedback: `${judgement.summary}(獲得 ${earned}/${max} 点)`,
    };
  }
}
