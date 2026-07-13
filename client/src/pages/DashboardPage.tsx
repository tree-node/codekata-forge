import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Stats, Verdict } from '../lib/api';
import { api } from '../lib/api';

// dataviz: 単一系列は1色。デザイントークンのプライマリ(#0D9488)を使う。
const BAR_COLOR = '#0D9488';
const GRID_COLOR = '#e2e8f0';
const INK_MUTED = '#64748b';

const STATUS_LABELS: Record<Verdict, { label: string; className: string }> = {
  accepted: { label: 'Accepted', className: 'bg-green-100 text-green-800' },
  wrong_answer: { label: '不正解', className: 'bg-red-100 text-red-800' },
  compile_error: { label: 'コンパイルエラー', className: 'bg-orange-100 text-orange-800' },
  timeout: { label: 'タイムアウト', className: 'bg-orange-100 text-orange-800' },
  forbidden: { label: '禁止操作', className: 'bg-slate-200 text-slate-700' },
  partial: { label: '部分正解', className: 'bg-yellow-100 text-yellow-800' },
};

function StatCard({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div data-testid={testId} className="bg-white rounded-lg border border-slate-200 p-4">
      <p className="text-sm text-slate-500">{label}</p>
      <p className="text-3xl font-bold text-slate-900 mt-1">{value}</p>
    </div>
  );
}

function AccuracyBars({
  title,
  testId,
  rows,
  onRowClick,
}: {
  title: string;
  testId: string;
  rows: Array<{ name: string; total: number; accuracy: number }>;
  /** UI刷新: 行クリックで学習記録へドリルダウン */
  onRowClick?: (name: string) => void;
}) {
  return (
    <div data-testid={testId} className="bg-white rounded-lg border border-slate-200 p-4">
      <h3 className="font-semibold mb-3">
        {title}
        {onRowClick && (
          <span className="ml-2 text-xs font-normal text-slate-400">(クリックで記録へ)</span>
        )}
      </h3>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li
            key={row.name}
            onClick={onRowClick ? () => onRowClick(row.name) : undefined}
            className={`flex items-center gap-3 text-sm rounded px-1 -mx-1 ${
              onRowClick ? 'cursor-pointer hover:bg-primary-50 transition-colors' : ''
            }`}
          >
            <span className="w-24 shrink-0 text-slate-600">{row.name}</span>
            <div className="flex-1 h-4 bg-slate-100 rounded overflow-hidden">
              <div
                className="h-full rounded"
                style={{
                  width: `${Math.round(row.accuracy * 100)}%`,
                  backgroundColor: BAR_COLOR,
                }}
              />
            </div>
            <span className="w-24 text-right text-slate-700 tabular-nums">
              {row.total > 0 ? `${Math.round(row.accuracy * 100)}% (${row.total}件)` : '—'}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 連続学習日数(今日を含む。今日まだ解いていなければ昨日までの継続を数える) */
function computeStreak(daily: Array<{ date: string; count: number }>): number {
  let i = daily.length - 1;
  if (i >= 0 && daily[i]!.count === 0) i -= 1; // 今日ぶんはまだでもストリークは途切れない
  let streak = 0;
  for (; i >= 0 && daily[i]!.count > 0; i--) streak += 1;
  return streak;
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.stats().then(setStats).catch((err) => {
      setError(err instanceof Error ? err.message : '統計の取得に失敗しました');
    });
  }, []);

  if (error) return <p className="text-red-600">{error}</p>;
  if (!stats) return <p className="text-slate-500">読み込み中...</p>;

  const isEmpty = stats.totalSubmissions === 0;
  const dailyData = stats.daily.map((d) => ({ ...d, label: d.date.slice(5) }));

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">ダッシュボード</h1>

      {isEmpty && (
        <p
          data-testid="empty-dashboard"
          className="bg-blue-50 text-blue-800 rounded-lg px-4 py-3 text-sm"
        >
          まだ解答データがありません。問題を解くとここに統計が表示されます。
        </p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          testId="stat-total"
          label="総解答数"
          value={String(stats.totalSubmissions)}
        />
        <StatCard
          testId="stat-streak"
          label="連続学習日数"
          value={`${computeStreak(stats.daily)} 日`}
        />
        <StatCard
          testId="stat-accuracy"
          label="正答率"
          value={isEmpty ? '—' : `${Math.round(stats.accuracy * 100)}%`}
        />
        <StatCard
          testId="stat-reviews"
          label="今日の復習残数"
          value={String(stats.todayReviewCount)}
        />
      </div>

      <div data-testid="daily-chart" className="bg-white rounded-lg border border-slate-200 p-4">
        <h3 className="font-semibold mb-3">直近30日の解答数</h3>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={dailyData} margin={{ top: 4, right: 8, left: -24, bottom: 0 }}>
            <CartesianGrid stroke={GRID_COLOR} vertical={false} />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 10, fill: INK_MUTED }}
              tickLine={false}
              axisLine={{ stroke: GRID_COLOR }}
              interval={4}
            />
            <YAxis
              allowDecimals={false}
              tick={{ fontSize: 10, fill: INK_MUTED }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              cursor={{ fill: 'rgba(13, 148, 136, 0.08)' }}
              formatter={(value) => [`${value} 件`, '解答数']}
              labelFormatter={(label) => `日付: ${label}`}
            />
            <Bar dataKey="count" fill={BAR_COLOR} radius={[3, 3, 0, 0]} maxBarSize={18} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <AccuracyBars
          title="言語別 正答率"
          testId="language-accuracy"
          onRowClick={(name) => navigate(`/history?language=${name}`)}
          rows={stats.byLanguage.map((c) => ({
            name: c.language,
            total: c.total,
            accuracy: c.accuracy,
          }))}
        />
        <AccuracyBars
          title="難易度別 正答率"
          testId="difficulty-accuracy"
          rows={stats.byDifficulty.map((d) => ({
            name: d.difficulty,
            total: d.total,
            accuracy: d.accuracy,
          }))}
        />
      </div>

      <div data-testid="history-section" className="bg-white rounded-lg border border-slate-200 p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold">最近の記録(直近10件)</h3>
          <Link
            to="/history"
            data-testid="history-see-all"
            className="text-sm text-primary hover:underline"
          >
            学習記録をすべて見る →
          </Link>
        </div>
        {stats.history.length === 0 ? (
          <p data-testid="empty-history" className="text-slate-500 text-sm">
            解答履歴はまだありません。
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table data-testid="history-table" className="w-full text-sm">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-4">問題名</th>
                  <th className="py-2 pr-4">日時</th>
                  <th className="py-2">結果</th>
                </tr>
              </thead>
              <tbody>
                {stats.history.slice(0, 10).map((h) => (
                  <tr
                    key={h.id}
                    onClick={() => navigate(`/history/${h.id}`)}
                    className="border-b border-slate-100 cursor-pointer hover:bg-primary-50 transition-colors"
                  >
                    <td className="py-2 pr-4">{h.problemTitle}</td>
                    <td className="py-2 pr-4 text-slate-500">
                      {new Date(h.createdAt).toLocaleString('ja-JP')}
                    </td>
                    <td className="py-2">
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-medium ${STATUS_LABELS[h.status].className}`}
                      >
                        {STATUS_LABELS[h.status].label}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
