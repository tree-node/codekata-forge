import 'dotenv/config';
import { serve } from '@hono/node-server';
import cron from 'node-cron';
import { createApp } from './app.js';
import { createDb } from './db.js';
import { KotlinExecutor } from './services/executor.js';
import { TypeScriptExecutor } from './services/tsExecutor.js';
import { AnthropicProblemGenerator } from './services/llm.js';
import { AnthropicRubricJudge } from './services/rubricJudge.js';
import { getSettings } from './services/settings.js';
import { createScheduler } from './services/scheduler.js';
import { runGenerationJob } from './services/generationJob.js';
import { runReviewDigestJob } from './services/reviewNotifier.js';
import { createTodoistHttpClient } from './integrations/todoist.js';
import { createLangfuseTracer, noopTracer } from './integrations/langfuse.js';
import { logger } from './logger.js';

const port = Number(process.env.PORT ?? 3001);

const db = createDb();
const generator = new AnthropicProblemGenerator();

function resolveTracer() {
  const { langfuse } = getSettings(db).integrations;
  if (!langfuse.enabled || !langfuse.publicKey || !langfuse.secretKey) return noopTracer;
  return createLangfuseTracer({
    publicKey: langfuse.publicKey,
    secretKey: langfuse.secretKey,
    host: langfuse.host,
  });
}

// 機能9: アプリ内スケジューラ。設定変更時は onSettingsChanged 経由で再スケジュール。
const scheduler = createScheduler({
  db,
  cron,
  runJob: async () => {
    const settings = getSettings(db);
    const result = await runGenerationJob({ db, generator, resolveTracer }, settings.generation);
    logger.info(
      `自動生成ジョブ完了: 成功 ${result.succeeded}/${result.requested} 件`,
    );
    return result;
  },
  // 機能11: 1日1回、当日が復習日の問題を集計して Todoist に1タスクで通知
  runReviewDigest: async () => {
    const result = await runReviewDigestJob({
      db,
      clientFactory: createTodoistHttpClient,
      now: () => new Date(),
      appUrl: process.env.APP_URL,
    });
    logger.info(`復習ダイジェスト通知: ${result.status}`);
    return result;
  },
});
scheduler.refresh();

const app = createApp({
  db,
  generator,
  executor: new KotlinExecutor(),
  // 機能12: TypeScript は tsx(esbuild)ベースの実行器で採点する
  languageExecutors: { typescript: new TypeScriptExecutor() },
  // 機能14: レビュー/設計問題の llm-rubric 採点
  rubricJudge: new AnthropicRubricJudge(),
  onSettingsChanged: () => scheduler.refresh(),
});

serve({ fetch: app.fetch, port }, (info) => {
  logger.info(`CodeKata Forge API listening on http://localhost:${info.port}`);
});
