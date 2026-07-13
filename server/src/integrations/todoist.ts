// 機能10/11: Todoist 連携。
// 移行元システムで実績のあった通知文面と
// API 呼び出しパターン(content/description/due_date/priority/project_id/labels)を流用。
// - トグル OFF またはトークン未設定のときは Todoist API を一切呼ばない
// - API 失敗は復習機能を壊さない(notification_log に記録するのみ)
import type { Db } from '../db.js';
import type { ReviewState, Problem } from '../types.js';
import { logger } from '../logger.js';

export interface TodoistTaskArgs {
  content: string;
  description: string;
  due_date: string;
  priority: number;
  project_id?: string;
  labels?: string[];
}

export interface TodoistClient {
  addTask(args: TodoistTaskArgs): Promise<{ id: string }>;
}

export type TodoistClientFactory = (apiToken: string) => TodoistClient;

const TODOIST_TASKS_URL = 'https://api.todoist.com/rest/v2/tasks';

/** Todoist REST API v2 の HTTP クライアント(本番用)。 */
export function createTodoistHttpClient(apiToken: string): TodoistClient {
  return {
    async addTask(args: TodoistTaskArgs): Promise<{ id: string }> {
      const res = await fetch(TODOIST_TASKS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(args),
      });
      if (!res.ok) {
        throw new Error(`Todoist API error: ${res.status} ${await res.text()}`);
      }
      return (await res.json()) as { id: string };
    },
  };
}

export type DueReviewItem = ReviewState & { problem: Problem };

/**
 * 復習ダイジェストのタスク素材を組み立てる。
 * 文面は移行元システムの週次復習タスクの骨格
 * (📋 見出し + 件数 / 候補の箇条書き(古い順) / 「消化したら更新」)を流用し、
 * リンク先を Notion からアプリの復習キューに差し替えている。
 */
export function buildReviewDigestTask(
  reviews: DueReviewItem[],
  dueIso: string,
  appUrl: string,
): Pick<TodoistTaskArgs, 'content' | 'description' | 'due_date' | 'priority'> {
  const lines = reviews
    .map((r) => `- ${r.problem.title}（${r.problem.theme}, 復習日 ${r.nextReviewDate}）`)
    .join('\n');
  return {
    content: `📋 今日の復習: ${reviews.length} 件`,
    description:
      `今日が復習日の問題:\n${lines || '- なし🎉'}\n\n` +
      `復習キュー:\n${appUrl}/reviews\n\n` +
      '消化したら復習キューで自己評価を記録してください。',
    due_date: dueIso,
    // 移行元と同じ「中の上」(1=低〜4=高)
    priority: 3,
  };
}

export interface ReviewDigestDeps {
  db: Db;
  clientFactory: TodoistClientFactory;
  appUrl?: string;
}

export type DigestResult =
  | { status: 'sent'; taskCount: number }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; reason: string };

const NOTIFICATION_TYPE = 'review-digest';

function hasSentToday(db: Db, dateIso: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM notification_log WHERE type = ? AND date = ? AND status = 'sent' LIMIT 1`,
      )
      .get(NOTIFICATION_TYPE, dateIso) !== undefined
  );
}

function logNotification(db: Db, dateIso: string, status: string, detail: string): void {
  db.prepare(
    `INSERT INTO notification_log (type, date, status, detail, created_at) VALUES (?, ?, ?, ?, ?)`,
  ).run(NOTIFICATION_TYPE, dateIso, status, detail, new Date().toISOString());
}

/**
 * 今日が復習日の問題を Todoist に1タスクへまとめて通知する(機能10-4 / 11-3)。
 * - トグル OFF: 何もしない(API 呼び出し 0)
 * - トークン未設定: 何もしない(API 呼び出し 0、skipped 記録)
 * - 同日送信済み: skip(冪等性、機能11-4)
 * - API 失敗: failed 記録のみで throw しない(機能10-7)
 */
export async function sendReviewDigest(
  deps: ReviewDigestDeps,
  params: {
    enabled: boolean;
    apiToken: string | null;
    projectId?: string | null;
    labels?: string[];
    reviews: DueReviewItem[];
    dateIso: string;
  },
): Promise<DigestResult> {
  const { db, clientFactory } = deps;
  const appUrl = deps.appUrl ?? 'http://localhost:5173';

  if (!params.enabled) {
    return { status: 'skipped', reason: 'todoist integration is disabled' };
  }
  if (!params.apiToken) {
    logNotification(db, params.dateIso, 'skipped', 'api token not configured');
    return { status: 'skipped', reason: 'api token not configured' };
  }
  if (params.reviews.length === 0) {
    return { status: 'skipped', reason: 'no reviews due today' };
  }
  if (hasSentToday(db, params.dateIso)) {
    return { status: 'skipped', reason: 'already sent today' };
  }

  const task = buildReviewDigestTask(params.reviews, params.dateIso, appUrl);
  const args: TodoistTaskArgs = {
    ...task,
    ...(params.projectId ? { project_id: params.projectId } : {}),
    ...(params.labels && params.labels.length > 0 ? { labels: params.labels } : {}),
  };

  try {
    const created = await clientFactory(params.apiToken).addTask(args);
    logNotification(db, params.dateIso, 'sent', `task_id=${created.id}`);
    logger.info(`Todoist 復習タスク作成: id=${created.id}`);
    return { status: 'sent', taskCount: params.reviews.length };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logNotification(db, params.dateIso, 'failed', reason);
    logger.error('Todoist 連携に失敗しました(復習機能には影響しません)', err);
    return { status: 'failed', reason };
  }
}
