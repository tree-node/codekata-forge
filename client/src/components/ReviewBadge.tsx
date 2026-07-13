// 機能11: ヘッダーの「今日の復習 N 件」バッジ。クリックで復習キューへ遷移する。
// ページ遷移のたびに件数を取り直す(復習消化後に件数が減るのを反映するため)。
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../lib/api';

export default function ReviewBadge() {
  const [count, setCount] = useState(0);
  const location = useLocation();

  useEffect(() => {
    let cancelled = false;
    api
      .todayReviews()
      .then((reviews) => {
        if (!cancelled) setCount(reviews.length);
      })
      .catch(() => {
        // バッジは補助情報。取得失敗でヘッダーを壊さない
      });
    return () => {
      cancelled = true;
    };
  }, [location.pathname]);

  if (count === 0) return null;

  return (
    <Link
      to="/reviews"
      data-testid="review-badge"
      className="flex items-center gap-1.5 bg-accent hover:bg-accent-hover text-white text-sm font-semibold px-3 py-1.5 rounded-full transition-colors"
    >
      🔔 今日の復習 {count} 件
    </Link>
  );
}
