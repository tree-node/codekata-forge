import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { DueReview } from '../lib/api';
import { api } from '../lib/api';

const QUALITY_LABELS: Record<number, string> = {
  1: '全く覚えていない',
  2: '思い出せなかった',
  3: 'なんとか思い出した',
  4: '少し迷った',
  5: '完璧',
};

const DIFFICULTY_BADGE: Record<string, string> = {
  easy: 'bg-difficulty-easy text-white',
  medium: 'bg-difficulty-medium text-white',
  hard: 'bg-difficulty-hard text-white',
};

export default function ReviewsPage() {
  const [reviews, setReviews] = useState<DueReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  // 今日の当初件数(進捗表示用)。初回ロード時に確定する
  const [initialCount, setInitialCount] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const due = await api.todayReviews();
      setReviews(due);
      setInitialCount((prev) => (prev === null ? due.length : Math.max(prev, due.length)));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function grade(problemId: number, quality: number) {
    const updated = await api.gradeReview(problemId, quality);
    setMessage(
      `評価 ${quality} を記録しました。次回復習日: ${updated.nextReviewDate}(間隔 ${updated.interval} 日)`,
    );
    await load();
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-xl font-bold">復習キュー</h1>
        {initialCount !== null && initialCount > 0 && (
          <div data-testid="review-progress" className="flex items-center gap-2">
            <div className="w-40 h-2 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-primary rounded-full transition-all"
                style={{
                  width: `${Math.round(((initialCount - reviews.length) / initialCount) * 100)}%`,
                }}
              />
            </div>
            <span className="text-xs text-slate-500 tabular-nums">
              {initialCount - reviews.length} / {initialCount} 完了
            </span>
          </div>
        )}
      </div>
      {message && (
        <p
          data-testid="grade-message"
          className="bg-primary-50 text-primary-800 border border-primary-100 rounded px-3 py-2 text-sm"
        >
          {message}
        </p>
      )}
      {loading ? (
        <p className="text-slate-500">読み込み中...</p>
      ) : reviews.length === 0 ? (
        <div data-testid="empty-reviews" className="bg-white rounded border border-slate-200 p-8 text-center">
          <p className="text-3xl mb-2">🎉</p>
          <p className="font-semibold text-slate-900">
            {initialCount && initialCount > 0
              ? `今日の復習 ${initialCount} 件をすべて消化しました!`
              : '今日の復習はありません'}
          </p>
          <p className="text-sm text-slate-500 mt-1">
            <Link to="/" className="text-primary hover:underline">
              新しい問題を鍛えに行く →
            </Link>
          </p>
        </div>
      ) : (
        <ul data-testid="review-list" className="space-y-3">
          {reviews.map((r) => (
            <li
              key={r.problemId}
              data-testid={`review-item-${r.problemId}`}
              className={`bg-white rounded border p-4 space-y-3 ${
                r.isOverdue ? 'border-difficulty-hard/60' : 'border-slate-200'
              }`}
            >
              <div className="flex items-center gap-2 flex-wrap">
                <Link
                  to={`/problems/${r.problemId}`}
                  className="font-semibold text-slate-900 hover:text-primary transition-colors"
                >
                  {r.problem.title}
                </Link>
                <span
                  className={`px-2 py-0.5 rounded text-xs font-semibold ${DIFFICULTY_BADGE[r.problem.difficulty]}`}
                >
                  {r.problem.difficulty}
                </span>
                {r.isOverdue && (
                  <span
                    data-testid={`overdue-badge-${r.problemId}`}
                    className="bg-difficulty-hard text-white text-xs font-semibold px-2 py-0.5 rounded"
                  >
                    期限超過
                  </span>
                )}
                <span className="text-xs text-slate-500">
                  復習予定日: {r.nextReviewDate} / 間隔: {r.interval}日 / EF:{' '}
                  {r.easinessFactor.toFixed(2)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Link
                  to={`/problems/${r.problemId}?mode=review&from=reviews`}
                  data-testid={`retry-${r.problemId}`}
                  className="bg-primary hover:bg-primary-hover text-white font-medium px-4 py-1.5 rounded transition-colors"
                >
                  解き直す →
                </Link>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-slate-400">見ただけで評価:</span>
                  {[1, 2, 3, 4, 5].map((q) => (
                    <button
                      key={q}
                      type="button"
                      data-testid={`grade-${r.problemId}-${q}`}
                      title={QUALITY_LABELS[q]}
                      onClick={() => void grade(r.problemId, q)}
                      className={`w-7 h-7 rounded text-sm border transition-colors ${
                        q <= 2
                          ? 'border-slate-300 text-difficulty-hard hover:bg-red-50'
                          : 'border-slate-300 text-primary-800 hover:bg-primary-50'
                      }`}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
