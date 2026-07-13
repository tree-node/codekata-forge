// 機能10: 外部連携の設定画面。
// - 各連携のトグルと認証情報の入力
// - トークンは平文では表示されない(サーバーがマスク値のみ返す)。入力欄は書き込み専用
// - トークン未設定のまま ON にするとサーバーが warnings を返し、ここに警告表示する
import { useEffect, useState } from 'react';
import type { GenerationJobResult, PublicSettings } from '../lib/api';
import { api, DIFFICULTIES, LANGUAGES } from '../lib/api';

interface SecretInputProps {
  label: string;
  testId: string;
  maskedValue: string | null;
  isSet: boolean;
  value: string;
  onChange: (v: string) => void;
}

function SecretInput({ label, testId, maskedValue, isSet, value, onChange }: SecretInputProps) {
  return (
    <label className="flex flex-col text-sm gap-1">
      <span>
        {label}
        {isSet && (
          <span data-testid={`${testId}-masked`} className="ml-2 text-xs text-slate-500">
            設定済み: {maskedValue}
          </span>
        )}
      </span>
      <input
        data-testid={testId}
        type="password"
        autoComplete="off"
        className="border border-slate-300 rounded px-2 py-1.5"
        placeholder={isSet ? '変更する場合のみ入力(空欄で維持)' : 'トークンを入力'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function Toggle({
  label,
  testId,
  checked,
  onChange,
}: {
  label: string;
  testId: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 font-medium">
      <input
        data-testid={testId}
        type="checkbox"
        className="w-4 h-4 accent-primary"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 入力中のシークレット(空 = 変更しない)
  const [todoistToken, setTodoistToken] = useState('');
  const [todoistProject, setTodoistProject] = useState('');
  const [todoistLabels, setTodoistLabels] = useState('');
  const [todoistNotifyTime, setTodoistNotifyTime] = useState('08:00');
  const [lfPublicKey, setLfPublicKey] = useState('');
  const [lfSecretKey, setLfSecretKey] = useState('');
  const [lfHost, setLfHost] = useState('');
  const [todoistEnabled, setTodoistEnabled] = useState(false);
  const [langfuseEnabled, setLangfuseEnabled] = useState(false);

  // 自動生成スケジュール(機能9)
  const [genEnabled, setGenEnabled] = useState(false);
  const [genTime, setGenTime] = useState('07:00');
  const [genCount, setGenCount] = useState(1);
  const [languageWeights, setLanguageWeights] = useState<Record<string, number>>({});
  const [difficultyWeights, setDifficultyWeights] = useState<Record<string, number>>({});
  const [generating, setGenerating] = useState(false);
  const [genResult, setGenResult] = useState<GenerationJobResult | null>(null);

  useEffect(() => {
    void api.getSettings().then((s) => {
      setSettings(s);
      setTodoistEnabled(s.integrations.todoist.enabled);
      setLangfuseEnabled(s.integrations.langfuse.enabled);
      setTodoistProject(s.integrations.todoist.projectId ?? '');
      setTodoistLabels(s.integrations.todoist.labels.join(', '));
      setTodoistNotifyTime(s.integrations.todoist.notifyTime);
      setLfHost(s.integrations.langfuse.host);
      setGenEnabled(s.generation.enabled);
      setGenTime(s.generation.time);
      setGenCount(s.generation.count);
      setLanguageWeights(s.generation.languageWeights);
      setDifficultyWeights(s.generation.difficultyWeights);
    });
  }, []);

  async function handleSave() {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const updated = await api.updateSettings({
        generation: {
          enabled: genEnabled,
          time: genTime,
          count: genCount,
          languageWeights: languageWeights as never,
          difficultyWeights: difficultyWeights as never,
        },
        integrations: {
          todoist: {
            enabled: todoistEnabled,
            // 空欄 = 変更しない(undefined を送る)
            ...(todoistToken !== '' ? { apiToken: todoistToken } : {}),
            projectId: todoistProject.trim() === '' ? null : todoistProject.trim(),
            labels: todoistLabels
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            notifyTime: todoistNotifyTime,
          },
          langfuse: {
            enabled: langfuseEnabled,
            ...(lfPublicKey !== '' ? { publicKey: lfPublicKey } : {}),
            ...(lfSecretKey !== '' ? { secretKey: lfSecretKey } : {}),
            ...(lfHost.trim() !== '' ? { host: lfHost.trim() } : {}),
          },
        },
      });
      setSettings(updated);
      setTodoistToken('');
      setLfPublicKey('');
      setLfSecretKey('');
      setMessage('設定を保存しました');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存に失敗しました');
    } finally {
      setSaving(false);
    }
  }

  if (!settings) return <p className="text-slate-500">読み込み中...</p>;

  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-xl font-bold">設定</h1>

      {settings.warnings.length > 0 && (
        <div data-testid="settings-warnings" className="space-y-1">
          {settings.warnings.map((w, i) => (
            <p
              key={i}
              className="bg-yellow-50 border border-yellow-300 text-yellow-800 rounded px-3 py-2 text-sm"
            >
              ⚠️ {w}
            </p>
          ))}
        </div>
      )}
      {message && (
        <p data-testid="settings-saved" className="bg-primary-50 text-primary-800 border border-primary-100 rounded px-3 py-2 text-sm">
          {message}
        </p>
      )}
      {error && <p className="bg-red-50 text-red-700 rounded px-3 py-2 text-sm">{error}</p>}

      <section className="bg-white rounded-lg border border-slate-200 p-4 space-y-4">
        <Toggle
          label="問題の自動生成(毎日決まった時刻に生成)"
          testId="generation-enabled"
          checked={genEnabled}
          onChange={setGenEnabled}
        />
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col text-sm gap-1">
            実行時刻(JST)
            <input
              data-testid="generation-time"
              type="time"
              className="border border-slate-300 rounded px-2 py-1.5"
              value={genTime}
              onChange={(e) => setGenTime(e.target.value)}
            />
          </label>
          <label className="flex flex-col text-sm gap-1">
            1回の生成数
            <input
              data-testid="generation-count"
              type="number"
              min={1}
              max={10}
              className="border border-slate-300 rounded px-2 py-1.5"
              value={genCount}
              onChange={(e) => setGenCount(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
            />
          </label>
        </div>
        <details>
          <summary className="text-sm text-slate-600 cursor-pointer">
            言語・難易度の重み(0 = 出題しない)
          </summary>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {LANGUAGES.map((lang) => (
              <label key={lang} className="flex flex-col text-xs gap-1">
                {lang}
                <input
                  data-testid={`weight-language-${lang}`}
                  type="number"
                  min={0}
                  max={100}
                  className="border border-slate-300 rounded px-2 py-1"
                  value={languageWeights[lang] ?? 1}
                  onChange={(e) =>
                    setLanguageWeights((w) => ({ ...w, [lang]: Math.max(0, Number(e.target.value) || 0) }))
                  }
                />
              </label>
            ))}
            {DIFFICULTIES.map((d) => (
              <label key={d} className="flex flex-col text-xs gap-1">
                {d}
                <input
                  data-testid={`weight-difficulty-${d}`}
                  type="number"
                  min={0}
                  max={100}
                  className="border border-slate-300 rounded px-2 py-1"
                  value={difficultyWeights[d] ?? 1}
                  onChange={(e) =>
                    setDifficultyWeights((w) => ({ ...w, [d]: Math.max(0, Number(e.target.value) || 0) }))
                  }
                />
              </label>
            ))}
          </div>
        </details>
        <div className="flex items-center gap-3">
          <button
            type="button"
            data-testid="generate-now"
            onClick={() => {
              setGenerating(true);
              setGenResult(null);
              void api
                .runGenerationNow()
                .then(setGenResult)
                .catch((err) => setError(err instanceof Error ? err.message : '生成に失敗しました'))
                .finally(() => setGenerating(false));
            }}
            disabled={generating}
            className="border border-slate-400 px-3 py-1.5 rounded text-sm font-medium disabled:opacity-50"
          >
            {generating ? '生成中...' : '今すぐ生成'}
          </button>
          {genResult && (
            <span data-testid="generate-now-result" className="text-sm text-slate-600">
              成功 {genResult.succeeded} / {genResult.requested} 件
              {genResult.items[0]?.title ? `(${genResult.items[0].title})` : ''}
            </span>
          )}
        </div>
      </section>

      <section className="bg-white rounded-lg border border-slate-200 p-4 space-y-4">
        <Toggle
          label="Todoist 連携(復習日の問題をタスクとして通知)"
          testId="todoist-enabled"
          checked={todoistEnabled}
          onChange={setTodoistEnabled}
        />
        <SecretInput
          label="API トークン"
          testId="todoist-token"
          maskedValue={settings.integrations.todoist.apiToken.masked}
          isSet={settings.integrations.todoist.apiToken.set}
          value={todoistToken}
          onChange={setTodoistToken}
        />
        <label className="flex flex-col text-sm gap-1">
          プロジェクト ID(任意。未指定で Inbox)
          <input
            data-testid="todoist-project"
            className="border border-slate-300 rounded px-2 py-1.5"
            value={todoistProject}
            onChange={(e) => setTodoistProject(e.target.value)}
          />
        </label>
        <label className="flex flex-col text-sm gap-1">
          ラベル(カンマ区切り、任意)
          <input
            data-testid="todoist-labels"
            className="border border-slate-300 rounded px-2 py-1.5"
            value={todoistLabels}
            onChange={(e) => setTodoistLabels(e.target.value)}
          />
        </label>
        <label className="flex flex-col text-sm gap-1">
          通知時刻(JST。1日1回、当日の復習をまとめて通知)
          <input
            data-testid="todoist-notify-time"
            type="time"
            className="border border-slate-300 rounded px-2 py-1.5"
            value={todoistNotifyTime}
            onChange={(e) => setTodoistNotifyTime(e.target.value)}
          />
        </label>
      </section>

      <section className="bg-white rounded-lg border border-slate-200 p-4 space-y-4">
        <Toggle
          label="Langfuse 連携(LLM 呼び出しのトレース記録)"
          testId="langfuse-enabled"
          checked={langfuseEnabled}
          onChange={setLangfuseEnabled}
        />
        <SecretInput
          label="Public Key"
          testId="langfuse-public-key"
          maskedValue={settings.integrations.langfuse.publicKey.masked}
          isSet={settings.integrations.langfuse.publicKey.set}
          value={lfPublicKey}
          onChange={setLfPublicKey}
        />
        <SecretInput
          label="Secret Key"
          testId="langfuse-secret-key"
          maskedValue={settings.integrations.langfuse.secretKey.masked}
          isSet={settings.integrations.langfuse.secretKey.set}
          value={lfSecretKey}
          onChange={setLfSecretKey}
        />
        <label className="flex flex-col text-sm gap-1">
          ホスト
          <input
            data-testid="langfuse-host"
            className="border border-slate-300 rounded px-2 py-1.5"
            value={lfHost}
            onChange={(e) => setLfHost(e.target.value)}
          />
        </label>
      </section>

      <button
        type="button"
        data-testid="settings-save"
        onClick={() => void handleSave()}
        disabled={saving}
        className="bg-primary hover:bg-primary-hover text-white px-4 py-2 rounded font-medium disabled:opacity-50 transition-colors"
      >
        {saving ? '保存中...' : '保存する'}
      </button>
    </div>
  );
}
