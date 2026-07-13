// 機能10: Langfuse 計装。
// 移行元システム(私有)で実績のあったトレース構造を再現する:
//   trace(name, tags, metadata) └─ generation(name, model, input) → output/usage、エラーは level=ERROR
// 実装は Langfuse Ingestion API への直接 POST(fire-and-forget)。
// - トグル OFF / キー未設定のときは一切送信しない(NoopTracer)
// - 送信失敗は LLM 機能を壊さない: 例外は握りつぶし logger に記録するだけ(基準10-10)
import { randomUUID } from 'node:crypto';
import { logger } from '../logger.js';

export interface GenerationStart {
  traceName: string;
  name: string;
  model: string;
  input: unknown;
  metadata?: Record<string, unknown>;
  tags?: string[];
}

export interface GenerationUsage {
  input: number;
  output: number;
}

export interface GenerationHandle {
  end(result: { output: string; usage?: GenerationUsage }): void;
  error(message: string): void;
}

export interface LlmTracer {
  generation(start: GenerationStart): GenerationHandle;
}

/** OFF のときのトレーサー。何もしない(送信 0 を保証する)。 */
export const noopTracer: LlmTracer = {
  generation(): GenerationHandle {
    return { end() {}, error() {} };
  },
};

interface LangfuseTracerOptions {
  publicKey: string;
  secretKey: string;
  host: string;
  /** テスト注入用。省略時は fetch */
  fetchFn?: typeof fetch;
}

interface IngestionEvent {
  id: string;
  type: string;
  timestamp: string;
  body: Record<string, unknown>;
}

/**
 * Langfuse Ingestion API (POST /api/public/ingestion) に trace + generation を
 * 1バッチで送信するトレーサー。送信は await しない fire-and-forget。
 */
export function createLangfuseTracer(options: LangfuseTracerOptions): LlmTracer {
  const fetchFn = options.fetchFn ?? fetch;
  const endpoint = `${options.host.replace(/\/$/, '')}/api/public/ingestion`;
  const auth = Buffer.from(`${options.publicKey}:${options.secretKey}`).toString('base64');

  function send(batch: IngestionEvent[]): void {
    // fire-and-forget: 失敗しても LLM 機能には影響させない
    fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ batch }),
    })
      .then((res) => {
        if (!res.ok) {
          logger.warn(`Langfuse ingestion returned ${res.status}(トレースは破棄されます)`);
        }
      })
      .catch((err) => {
        logger.warn('Langfuse への送信に失敗しました(トレースは破棄されます)', err);
      });
  }

  return {
    generation(start: GenerationStart): GenerationHandle {
      const traceId = randomUUID();
      const generationId = randomUUID();
      const startedAt = new Date().toISOString();

      function buildBatch(
        generationExtra: Record<string, unknown>,
      ): IngestionEvent[] {
        const now = new Date().toISOString();
        return [
          {
            id: randomUUID(),
            type: 'trace-create',
            timestamp: now,
            body: {
              id: traceId,
              name: start.traceName,
              timestamp: startedAt,
              tags: start.tags ?? [],
              metadata: start.metadata ?? {},
            },
          },
          {
            id: randomUUID(),
            type: 'generation-create',
            timestamp: now,
            body: {
              id: generationId,
              traceId,
              name: start.name,
              model: start.model,
              input: start.input,
              startTime: startedAt,
              metadata: start.metadata ?? {},
              ...generationExtra,
            },
          },
        ];
      }

      return {
        end({ output, usage }) {
          try {
            send(
              buildBatch({
                output,
                endTime: new Date().toISOString(),
                ...(usage
                  ? { usage: { input: usage.input, output: usage.output } }
                  : {}),
              }),
            );
          } catch (err) {
            logger.warn('Langfuse トレース構築に失敗しました', err);
          }
        },
        error(message) {
          try {
            send(
              buildBatch({
                level: 'ERROR',
                statusMessage: message,
                endTime: new Date().toISOString(),
              }),
            );
          } catch (err) {
            logger.warn('Langfuse トレース構築に失敗しました', err);
          }
        },
      };
    },
  };
}
