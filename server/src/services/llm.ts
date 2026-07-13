import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { DIFFICULTIES } from '../types.js';
import type { Difficulty, Framework, GeneratedProblem, Language, ProblemType } from '../types.js';
import { noopTracer } from '../integrations/langfuse.js';
import type { LlmTracer } from '../integrations/langfuse.js';
import { logger } from '../logger.js';

/** LLM呼び出し失敗(リトライ可能)を表すエラー。API層で503に変換する。 */
export class LlmUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LlmUnavailableError';
  }
}

export interface GenerateOptions {
  /** 機能10: LLM 呼び出しの計装(Langfuse)。省略時は記録しない */
  tracer?: LlmTracer;
  /** 機能9: 重複出題回避。直近の同カテゴリ出題タイトル(別 user メッセージとして渡す) */
  recentTitles?: string[];
  /** 機能12/13: 出題言語(プロンプトファイルの選択)。省略時は kotlin */
  language?: Language;
  /** 機能14: 問題タイプ。review / design のときは専用プロンプトを使い llm-rubric 用の問題を生成する */
  problemType?: ProblemType;
  /** フレームワーク軸。vue / react は専用プロンプト + llm-rubric 用のルーブリックを生成する */
  framework?: Framework;
  /** UI改善: 生成の進捗通知(LLM 応答の受信文字数)。指定するとストリーミングで生成する */
  onProgress?: (charsReceived: number) => void;
}

export interface ProblemGenerator {
  generateProblem(difficulty: Difficulty, options?: GenerateOptions): Promise<GeneratedProblem>;
}

const generatedProblemSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  theme: z.string().min(1),
  starterCode: z.string().min(1),
  // SQL(result-set)はデータセット1件から許可。コード問題は下の言語別チェックで3件以上を要求する
  testCases: z
    .array(
      z.object({
        input: z.string(),
        expectedOutput: z.string(),
        description: z.string(),
      }),
    )
    .min(1),
  solutionCode: z.string().min(1),
  explanation: z.string().min(1),
});

const OUTPUT_JSON_SCHEMA = {
  type: 'object' as const,
  additionalProperties: false,
  required: ['title', 'description', 'theme', 'starterCode', 'testCases', 'solutionCode', 'explanation'],
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    theme: { type: 'string' },
    starterCode: { type: 'string' },
    testCases: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['input', 'expectedOutput', 'description'],
        properties: {
          input: { type: 'string' },
          expectedOutput: { type: 'string' },
          description: { type: 'string' },
        },
      },
    },
    solutionCode: { type: 'string' },
    explanation: { type: 'string' },
  },
};

// プロンプト本文はコードにハードコードせずファイルから読む。
// 移行元システムで運用実績のあるプロンプトをベースにしている。
// ビルド時は dist/prompts にコピーされる(server の build スクリプト参照)。
const PROMPTS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'prompts');
const promptCache = new Map<string, string>();

export function loadPromptFile(language: string): string {
  const cached = promptCache.get(language);
  if (cached) return cached;
  const text = fs.readFileSync(path.join(PROMPTS_DIR, `${language}.md`), 'utf8');
  promptCache.set(language, text);
  return text;
}

function buildPrompt(
  difficulty: Difficulty,
  language: Language,
  problemType: ProblemType,
  framework: Framework,
): string {
  // 出題テーマはプロンプト内のテーマ一覧から LLM が選ぶ(元システムの設計。カテゴリ指定は廃止)。
  // プロンプトの選択: review/design > フレームワーク(vue/react) > 言語
  const base =
    problemType !== 'coding'
      ? loadPromptFile(problemType)
      : framework !== 'none'
        ? loadPromptFile(framework)
        : loadPromptFile(language);
  const languageLine =
    problemType !== 'coding' ? `\n- 対象言語: ${language}(コード例はこの言語で書くこと)` : '';
  return `${base}

## 今回の出題指定

- 難易度: ${difficulty}${languageLine}`;
}

/**
 * 重複出題回避のための追加指示。移行元システムの文面と
 * 「プロンプト本文には変数を埋め込まず別 user メッセージとして渡す」方式(ADR D2)を流用。
 */
export function buildAvoidMessage(recentTitles: string[]): string | null {
  if (recentTitles.length === 0) return null;
  const listing = recentTitles.map((t) => `- ${t}`).join('\n');
  return (
    '## 過去の出題(重複させないこと)\n\n' +
    '以下は同じカテゴリで直近に出題した問題の一覧です。' +
    'テーマ・題材・問題構成のいずれもが既出と重複しないよう、' +
    '必ず別のテーマ・別の題材で新しい問題を作成してください。\n\n' +
    listing
  );
}

export class AnthropicProblemGenerator implements ProblemGenerator {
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
    if (options.client) {
      this.client = options.client;
      this.model = options.model ?? process.env.LLM_MODEL ?? 'claude-opus-4-8';
      return;
    }
    const apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY;
    // サンドボックス環境ではプロキシがネットワーク層で資格情報を注入する。
    // その場合 x-api-key ヘッダーが「存在しない」ことが条件なので、
    // ダミーキーで SDK を初期化しつつ送信前にヘッダーを取り除く。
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
    this.model = options.model ?? process.env.LLM_MODEL ?? 'claude-opus-4-8';
  }

  async generateProblem(
    difficulty: Difficulty,
    options: GenerateOptions = {},
  ): Promise<GeneratedProblem> {
    const tracer = options.tracer ?? noopTracer;
    const language = options.language ?? 'kotlin';
    const problemType = options.problemType ?? 'coding';
    const framework = options.framework ?? 'none';
    const messages = [
      { role: 'user' as const, content: buildPrompt(difficulty, language, problemType, framework) },
    ];
    const avoidMessage = buildAvoidMessage(options.recentTitles ?? []);
    if (avoidMessage) {
      messages.push({ role: 'user' as const, content: avoidMessage });
    }
    // 移行元システムと同型のトレース構造:
    //   trace: codekata-forge/generate/{プロンプト種別} └─ generation: generate-problem
    const promptKind =
      problemType !== 'coding' ? problemType : framework !== 'none' ? framework : language;
    const generation = tracer.generation({
      traceName: `codekata-forge/generate/${promptKind}`,
      name: 'generate-problem',
      model: this.model,
      input: messages,
      tags: ['codekata-forge', 'generate', promptKind],
      metadata: { difficulty, language, problemType, framework },
    });

    const request = {
      model: this.model,
      max_tokens: 16000,
      output_config: { format: { type: 'json_schema' as const, schema: OUTPUT_JSON_SCHEMA } },
      messages,
    };

    let text = '';
    let usage = { input: 0, output: 0 };
    try {
      if (options.onProgress) {
        // ストリーミング: 受信文字数を逐次通知する(進捗ゲージ用)
        const stream = await this.client.messages.create({ ...request, stream: true });
        for await (const event of stream) {
          if (event.type === 'message_start') {
            usage.input = event.message.usage.input_tokens;
          } else if (
            event.type === 'content_block_delta' &&
            event.delta.type === 'text_delta'
          ) {
            text += event.delta.text;
            options.onProgress(text.length);
          } else if (event.type === 'message_delta') {
            usage.output = event.usage.output_tokens;
          }
        }
      } else {
        const response = await this.client.messages.create(request);
        const textBlock = response.content.find(
          (b): b is Anthropic.TextBlock => b.type === 'text',
        );
        text = textBlock?.text ?? '';
        usage = { input: response.usage.input_tokens, output: response.usage.output_tokens };
      }
    } catch (err) {
      generation.error(err instanceof Error ? err.message : String(err));
      logger.error('LLM API call failed', err);
      throw new LlmUnavailableError('問題生成サービスが一時的に利用できません', { cause: err });
    }

    if (!text) {
      generation.error('LLMの応答にテキストが含まれていません');
      throw new LlmUnavailableError('LLMの応答にテキストが含まれていません');
    }
    // 結果と token 使用量を記録
    generation.end({ output: text, usage });
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new LlmUnavailableError('LLMの応答がJSONとして解析できません', { cause: err });
    }
    const validated = generatedProblemSchema.safeParse(parsed);
    if (!validated.success) {
      throw new LlmUnavailableError(
        `LLMの応答が期待する形式ではありません: ${validated.error.message}`,
      );
    }
    // コード問題のみテストケース3件以上を要求(SQL はデータセット、review/design/vue/react はルーブリック観点)
    if (
      language !== 'sql' &&
      problemType === 'coding' &&
      framework === 'none' &&
      validated.data.testCases.length < 3
    ) {
      throw new LlmUnavailableError(
        'LLMの応答が期待する形式ではありません: テストケースは3件以上必要です',
      );
    }
    return { ...validated.data, difficulty };
  }
}

export function isValidDifficulty(v: unknown): v is Difficulty {
  return typeof v === 'string' && (DIFFICULTIES as readonly string[]).includes(v);
}
