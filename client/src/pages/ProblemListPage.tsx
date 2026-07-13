import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { Difficulty, Framework, Language, ProblemListItem, ProblemStatus, ProblemType } from '../lib/api';
import { api, ApiRequestError, DIFFICULTIES, FRAMEWORK_LABELS, LANGUAGES, PROBLEM_TYPE_LABELS } from '../lib/api';

// デザイントークン: 難易度バッジ(easy=#22C55E, medium=#EAB308, hard=#EF4444)
const DIFFICULTY_BADGE: Record<Difficulty, string> = {
  easy: 'bg-difficulty-easy text-white',
  medium: 'bg-difficulty-medium text-white',
  hard: 'bg-difficulty-hard text-white',
};

const GRADER_TYPE_LABELS: Record<string, string> = {
  'test-exec': 'コーディング',
  'result-set': 'SQL',
  'llm-rubric': 'レビュー/設計',
};

// 解答状況アイコン(機能15): 未着手 / 正解 / 要復習
const STATUS_META: Record<ProblemStatus, { icon: string; label: string; className: string }> = {
  untouched: { icon: '○', label: '未着手', className: 'text-slate-400' },
  solved: { icon: '✔', label: '正解', className: 'text-difficulty-easy' },
  review: { icon: '↻', label: '要復習', className: 'text-accent' },
};

function StatusIcon({ status, problemId }: { status: ProblemStatus; problemId: number }) {
  const meta = STATUS_META[status];
  return (
    <span
      data-testid={`status-${problemId}`}
      data-status={status}
      title={meta.label}
      className={`inline-flex items-center gap-1 text-xs font-semibold ${meta.className}`}
    >
      <span aria-hidden className="text-sm leading-none">
        {meta.icon}
      </span>
      {meta.label}
    </span>
  );
}

function FilterSelect({
  testId,
  label,
  value,
  onChange,
  options,
}: {
  testId: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="flex flex-col text-xs text-slate-500 gap-1">
      {label}
      <select
        data-testid={testId}
        className="border border-slate-300 rounded px-2 py-1.5 text-sm text-slate-900 bg-white focus:outline-none focus:ring-2 focus:ring-primary/40"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const CODE_LANGUAGES: Language[] = ['kotlin', 'typescript'];

function isLanguage(v: string | null): v is Language {
  return v !== null && (LANGUAGES as string[]).includes(v);
}
function isProblemType(v: string | null): v is ProblemType {
  return v !== null && v in PROBLEM_TYPE_LABELS;
}

export default function ProblemListPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [problems, setProblems] = useState<ProblemListItem[]>([]);
  const [filterDifficulty, setFilterDifficulty] = useState('');
  const [filterLanguage, setFilterLanguage] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterFramework, setFilterFramework] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  // ドリルダウン導線(?type= ?language=)から生成フォームをプリセットする
  const [genDifficulty, setGenDifficulty] = useState<Difficulty>('easy');
  const [genLanguage, setGenLanguage] = useState<Language>(
    isLanguage(searchParams.get('language')) ? (searchParams.get('language') as Language) : 'kotlin',
  );
  const [genProblemType, setGenProblemType] = useState<ProblemType>(
    isProblemType(searchParams.get('type')) ? (searchParams.get('type') as ProblemType) : 'coding',
  );
  const presetFramework = searchParams.get('framework');
  const [genFramework, setGenFramework] = useState<Framework>(
    presetFramework === 'vue' || presetFramework === 'react' ? presetFramework : 'none',
  );

  // 問題タイプと言語の整合: レビュー/設計は「対象コードの言語」なので SQL は選べない
  const languageOptions = genProblemType === 'coding' ? LANGUAGES : CODE_LANGUAGES;
  // フレームワーク(Vue/React)は TypeScript のコーディング問題のみ
  const frameworkSelectable = genProblemType === 'coding' && genLanguage === 'typescript';
  function changeProblemType(t: ProblemType) {
    setGenProblemType(t);
    if (t !== 'coding' && genLanguage === 'sql') setGenLanguage('kotlin');
    if (t !== 'coding') setGenFramework('none');
  }
  function changeLanguage(l: Language) {
    setGenLanguage(l);
    if (l !== 'typescript') setGenFramework('none');
  }
  const [generating, setGenerating] = useState(false);
  // 生成進捗: LLM 応答の受信文字数(ストリーミング)。null = 未開始
  const [genProgress, setGenProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.listProblems({
        difficulty: filterDifficulty || undefined,
        language: filterLanguage || undefined,
        graderType: filterType || undefined,
        framework: filterFramework || undefined,
        status: filterStatus || undefined,
        limit: 50,
      });
      setProblems(result.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : '読み込みに失敗しました');
    } finally {
      setLoading(false);
    }
  }, [filterDifficulty, filterLanguage, filterType, filterFramework, filterStatus]);

  useEffect(() => {
    void load();
  }, [load]);

  const sorted = useMemo(
    () => (sortOrder === 'newest' ? problems : [...problems].reverse()),
    [problems, sortOrder],
  );

  async function handleGenerate() {
    setGenerating(true);
    setError(null);
    setGenProgress(0);
    try {
      const generated = await api.generateProblemStream(
        genDifficulty,
        genLanguage,
        genProblemType,
        genFramework,
        setGenProgress,
      );
      const saved = await api.createProblem(generated);
      navigate(`/problems/${saved.id}`);
    } catch (err) {
      if (err instanceof ApiRequestError && err.retryable) {
        setError(`${err.message}(しばらく待ってから再試行してください)`);
      } else {
        setError(err instanceof Error ? err.message : '生成に失敗しました');
      }
    } finally {
      setGenerating(false);
      setGenProgress(null);
    }
  }

  async function handleDelete(id: number) {
    if (!window.confirm('この問題を削除しますか?')) return;
    await api.deleteProblem(id);
    await load();
  }

  return (
    <div className="space-y-6">
      <section className="bg-gradient-to-r from-primary-50 to-white rounded border border-primary/30 p-5">
        <h2 className="text-lg font-bold mb-1">⚒️ 新しい問題を鍛える</h2>
        <p className="text-sm text-slate-500 mb-3">
          タイプと条件を選んで生成すると、そのまま解答画面へ進みます。
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col text-sm">
            問題タイプ
            <select
              data-testid="gen-problem-type"
              className="mt-1 border border-slate-300 rounded px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary/40"
              value={genProblemType}
              onChange={(e) => changeProblemType(e.target.value as ProblemType)}
            >
              {(Object.keys(PROBLEM_TYPE_LABELS) as ProblemType[]).map((t) => (
                <option key={t} value={t}>
                  {PROBLEM_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col text-sm">
            言語
            <select
              data-testid="gen-language"
              className="mt-1 border border-slate-300 rounded px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary/40"
              value={genLanguage}
              onChange={(e) => changeLanguage(e.target.value as Language)}
            >
              {languageOptions.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          {frameworkSelectable && (
            <label className="flex flex-col text-sm">
              ライブラリ
              <select
                data-testid="gen-framework"
                className="mt-1 border border-slate-300 rounded px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary/40"
                value={genFramework}
                onChange={(e) => setGenFramework(e.target.value as Framework)}
              >
                {(Object.keys(FRAMEWORK_LABELS) as Framework[]).map((f) => (
                  <option key={f} value={f}>
                    {FRAMEWORK_LABELS[f]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex flex-col text-sm">
            難易度
            <select
              data-testid="gen-difficulty"
              className="mt-1 border border-slate-300 rounded px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary/40"
              value={genDifficulty}
              onChange={(e) => setGenDifficulty(e.target.value as Difficulty)}
            >
              {DIFFICULTIES.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <button
            data-testid="generate-button"
            onClick={() => void handleGenerate()}
            disabled={generating}
            className="bg-primary hover:bg-primary-hover text-white px-4 py-2 rounded font-medium disabled:opacity-50 transition-colors"
          >
            {generating ? '生成中...' : '生成する'}
          </button>
        </div>
        {generating && genProgress !== null && (
          <div data-testid="generate-progress" className="mt-4 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>
                {genProgress === 0
                  ? 'LLM に問題の生成を依頼しています...'
                  : `LLM が問題を生成中... ${genProgress.toLocaleString()} 文字受信`}
              </span>
              <span className="tabular-nums">
                {Math.min(95, Math.round((genProgress / 6000) * 100))}%
              </span>
            </div>
            <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-primary rounded-full transition-all duration-300"
                style={{
                  // 典型的な問題 JSON は 4,000〜8,000 文字。6,000 を仮の満了点として
                  // 95% で頭打ちにし、完了(保存→遷移)で自然に画面が切り替わる
                  width: `${Math.min(95, (genProgress / 6000) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}
        {error && (
          <p data-testid="generate-error" className="mt-3 text-sm text-red-600">
            {error}
          </p>
        )}
      </section>

      <section>
        <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
          <h2 className="text-lg font-bold">問題バンク</h2>
          <div data-testid="problem-filters" className="flex flex-wrap items-end gap-2">
            <FilterSelect
              testId="filter-language"
              label="言語"
              value={filterLanguage}
              onChange={setFilterLanguage}
              options={[
                { value: '', label: '全言語' },
                ...LANGUAGES.map((l) => ({ value: l, label: l })),
              ]}
            />
            <FilterSelect
              testId="filter-difficulty"
              label="難易度"
              value={filterDifficulty}
              onChange={setFilterDifficulty}
              options={[
                { value: '', label: '全難易度' },
                ...DIFFICULTIES.map((d) => ({ value: d, label: d })),
              ]}
            />
            <FilterSelect
              testId="filter-type"
              label="問題タイプ"
              value={filterType}
              onChange={setFilterType}
              options={[
                { value: '', label: '全タイプ' },
                ...Object.entries(GRADER_TYPE_LABELS).map(([value, label]) => ({ value, label })),
              ]}
            />
            <FilterSelect
              testId="filter-framework"
              label="ライブラリ"
              value={filterFramework}
              onChange={setFilterFramework}
              options={[
                { value: '', label: 'すべて' },
                { value: 'vue', label: 'Vue' },
                { value: 'react', label: 'React' },
                { value: 'none', label: 'なし' },
              ]}
            />
            <FilterSelect
              testId="filter-status"
              label="解答状況"
              value={filterStatus}
              onChange={setFilterStatus}
              options={[
                { value: '', label: 'すべて' },
                { value: 'untouched', label: '未着手' },
                { value: 'solved', label: '正解' },
                { value: 'review', label: '要復習' },
              ]}
            />
            <FilterSelect
              testId="sort-order"
              label="ソート"
              value={sortOrder}
              onChange={(v) => setSortOrder(v as 'newest' | 'oldest')}
              options={[
                { value: 'newest', label: '新しい順' },
                { value: 'oldest', label: '古い順' },
              ]}
            />
          </div>
        </div>
        {loading ? (
          <p className="text-slate-500">読み込み中...</p>
        ) : sorted.length === 0 ? (
          <p data-testid="empty-problems" className="text-slate-500">
            条件に合う問題がありません。フィルタを変えるか、上のフォームから生成してください。
          </p>
        ) : (
          <ul data-testid="problem-list" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {sorted.map((p) => (
              <li
                key={p.id}
                data-testid={`problem-card-${p.id}`}
                className="bg-white rounded border border-slate-200 p-4 flex flex-col gap-3 hover:border-primary hover:shadow-sm transition-all"
              >
                <div className="flex items-start justify-between gap-2">
                  <Link
                    to={`/problems/${p.id}`}
                    className="font-semibold text-slate-900 hover:text-primary transition-colors"
                  >
                    {p.title}
                  </Link>
                  <StatusIcon status={p.status} problemId={p.id} />
                </div>
                <div className="flex items-center gap-1.5 text-xs flex-wrap">
                  <span
                    data-testid={`difficulty-badge-${p.id}`}
                    className={`px-2 py-0.5 rounded font-semibold ${DIFFICULTY_BADGE[p.difficulty]}`}
                  >
                    {p.difficulty}
                  </span>
                  <span
                    data-testid={`language-tag-${p.id}`}
                    className="bg-primary-50 text-primary-800 px-2 py-0.5 rounded font-medium"
                  >
                    {p.language}
                  </span>
                  {p.problemType !== 'coding' && (
                    <span
                      data-testid={`type-tag-${p.id}`}
                      className="bg-accent-50 text-accent-hover px-2 py-0.5 rounded font-medium"
                    >
                      {PROBLEM_TYPE_LABELS[p.problemType]}
                    </span>
                  )}
                  {p.framework !== 'none' && (
                    <span
                      data-testid={`framework-tag-${p.id}`}
                      className="bg-primary-100 text-primary-800 px-2 py-0.5 rounded font-medium"
                    >
                      {FRAMEWORK_LABELS[p.framework]}
                    </span>
                  )}
                  {p.theme && (
                    <span
                      data-testid={`theme-tag-${p.id}`}
                      className="bg-slate-100 text-slate-600 px-2 py-0.5 rounded"
                    >
                      {p.theme}
                    </span>
                  )}
                  <button
                    onClick={() => void handleDelete(p.id)}
                    className="ml-auto text-slate-400 hover:text-red-600 transition-colors"
                    aria-label={`${p.title} を削除`}
                  >
                    削除
                  </button>
                </div>
                <div className="text-[11px] text-slate-400">
                  {p.lastSubmittedAt
                    ? `最終提出: ${new Date(p.lastSubmittedAt).toLocaleDateString('ja-JP')}`
                    : 'まだ提出なし'}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
