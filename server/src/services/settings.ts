// 機能10: アプリ設定(外部連携トグル・認証情報)の永続化とマスキング。
// - 平文トークンは DB にのみ保存し、API レスポンスには決して含めない(基準10-3)
// - GET はマスク値(****XXXX)を返し、PUT でマスク値が送られてきた場合は「変更なし」として扱う
import { z } from 'zod';
import type { Db } from '../db.js';
import { DIFFICULTIES, LANGUAGES } from '../types.js';
import type { Difficulty, Language } from '../types.js';

const SETTINGS_KEY = 'app';
const MASK_PREFIX = '****';

export interface TodoistSettings {
  enabled: boolean;
  apiToken: string | null;
  projectId: string | null;
  labels: string[];
  /** 復習ダイジェスト通知の時刻 "HH:MM"(JST、機能11) */
  notifyTime: string;
}

export interface LangfuseSettings {
  enabled: boolean;
  publicKey: string | null;
  secretKey: string | null;
  host: string;
}

/** 機能9: 自動生成スケジュールの設定 */
export interface GenerationSettings {
  enabled: boolean;
  /** 毎日の実行時刻 "HH:MM"(JST) */
  time: string;
  /** 1回の実行で生成する問題数 */
  count: number;
  /** カテゴリ抽選の重み(0 = 出題しない) */
  languageWeights: Record<Language, number>;
  /** 難易度抽選の重み(0 = 出題しない) */
  difficultyWeights: Record<Difficulty, number>;
}

export interface Settings {
  integrations: {
    todoist: TodoistSettings;
    langfuse: LangfuseSettings;
  };
  generation: GenerationSettings;
}

function defaultWeights<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 1])) as Record<K, number>;
}

export function defaultSettings(): Settings {
  return {
    integrations: {
      todoist: { enabled: false, apiToken: null, projectId: null, labels: [], notifyTime: '08:00' },
      langfuse: {
        enabled: false,
        publicKey: null,
        secretKey: null,
        host: 'https://cloud.langfuse.com',
      },
    },
    generation: {
      enabled: false,
      time: '07:00',
      count: 1,
      languageWeights: defaultWeights(LANGUAGES),
      difficultyWeights: defaultWeights(DIFFICULTIES),
    },
  };
}

// PUT で受け付ける形(部分更新)。トークン類は
//   - undefined: 変更しない
//   - '' : クリア
//   - '****...': マスク値の再送 → 変更しない
//   - その他文字列: 新しい値として保存
const secretField = z.string().nullable().optional();

const weightValue = z.number().min(0).max(100);

const updateSchema = z.object({
  integrations: z
    .object({
      todoist: z
        .object({
          enabled: z.boolean().optional(),
          apiToken: secretField,
          projectId: z.string().nullable().optional(),
          labels: z.array(z.string()).optional(),
          notifyTime: z
            .string()
            .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'notifyTime は HH:MM 形式で指定してください')
            .optional(),
        })
        .optional(),
      langfuse: z
        .object({
          enabled: z.boolean().optional(),
          publicKey: secretField,
          secretKey: secretField,
          host: z.string().min(1).optional(),
        })
        .optional(),
    })
    .optional(),
  generation: z
    .object({
      enabled: z.boolean().optional(),
      time: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time は HH:MM 形式で指定してください')
        .optional(),
      count: z.number().int().min(1).max(10).optional(),
      languageWeights: z.record(z.enum(LANGUAGES), weightValue).optional(),
      difficultyWeights: z.record(z.enum(DIFFICULTIES), weightValue).optional(),
    })
    .optional(),
});

export type SettingsUpdate = z.infer<typeof updateSchema>;

export function parseSettingsUpdate(body: unknown):
  | { ok: true; value: SettingsUpdate }
  | { ok: false; error: string } {
  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) return { ok: false, error: parsed.error.message };
  return { ok: true, value: parsed.data };
}

/** DB から平文設定を読む(サーバー内部専用。API レスポンスに直接使わないこと)。 */
export function getSettings(db: Db): Settings {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTINGS_KEY) as
    | { value: string }
    | undefined;
  if (!row) return defaultSettings();
  const stored = JSON.parse(row.value) as Partial<Settings>;
  // 新しい設定項目が増えてもデフォルトで埋まるよう deep merge する
  const base = defaultSettings();
  return {
    integrations: {
      todoist: { ...base.integrations.todoist, ...stored.integrations?.todoist },
      langfuse: { ...base.integrations.langfuse, ...stored.integrations?.langfuse },
    },
    generation: {
      ...base.generation,
      ...stored.generation,
      languageWeights: {
        ...base.generation.languageWeights,
        ...stored.generation?.languageWeights,
      },
      difficultyWeights: {
        ...base.generation.difficultyWeights,
        ...stored.generation?.difficultyWeights,
      },
    },
  };
}

function saveSettings(db: Db, settings: Settings): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(SETTINGS_KEY, JSON.stringify(settings));
}

function applySecret(current: string | null, incoming: string | null | undefined): string | null {
  if (incoming === undefined) return current; // 未指定 → 変更なし
  if (incoming === null || incoming === '') return null; // 明示クリア
  if (incoming.startsWith(MASK_PREFIX)) return current; // マスク値の再送 → 変更なし
  return incoming;
}

export function updateSettings(db: Db, update: SettingsUpdate): Settings {
  const current = getSettings(db);
  const todoist = update.integrations?.todoist;
  const langfuse = update.integrations?.langfuse;
  const generation = update.generation;
  const next: Settings = {
    generation: {
      enabled: generation?.enabled ?? current.generation.enabled,
      time: generation?.time ?? current.generation.time,
      count: generation?.count ?? current.generation.count,
      languageWeights: {
        ...current.generation.languageWeights,
        ...generation?.languageWeights,
      },
      difficultyWeights: {
        ...current.generation.difficultyWeights,
        ...generation?.difficultyWeights,
      },
    },
    integrations: {
      todoist: {
        enabled: todoist?.enabled ?? current.integrations.todoist.enabled,
        apiToken: applySecret(current.integrations.todoist.apiToken, todoist?.apiToken),
        projectId:
          todoist?.projectId === undefined
            ? current.integrations.todoist.projectId
            : todoist.projectId,
        labels: todoist?.labels ?? current.integrations.todoist.labels,
        notifyTime: todoist?.notifyTime ?? current.integrations.todoist.notifyTime,
      },
      langfuse: {
        enabled: langfuse?.enabled ?? current.integrations.langfuse.enabled,
        publicKey: applySecret(current.integrations.langfuse.publicKey, langfuse?.publicKey),
        secretKey: applySecret(current.integrations.langfuse.secretKey, langfuse?.secretKey),
        host: langfuse?.host ?? current.integrations.langfuse.host,
      },
    },
  };
  saveSettings(db, next);
  return next;
}

// ---- API 公開用(マスク済み)形式 ----

export interface MaskedSecret {
  set: boolean;
  masked: string | null;
}

export interface PublicSettings {
  generation: GenerationSettings;
  integrations: {
    todoist: {
      enabled: boolean;
      apiToken: MaskedSecret;
      projectId: string | null;
      labels: string[];
      notifyTime: string;
    };
    langfuse: {
      enabled: boolean;
      publicKey: MaskedSecret;
      secretKey: MaskedSecret;
      host: string;
    };
  };
  /** 設定の不整合(トークン未設定で ON 等)の警告。UI がそのまま表示する */
  warnings: string[];
}

function mask(value: string | null): MaskedSecret {
  if (!value) return { set: false, masked: null };
  return { set: true, masked: `${MASK_PREFIX}${value.slice(-4)}` };
}

export function toPublicSettings(settings: Settings): PublicSettings {
  const { todoist, langfuse } = settings.integrations;
  const warnings: string[] = [];
  if (todoist.enabled && !todoist.apiToken) {
    warnings.push(
      'Todoist 連携が ON ですが API トークンが未設定です。トークンを設定するまで通知は送信されません。',
    );
  }
  if (langfuse.enabled && (!langfuse.publicKey || !langfuse.secretKey)) {
    warnings.push(
      'Langfuse 連携が ON ですがキーが未設定です。キーを設定するまでトレースは送信されません。',
    );
  }
  return {
    generation: settings.generation,
    integrations: {
      todoist: {
        enabled: todoist.enabled,
        apiToken: mask(todoist.apiToken),
        projectId: todoist.projectId,
        labels: todoist.labels,
        notifyTime: todoist.notifyTime,
      },
      langfuse: {
        enabled: langfuse.enabled,
        publicKey: mask(langfuse.publicKey),
        secretKey: mask(langfuse.secretKey),
        host: langfuse.host,
      },
    },
    warnings,
  };
}
