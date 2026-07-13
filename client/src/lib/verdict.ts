// 判定チップの共通定義(ライト画面用)。デザイントークンの難易度色を流用する。
import type { Verdict } from './api';

export const VERDICT_META: Record<Verdict, { label: string; className: string }> = {
  accepted: { label: 'Accepted', className: 'bg-difficulty-easy text-white' },
  wrong_answer: { label: '不正解', className: 'bg-difficulty-hard text-white' },
  compile_error: { label: 'コンパイルエラー', className: 'bg-accent text-white' },
  timeout: { label: 'タイムアウト', className: 'bg-accent text-white' },
  forbidden: { label: '禁止操作', className: 'bg-slate-500 text-white' },
  partial: { label: '部分正解', className: 'bg-difficulty-medium text-white' },
};

/** GET /api/submissions は verdict エイリアスを持たないため status にフォールバックする */
export function effectiveVerdict(s: { verdict?: Verdict; status: Verdict }): Verdict {
  return s.verdict ?? s.status;
}
