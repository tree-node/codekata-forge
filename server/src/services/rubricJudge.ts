// 機能14: llm-rubric 採点の LLM 呼び出し部分。
// Grader からは RubricJudge インターフェース経由で使い、テストではフェイクに差し替える。
// Anthropic 実装は問題生成(llm.ts)と同じパターン: JSON Schema 出力 + Langfuse 計装 +
// 失敗は LlmUnavailableError(API 層で 503 retryable に変換)。
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { LlmUnavailableError } from './llm.js';
import { noopTracer } from '../integrations/langfuse.js';
import type { LlmTracer } from '../integrations/langfuse.js';
import type { Problem } from '../types.js';
import { logger } from '../logger.js';

/** ルーブリックの採点観点1件(問題データの testCases から復元される) */
export interface RubricCriterion {
  index: number;
  /** 観点名 */
  name: string;
  /** 配点 */
  points: number;
  /** 採点ガイダンス(何が書けていれば得点か) */
  guidance: string;
}

export interface CriterionJudgement {
  index: number;
  /** 0〜配点 の獲得点 */
  score: number;
  /** 根拠フィードバック */
  feedback: string;
}

export interface RubricJudgement {
  criteria: CriterionJudgement[];
  /** 全体講評 */
  summary: string;
}

export interface JudgeOptions {
  tracer?: LlmTracer;
}

export interface RubricJudge {
  judge(
    problem: Problem,
    rubric: RubricCriterion[],
    answer: string,
    options?: JudgeOptions,
  ): Promise<RubricJudgement>;
}

const judgementSchema = z.object({
  criteria: z
    .array(
      z.object({
        index: z.number().int().min(0),
        score: z.number().min(0),
        feedback: z.string().min(1),
      }),
    )
    .min(1),
  summary: z.string().min(1),
});

const JUDGEMENT_JSON_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  required: ['criteria', 'summary'],
  properties: {
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'score', 'feedback'],
        properties: {
          index: { type: 'integer' },
          score: { type: 'number' },
          feedback: { type: 'string' },
        },
      },
    },
    summary: { type: 'string' },
  },
};

export function buildJudgePrompt(
  problem: Problem,
  rubric: RubricCriterion[],
  answer: string,
): string {
  const kind =
    problem.problemType === 'design'
      ? '設計問題'
      : problem.problemType === 'review'
        ? 'コードレビュー問題'
        : problem.framework === 'vue'
          ? 'Vue コンポーネント実装問題'
          : problem.framework === 'react'
            ? 'React コンポーネント実装問題'
            : 'コードレビュー問題';
  const rubricLines = rubric
    .map((r) => `${r.index}. 観点「${r.name}」(配点 ${r.points} 点): ${r.guidance}`)
    .join('\n');
  return `あなたは経験豊富なソフトウェアエンジニアの採点者です。以下の${kind}に対するユーザーの解答を、ルーブリックに沿って採点してください。

## 問題

${problem.description}

## 模範解答(参考)

${problem.solutionCode}

## 採点ルーブリック

${rubricLines}

## ユーザーの解答

${answer}

## 採点の指示

- 各観点について 0 から配点までの整数または 0.5 刻みのスコアを付け、**解答のどの記述を根拠にそのスコアにしたか**を具体的にフィードバックすること
- 解答に書かれていないことを根拠にしない。部分的に正しい場合は部分点を与える
- Mermaid 記法の図が含まれる場合は図の内容も解答として評価する
- criteria の index はルーブリックの番号と一致させること
- summary には全体講評を2〜3文で書くこと`;
}

export class AnthropicRubricJudge implements RubricJudge {
  private readonly client: Pick<Anthropic, 'messages'>;
  private readonly model: string;

  constructor(
    options: {
      apiKey?: string;
      model?: string;
      /** テスト用: Anthropic クライアントの差し替え */
      client?: Pick<Anthropic, 'messages'>;
    } = {},
  ) {
    this.model = options.model ?? process.env.LLM_MODEL ?? 'claude-opus-4-8';
    if (options.client) {
      this.client = options.client;
      return;
    }
    const apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY;
    // サンドボックスのプロキシ資格情報注入に対応(llm.ts と同じ)
    this.client = new Anthropic({
      apiKey: apiKey ?? 'injected-by-sandbox-proxy',
      fetch: apiKey
        ? undefined
        : async (url, init) => {
            const headers = new Headers(init?.headers);
            headers.delete('x-api-key');
            return fetch(url, { ...init, headers });
          },
    });
  }

  async judge(
    problem: Problem,
    rubric: RubricCriterion[],
    answer: string,
    options: JudgeOptions = {},
  ): Promise<RubricJudgement> {
    const tracer = options.tracer ?? noopTracer;
    const messages = [
      { role: 'user' as const, content: buildJudgePrompt(problem, rubric, answer) },
    ];
    // 機能10-8: llm-rubric 採点も Langfuse に記録する
    const generation = tracer.generation({
      traceName: `codekata-forge/grade/${problem.problemType}`,
      name: 'grade-rubric',
      model: this.model,
      input: messages,
      tags: ['codekata-forge', 'grade', problem.problemType],
      metadata: { problemId: problem.id, problemType: problem.problemType },
    });

    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create({
        model: this.model,
        max_tokens: 8000,
        output_config: { format: { type: 'json_schema', schema: JUDGEMENT_JSON_SCHEMA } },
        messages,
      });
    } catch (err) {
      generation.error(err instanceof Error ? err.message : String(err));
      logger.error('LLM 採点の API 呼び出しに失敗しました', err);
      throw new LlmUnavailableError('採点サービスが一時的に利用できません', { cause: err });
    }

    const textBlock = response.content.find(
      (b): b is Anthropic.TextBlock => b.type === 'text',
    );
    if (!textBlock) {
      generation.error('LLMの応答にテキストが含まれていません');
      throw new LlmUnavailableError('LLMの応答にテキストが含まれていません');
    }
    generation.end({
      output: textBlock.text,
      usage: {
        input: response.usage.input_tokens,
        output: response.usage.output_tokens,
      },
    });

    let parsed: unknown;
    try {
      parsed = JSON.parse(textBlock.text);
    } catch (err) {
      throw new LlmUnavailableError('LLMの採点応答がJSONとして解析できません', { cause: err });
    }
    const validated = judgementSchema.safeParse(parsed);
    if (!validated.success) {
      throw new LlmUnavailableError(
        `LLMの採点応答が期待する形式ではありません: ${validated.error.message}`,
      );
    }
    return validated.data;
  }
}
