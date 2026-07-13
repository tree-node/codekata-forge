// 機能11: 復習ダイジェスト通知ジョブ。
// スケジューラ(1日1回)と手動トリガー(POST /api/notifications/review-digest)の両方が
// この同一フローを通る。集約・冪等性・失敗記録は integrations/todoist.ts 側で担保される。
import type { Db } from '../db.js';
import { getSettings } from './settings.js';
import { toDateString } from './sm2.js';
import { sendReviewDigest } from '../integrations/todoist.js';
import type { DigestResult, TodoistClientFactory } from '../integrations/todoist.js';
import * as repo from '../repo.js';

export interface ReviewNotifierDeps {
  db: Db;
  clientFactory: TodoistClientFactory;
  now: () => Date;
  appUrl?: string;
}

/** 当日が復習日の問題(期限超過含む)を集計し、Todoist 連携が ON なら1タスクにまとめて通知する。 */
export async function runReviewDigestJob(deps: ReviewNotifierDeps): Promise<DigestResult> {
  const today = toDateString(deps.now());
  const { todoist } = getSettings(deps.db).integrations;
  const reviews = repo.listDueReviews(deps.db, today);
  return sendReviewDigest(
    { db: deps.db, clientFactory: deps.clientFactory, appUrl: deps.appUrl },
    {
      enabled: todoist.enabled,
      apiToken: todoist.apiToken,
      projectId: todoist.projectId,
      labels: todoist.labels,
      reviews,
      dateIso: today,
    },
  );
}
