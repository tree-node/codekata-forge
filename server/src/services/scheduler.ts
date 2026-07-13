// 機能9: アプリ内スケジューラ(node-cron)。
// reference の GitHub Actions cron を置き換える。設定(時刻・生成数・重み)は
// DB の設定から読み、設定変更時に refresh() で再スケジュールされる。
// ジョブ内の例外はすべて捕捉し、アプリ本体を落とさない。
import type { Db } from '../db.js';
import { getSettings } from './settings.js';
import { logger } from '../logger.js';

/** node-cron 互換の最小インターフェース(テストでフェイクに差し替える)。 */
export interface CronTask {
  stop(): void;
}

export interface CronLike {
  schedule(expression: string, fn: () => void, options?: { timezone?: string }): CronTask;
}

/** "HH:MM" → cron 式("M H * * *")。 */
export function computeCronExpression(time: string): string {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) {
    throw new Error(`時刻の形式が不正です(HH:MM): ${time}`);
  }
  const [, hour, minute] = match;
  return `${Number(minute)} ${Number(hour)} * * *`;
}

export interface SchedulerDeps {
  db: Db;
  cron: CronLike;
  /** 実際の生成処理。例外はスケジューラ側で捕捉される */
  runJob: () => Promise<unknown>;
  /** 機能11: 復習ダイジェスト通知(1日1回)。省略時はスケジュールしない */
  runReviewDigest?: () => Promise<unknown>;
  /** reference の JST 統一(config.py)を踏襲 */
  timezone?: string;
}

export interface Scheduler {
  /** 設定を読み直してスケジュールを組み直す(設定変更時・起動時に呼ぶ) */
  refresh(): void;
  stop(): void;
  /** 現在スケジュールされている生成ジョブの cron 式(未スケジュール時 null)。テスト・診断用 */
  currentExpression(): string | null;
  /** 現在スケジュールされている復習通知ジョブの cron 式(未スケジュール時 null) */
  reviewDigestExpression(): string | null;
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const timezone = deps.timezone ?? 'Asia/Tokyo';
  let generationTask: CronTask | null = null;
  let generationExpr: string | null = null;
  let digestTask: CronTask | null = null;
  let digestExpr: string | null = null;

  function stop(): void {
    generationTask?.stop();
    generationTask = null;
    generationExpr = null;
    digestTask?.stop();
    digestTask = null;
    digestExpr = null;
  }

  /** ジョブの失敗はアプリを落とさない(基準9-5 / 10-7)。 */
  function scheduleSafely(
    label: string,
    time: string,
    job: () => Promise<unknown>,
  ): { task: CronTask; expression: string } | null {
    let expr: string;
    try {
      expr = computeCronExpression(time);
    } catch (err) {
      logger.error(`${label} の時刻設定が不正なためスケジュールしません`, err);
      return null;
    }
    const task = deps.cron.schedule(
      expr,
      () => {
        job().catch((err) => {
          logger.error(`${label} が失敗しました(アプリは継続します)`, err);
        });
      },
      { timezone },
    );
    logger.info(`${label}: 毎日 ${time} (${timezone}, cron="${expr}")`);
    return { task, expression: expr };
  }

  function refresh(): void {
    stop();
    const settings = getSettings(deps.db);

    if (settings.generation.enabled) {
      const scheduled = scheduleSafely('自動生成スケジュール', settings.generation.time, deps.runJob);
      if (scheduled) {
        generationTask = scheduled.task;
        generationExpr = scheduled.expression;
      }
    } else {
      logger.info('自動生成スケジュール: 無効');
    }

    // 機能11: 復習ダイジェスト通知(1日1回)。Todoist 連携 ON のときだけスケジュールする。
    // 同日重複は sendReviewDigest 側の冪等性でも防がれる(基準11-4)。
    if (deps.runReviewDigest && settings.integrations.todoist.enabled) {
      const scheduled = scheduleSafely(
        '復習ダイジェスト通知',
        settings.integrations.todoist.notifyTime,
        deps.runReviewDigest,
      );
      if (scheduled) {
        digestTask = scheduled.task;
        digestExpr = scheduled.expression;
      }
    }
  }

  return {
    refresh,
    stop,
    currentExpression: () => generationExpr,
    reviewDigestExpression: () => digestExpr,
  };
}
