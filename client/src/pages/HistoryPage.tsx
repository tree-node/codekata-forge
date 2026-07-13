// UI刷新: 学習記録(一覧)。提出履歴を日付グルーピングのタイムラインで表示する。
// データは GET /api/submissions(問題メタ付き)のみで賄い、フィルタはクライアント側で行う。
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { SubmissionListItem, Verdict } from '../lib/api';
import { api, LANGUAGES, PROBLEM_TYPE_LABELS } from '../lib/api';
import { effectiveVerdict, VERDICT_META } from '../lib/verdict';

const DIFFICULTY_BADGE: Record<string, string> = {
  easy: 'bg-difficulty-easy text-white',
  medium: 'bg-difficulty-medium text-white',
  hard: 'bg-difficulty-hard text-white',
};

const VERDICT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '', label: 'すべての結果' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'wrong_answer', label: '不正解' },
  { value: 'partial', label: '部分正解' },
  { value: 'compile_error', label: 'コンパイルエラー' },
  { value: 'timeout', label: 'タイムアウト' },
];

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

export default function HistoryPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const problemIdParam = searchParams.get('problemId');
  const [items, setItems] = useState<SubmissionListItem[] | null>(null);
  const [filterVerdict, setFilterVerdict] = useState('');
  const [filterLanguage, setFilterLanguage] = useState(searchParams.get('language') ?? '');
  const [filterType, setFilterType] = useState('');
  // ダッシュボードからのドリルダウン(?language=)と問題単位の絞り込み(?problemId=)は
  // 通常フィルタの初期値として受け取る

  useEffect(() => {
    const problemId = problemIdParam ? Number(problemIdParam) : undefined;
    api
      .listSubmissions(Number.isInteger(problemId) ? problemId : undefined, 500)
      .then(setItems)
      .catch(() => setItems([]));
  }, [problemIdParam]);

  const filtered = useMemo(() => {
    if (!items) return [];
    return items.filter(
      (s) =>
        (!filterVerdict || effectiveVerdict(s) === (filterVerdict as Verdict)) &&
        (!filterLanguage || s.problemLanguage === filterLanguage) &&
        (!filterType || s.problemType === filterType),
    );
  }, [items, filterVerdict, filterLanguage, filterType]);

  // 日付(YYYY-MM-DD)ごとにグルーピング(新しい日付順、API が新しい順で返す)
  const grouped = useMemo(() => {
    const groups: Array<{ date: string; rows: SubmissionListItem[] }> = [];
    for (const s of filtered) {
      const date = s.createdAt.slice(0, 10);
      const last = groups[groups.length - 1];
      if (last && last.date === date) last.rows.push(s);
      else groups.push({ date, rows: [s] });
    }
    return groups;
  }, [filtered]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-bold">学習記録</h1>
          {items && (
            <span className="text-sm text-slate-500">{filtered.length} 件</span>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <FilterSelect
            testId="record-filter-verdict"
            label="結果"
            value={filterVerdict}
            onChange={setFilterVerdict}
            options={VERDICT_OPTIONS}
          />
          <FilterSelect
            testId="record-filter-language"
            label="言語"
            value={filterLanguage}
            onChange={setFilterLanguage}
            options={[
              { value: '', label: '全言語' },
              ...LANGUAGES.map((l) => ({ value: l, label: l })),
            ]}
          />
          <FilterSelect
            testId="record-filter-type"
            label="問題タイプ"
            value={filterType}
            onChange={setFilterType}
            options={[
              { value: '', label: '全タイプ' },
              ...Object.entries(PROBLEM_TYPE_LABELS).map(([value, label]) => ({ value, label })),
            ]}
          />
        </div>
      </div>

      {problemIdParam && (
        <p className="text-sm text-slate-500">
          問題 #{problemIdParam} の記録を表示中。{' '}
          <Link to="/history" className="text-primary hover:underline">
            絞り込みを解除
          </Link>
        </p>
      )}

      {items === null ? (
        <p className="text-slate-500">読み込み中...</p>
      ) : grouped.length === 0 ? (
        <p data-testid="record-empty" className="text-slate-500">
          学習記録はまだありません。問題を解くとここに提出が記録されます。
        </p>
      ) : (
        <div data-testid="record-list" className="space-y-6">
          {grouped.map((group) => (
            <section key={group.date}>
              <h2
                data-testid={`record-date-${group.date}`}
                className="text-sm font-semibold text-slate-500 border-b border-slate-200 pb-1 mb-2"
              >
                {group.date}
                <span className="ml-2 font-normal">({group.rows.length}件)</span>
              </h2>
              <ul className="space-y-2">
                {group.rows.map((s) => {
                  const verdict = effectiveVerdict(s);
                  const meta = VERDICT_META[verdict];
                  return (
                    <li key={s.id}>
                      <button
                        type="button"
                        data-testid={`record-item-${s.id}`}
                        onClick={() => navigate(`/history/${s.id}`, { state: { submission: s } })}
                        className="w-full bg-white rounded border border-slate-200 px-4 py-2.5 flex items-center gap-3 text-left hover:border-primary hover:shadow-sm transition-all"
                      >
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-semibold shrink-0 ${meta.className}`}
                        >
                          {meta.label}
                        </span>
                        <span className="font-medium text-slate-900 truncate">
                          {s.problemTitle}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-xs font-semibold shrink-0 ${DIFFICULTY_BADGE[s.problemDifficulty]}`}
                        >
                          {s.problemDifficulty}
                        </span>
                        <span className="text-xs text-slate-500 shrink-0">
                          {s.problemLanguage}
                          {s.problemFramework !== 'none' &&
                            ` / ${s.problemFramework === 'vue' ? 'Vue' : 'React'}`}
                          {s.problemType !== 'coding' && ` / ${PROBLEM_TYPE_LABELS[s.problemType]}`}
                        </span>
                        <span className="ml-auto text-xs text-slate-500 tabular-nums shrink-0">
                          スコア {Math.round(s.score * 100)}%
                          <span className="ml-3">
                            {new Date(s.createdAt).toLocaleTimeString('ja-JP', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
