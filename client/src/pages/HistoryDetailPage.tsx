// UI刷新: 学習記録(詳細)。1件の提出を起点に、同一問題の提出推移・提出コード・
// 採点結果(ResultPanel を再利用)・復習状態を表示する。
// 一覧からの遷移では location.state で提出を受け取り、直リンク時は GET /api/submissions/:id で引く。
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import Editor from '@monaco-editor/react';
import type { ReviewState, SubmissionListItem } from '../lib/api';
import { api, PROBLEM_TYPE_LABELS } from '../lib/api';
import { effectiveVerdict, VERDICT_META } from '../lib/verdict';
import ResultPanel from '../components/ResultPanel';

const DIFFICULTY_BADGE: Record<string, string> = {
  easy: 'bg-difficulty-easy text-white',
  medium: 'bg-difficulty-medium text-white',
  hard: 'bg-difficulty-hard text-white',
};

export default function HistoryDetailPage() {
  const { submissionId } = useParams<{ submissionId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const passed = (location.state as { submission?: SubmissionListItem } | null)?.submission;
  const [submission, setSubmission] = useState<SubmissionListItem | null>(
    passed && String(passed.id) === submissionId ? passed : null,
  );
  const [timeline, setTimeline] = useState<SubmissionListItem[]>([]);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [notFound, setNotFound] = useState(false);

  // URL の提出 id に同期する。一覧・推移からの遷移は state を使い、直リンク時は API から取得
  useEffect(() => {
    if (passed && String(passed.id) === submissionId) {
      setSubmission(passed);
      return;
    }
    if (submission && String(submission.id) === submissionId) return;
    const id = Number(submissionId);
    if (!Number.isInteger(id)) {
      setNotFound(true);
      return;
    }
    api
      .getSubmission(id)
      .then(setSubmission)
      .catch(() => setNotFound(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submissionId, passed]);

  // 同一問題の提出推移と復習状態(問題が変わったときだけ再取得)
  const problemId = submission?.problemId;
  useEffect(() => {
    if (problemId === undefined) return;
    api
      .listSubmissions(problemId, 50)
      .then(setTimeline)
      .catch(() => setTimeline([]));
    api
      .getReview(problemId)
      .then(setReview)
      .catch(() => setReview(null));
  }, [problemId]);

  if (notFound) {
    return (
      <p className="text-slate-500">
        提出が見つかりませんでした。{' '}
        <Link to="/history" className="text-primary hover:underline">
          学習記録に戻る
        </Link>
      </p>
    );
  }
  if (!submission) {
    return <p className="text-slate-500">読み込み中...</p>;
  }

  const verdict = effectiveVerdict(submission);
  const editorLanguage =
    submission.problemFramework === 'react'
      ? 'typescript'
      : submission.problemFramework === 'vue'
        ? 'html'
        : submission.problemGraderType === 'llm-rubric'
          ? 'markdown'
          : submission.problemLanguage;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <Link to="/history" className="text-sm text-slate-500 hover:text-primary transition-colors">
          ← 学習記録
        </Link>
        <span className="text-slate-300">/</span>
        <h1 className="text-lg font-bold">
          <Link
            to={`/problems/${submission.problemId}`}
            data-testid="record-problem-link"
            className="hover:text-primary transition-colors"
          >
            {submission.problemTitle}
          </Link>
        </h1>
        <span
          className={`px-2 py-0.5 rounded text-xs font-semibold ${DIFFICULTY_BADGE[submission.problemDifficulty]}`}
        >
          {submission.problemDifficulty}
        </span>
        <span className="bg-primary-50 text-primary-800 px-2 py-0.5 rounded text-xs font-medium">
          {submission.problemLanguage}
        </span>
        {submission.problemType !== 'coding' && (
          <span className="bg-accent-50 text-accent-hover px-2 py-0.5 rounded text-xs font-medium">
            {PROBLEM_TYPE_LABELS[submission.problemType]}
          </span>
        )}
        <div className="ml-auto flex items-center gap-3 text-sm">
          <span data-testid="record-review-state" className="text-slate-500">
            {review ? `復習予定: ${review.nextReviewDate}(間隔 ${review.interval}日)` : '復習対象外'}
          </span>
          <Link
            to={`/problems/${submission.problemId}?from=history`}
            data-testid="record-retry"
            className="bg-primary hover:bg-primary-hover text-white font-medium px-4 py-1.5 rounded transition-colors"
          >
            解き直す →
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 desk:grid-cols-[260px_1fr] gap-4 items-start">
        {/* 提出推移(古い提出から学習の変化を追える) */}
        <section className="bg-white rounded border border-slate-200 p-3">
          <h2 className="text-sm font-semibold text-slate-500 mb-2">提出推移</h2>
          <ul data-testid="record-timeline" className="space-y-1.5">
            {timeline.map((s, i) => {
              const meta = VERDICT_META[effectiveVerdict(s)];
              const active = s.id === submission.id;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    data-testid={`record-timeline-${s.id}`}
                    onClick={() =>
                      navigate(`/history/${s.id}`, { state: { submission: s }, replace: true })
                    }
                    className={`w-full flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm border transition-colors ${
                      active
                        ? 'border-primary bg-primary-50'
                        : 'border-transparent hover:bg-slate-50'
                    }`}
                  >
                    <span className="text-xs text-slate-400 tabular-nums">
                      #{timeline.length - i}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-xs font-semibold ${meta.className}`}
                    >
                      {meta.label}
                    </span>
                    <span className="ml-auto text-xs text-slate-500 tabular-nums">
                      {Math.round(s.score * 100)}%
                    </span>
                  </button>
                  <p className="pl-2 text-[11px] text-slate-400">
                    {new Date(s.createdAt).toLocaleString('ja-JP')}
                  </p>
                </li>
              );
            })}
          </ul>
        </section>

        <div className="space-y-4 min-w-0">
          {/* 提出コード */}
          <section className="bg-white rounded border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-3 py-2 border-b border-slate-200 bg-slate-50 text-sm">
              <span className="font-medium">提出コード</span>
              <span className="text-xs text-slate-500">
                {new Date(submission.createdAt).toLocaleString('ja-JP')}
              </span>
            </div>
            <div data-testid="record-code" className="h-[320px]">
              <Editor
                height="100%"
                language={editorLanguage}
                value={submission.code}
                options={{
                  readOnly: true,
                  fontSize: 13,
                  fontFamily: '"JetBrains Mono", ui-monospace, Menlo, monospace',
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                }}
              />
            </div>
          </section>

          {/* 採点結果(統一 GradeResult 表示を再利用) */}
          <section
            data-testid="record-result"
            className="bg-white rounded border border-slate-200 p-4"
          >
            <div className="flex items-center gap-2 mb-3">
              <h2 className="text-sm font-semibold text-slate-500">採点結果</h2>
              <span
                className={`px-2 py-0.5 rounded text-xs font-semibold ${VERDICT_META[verdict].className}`}
              >
                {VERDICT_META[verdict].label}
              </span>
              {submission.selfVerdict && (
                <span className="text-xs text-slate-500">
                  (自己判定: {submission.selfVerdict === 'accepted' ? '正解' : '要復習'})
                </span>
              )}
            </div>
            <ResultPanel result={submission} />
          </section>
        </div>
      </div>
    </div>
  );
}
