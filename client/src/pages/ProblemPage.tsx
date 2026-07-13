import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Editor, { type BeforeMount, type OnMount } from '@monaco-editor/react';
import { registerKotlin } from '../lib/kotlin';
import ReactMarkdown from 'react-markdown';
import type { Problem, SubmissionResult, Verdict } from '../lib/api';
import { FRAMEWORK_LABELS, PROBLEM_TYPE_LABELS } from '../lib/api';
import { api } from '../lib/api';
import ResultPanel from '../components/ResultPanel';

const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 32;
const MIN_PANE_PCT = 20;
const MAX_PANE_PCT = 75;

type LeftTab = 'problem' | 'submissions' | 'explanation';

const VERDICT_CHIP: Record<Verdict, { label: string; className: string }> = {
  accepted: { label: 'Accepted', className: 'bg-difficulty-easy text-white' },
  wrong_answer: { label: '不正解', className: 'bg-difficulty-hard text-white' },
  compile_error: { label: 'コンパイルエラー', className: 'bg-accent text-white' },
  timeout: { label: 'タイムアウト', className: 'bg-accent text-white' },
  forbidden: { label: '禁止操作', className: 'bg-slate-500 text-white' },
  partial: { label: '部分正解', className: 'bg-difficulty-medium text-white' },
};

const DIFFICULTY_BADGE: Record<Problem['difficulty'], string> = {
  easy: 'bg-difficulty-easy text-white',
  medium: 'bg-difficulty-medium text-white',
  hard: 'bg-difficulty-hard text-white',
};

function tabClass(active: boolean): string {
  return `px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
    active
      ? 'border-primary text-white'
      : 'border-transparent text-editor-muted hover:text-editor-text'
  }`;
}

/** 提出履歴タブ(機能15)。タブを開いたときに読み込む。 */
function SubmissionsTab({ problemId }: { problemId: number }) {
  const [items, setItems] = useState<Array<SubmissionResult & { problemTitle: string }> | null>(
    null,
  );

  useEffect(() => {
    api
      .listSubmissions(problemId)
      .then(setItems)
      .catch(() => setItems([]));
  }, [problemId]);

  if (items === null) return <p className="text-editor-muted text-sm">読み込み中...</p>;
  if (items.length === 0) {
    return (
      <p data-testid="empty-submissions" className="text-editor-muted text-sm">
        提出はまだありません。
      </p>
    );
  }
  return (
    <ul data-testid="submissions-list" className="space-y-2">
      {items.map((s) => {
        const chip = VERDICT_CHIP[s.verdict ?? s.status];
        return (
          <li
            key={s.id}
            data-testid={`submission-row-${s.id}`}
            className="bg-editor-raised rounded px-3 py-2 flex items-center gap-3 text-sm"
          >
            <span className={`px-2 py-0.5 rounded text-xs font-semibold ${chip.className}`}>
              {chip.label}
            </span>
            <span className="text-editor-muted text-xs">
              {new Date(s.createdAt).toLocaleString('ja-JP')}
            </span>
            <span className="ml-auto text-editor-muted text-xs tabular-nums">
              スコア {Math.round(s.score * 100)}%
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export default function ProblemPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  // UI刷新: 遷移元に応じた戻り先と復習モード(?mode=review で解答後に SM-2 評価を出す)
  const from = searchParams.get('from');
  const isReviewMode = searchParams.get('mode') === 'review';
  const backTarget =
    from === 'reviews'
      ? { to: '/reviews', label: '← 復習キュー' }
      : from === 'history'
        ? { to: '/history', label: '← 学習記録' }
        : { to: '/', label: '← 問題バンク' };
  const [reviewGraded, setReviewGraded] = useState<string | null>(null);
  const [remainingReviews, setRemainingReviews] = useState<number | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [code, setCode] = useState('');
  const [fontSize, setFontSize] = useState(14);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<SubmissionResult | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [leftTab, setLeftTab] = useState<LeftTab>('problem');
  const [leftPct, setLeftPct] = useState(42);
  const [resultOpen, setResultOpen] = useState(false);
  const [selfVerdict, setSelfVerdict] = useState<'accepted' | 'wrong_answer' | null>(null);
  const [selfMessage, setSelfMessage] = useState<string | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const codeRef = useRef(code);
  codeRef.current = code;

  useEffect(() => {
    if (!id) return;
    api
      .getProblem(Number(id))
      .then((p) => {
        setProblem(p);
        setCode(p.starterCode);
      })
      .catch(() => setNotFound(true));
  }, [id]);

  const changeFontSize = useCallback((delta: number) => {
    setFontSize((size) => Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size + delta)));
  }, []);

  // Ctrl+(+)/Ctrl+(-) でフォントサイズ変更(エディタ外でも効くように window にも登録)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === '+' || e.key === '=' || e.key === ';') {
        e.preventDefault();
        changeFontSize(1);
      } else if (e.key === '-') {
        e.preventDefault();
        changeFontSize(-1);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [changeFontSize]);

  const handleBeforeMount: BeforeMount = (monaco) => {
    registerKotlin(monaco);
    // E2E テストからエディタ内容を操作できるように公開する
    (window as unknown as { monaco: typeof monaco }).monaco = monaco;
  };

  const handleEditorMount: OnMount = (editor, monaco) => {
    // Monaco がキー入力を先に奪うため、エディタ内でも同じショートカットを登録する
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Equal, () => changeFontSize(1));
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Minus, () => changeFontSize(-1));
  };

  /** ペイン境界のドラッグでレイアウト比率を変える(基準15-2) */
  const startPaneDrag = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const onMove = (ev: MouseEvent) => {
      const rect = layoutRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setLeftPct(Math.min(MAX_PANE_PCT, Math.max(MIN_PANE_PCT, pct)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = '';
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  async function handleSubmit() {
    if (!problem || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    setResult(null);
    setSelfVerdict(null);
    setSelfMessage(null);
    setReviewGraded(null);
    setResultOpen(true); // 提出したら結果パネルを開く
    try {
      const res = await api.submit(problem.id, codeRef.current);
      setResult(res);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '提出に失敗しました');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSelfAssess(verdict: 'accepted' | 'wrong_answer') {
    if (!result) return;
    try {
      const updated = await api.selfAssess(result.id, verdict);
      setSelfVerdict(verdict);
      setSelfMessage(
        verdict === 'accepted'
          ? updated.review
            ? '自己判定を記録しました(復習履歴があるため復習予定は維持されます)。'
            : '自己判定を記録しました。この問題は復習キューから外れます。'
          : `自己判定を記録しました。復習キューに追加されました(次回: ${updated.review?.nextReviewDate ?? '-'})。`,
      );
    } catch (err) {
      setSelfMessage(err instanceof Error ? err.message : '自己判定の記録に失敗しました');
    }
  }

  /** 復習モード: 結果を見た上でその場で SM-2 自己評価し、次の復習へ進む */
  async function handleReviewGrade(quality: number) {
    if (!problem) return;
    try {
      const updated = await api.gradeReview(problem.id, quality);
      const remaining = (await api.todayReviews()).filter((r) => r.problemId !== problem.id);
      setRemainingReviews(remaining.length);
      setReviewGraded(
        `評価 ${quality} を記録しました。次回復習日: ${updated.nextReviewDate}(間隔 ${updated.interval} 日)`,
      );
    } catch (err) {
      setReviewGraded(err instanceof Error ? err.message : '評価の記録に失敗しました');
    }
  }

  async function goNextReview() {
    const due = await api.todayReviews();
    const next = due.find((r) => r.problemId !== problem?.id);
    if (next) {
      navigate(`/problems/${next.problemId}?mode=review&from=reviews`);
      setResult(null);
      setResultOpen(false);
      setReviewGraded(null);
    } else {
      navigate('/reviews');
    }
  }

  if (notFound) {
    return <p className="text-editor-muted p-6">問題が見つかりませんでした。</p>;
  }
  if (!problem) {
    return <p className="text-editor-muted p-6">読み込み中...</p>;
  }

  const verdict = result ? (result.verdict ?? result.status) : null;

  return (
    <div className="flex flex-col flex-1 min-h-0 text-editor-text">
      {/* ツールバー: タイトル・バッジ・操作 */}
      <div className="flex items-center gap-2 flex-wrap px-4 py-2 bg-editor-surface border-b border-editor-border">
        <Link
          to={backTarget.to}
          data-testid="back-link"
          className="text-sm text-editor-muted hover:text-editor-text transition-colors shrink-0"
        >
          {backTarget.label}
        </Link>
        <h1 className="text-base font-bold truncate max-w-[40vw]">{problem.title}</h1>
        <span
          className={`px-2 py-0.5 rounded text-xs font-semibold ${DIFFICULTY_BADGE[problem.difficulty]}`}
        >
          {problem.difficulty}
        </span>
        <span className="bg-editor-raised text-editor-muted px-2 py-0.5 rounded text-xs">
          {problem.language}
        </span>
        {problem.problemType !== 'coding' && (
          <span
            data-testid="problem-type-tag"
            className="bg-accent text-white px-2 py-0.5 rounded text-xs font-semibold"
          >
            {PROBLEM_TYPE_LABELS[problem.problemType]}
          </span>
        )}
        {problem.framework !== 'none' && (
          <span
            data-testid="problem-framework-tag"
            className="bg-primary text-white px-2 py-0.5 rounded text-xs font-semibold"
          >
            {FRAMEWORK_LABELS[problem.framework]}
          </span>
        )}
        {problem.theme && (
          <span className="bg-editor-raised text-editor-muted px-2 py-0.5 rounded text-xs">
            {problem.theme}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <div className="flex items-center gap-1 text-xs text-editor-muted">
            <button
              type="button"
              aria-label="フォントサイズを小さく"
              data-testid="font-decrease"
              onClick={() => changeFontSize(-1)}
              className="px-2 py-0.5 border border-editor-border rounded hover:bg-editor-raised"
            >
              A-
            </button>
            <span data-testid="font-size">{fontSize}px</span>
            <button
              type="button"
              aria-label="フォントサイズを大きく"
              data-testid="font-increase"
              onClick={() => changeFontSize(1)}
              className="px-2 py-0.5 border border-editor-border rounded hover:bg-editor-raised"
            >
              A+
            </button>
          </div>
          <button
            type="button"
            data-testid="submit-button"
            onClick={() => void handleSubmit()}
            disabled={submitting}
            className="bg-accent hover:bg-accent-hover text-white font-semibold px-5 py-1.5 rounded disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {submitting ? '判定中...' : '提出する'}
          </button>
        </div>
      </div>

      {/* 3ペイン: 左=問題パネル(タブ) / 右=エディタ。768px 以下は縦積み */}
      <div
        ref={layoutRef}
        data-testid="problem-layout"
        className="flex flex-col desk:flex-row flex-1 min-h-0"
      >
        <section
          data-testid="problem-panel"
          style={{ ['--left-pct' as string]: `${leftPct}%` }}
          className="flex flex-col min-h-0 desk:w-[var(--left-pct)] desk:shrink-0 bg-editor-bg"
        >
          <div role="tablist" className="flex border-b border-editor-border bg-editor-surface">
            <button
              type="button"
              role="tab"
              data-testid="tab-problem"
              aria-selected={leftTab === 'problem'}
              onClick={() => setLeftTab('problem')}
              className={tabClass(leftTab === 'problem')}
            >
              問題
            </button>
            <button
              type="button"
              role="tab"
              data-testid="tab-submissions"
              aria-selected={leftTab === 'submissions'}
              onClick={() => setLeftTab('submissions')}
              className={tabClass(leftTab === 'submissions')}
            >
              提出履歴
            </button>
            <button
              type="button"
              role="tab"
              data-testid="tab-explanation"
              aria-selected={leftTab === 'explanation'}
              onClick={() => setLeftTab('explanation')}
              className={tabClass(leftTab === 'explanation')}
            >
              解説
            </button>
          </div>
          <div className="p-4 desk:flex-1 desk:min-h-0 desk:overflow-y-auto markdown-dark">
            {leftTab === 'problem' && (
              <div className="max-h-[45vh] overflow-y-auto desk:max-h-none desk:overflow-visible space-y-4">
                <div data-testid="problem-description" className="markdown-body">
                  <ReactMarkdown>{problem.description}</ReactMarkdown>
                </div>
                {/* 機能13: SQL 問題はテーブルスキーマ(セットアップ SQL)を表示する */}
                {problem.graderType === 'result-set' && problem.testCases.length > 0 && (
                  <div data-testid="sql-schema">
                    <h3 className="text-sm font-semibold text-editor-muted mb-1">
                      テーブル定義とデータ
                    </h3>
                    <pre className="bg-editor-raised rounded p-3 text-xs font-mono overflow-x-auto whitespace-pre-wrap">
                      {problem.testCases[0]!.input.trim()}
                    </pre>
                  </div>
                )}
              </div>
            )}
            {leftTab === 'submissions' && (
              <div data-testid="submissions-panel">
                <SubmissionsTab problemId={problem.id} />
              </div>
            )}
            {leftTab === 'explanation' && (
              <div data-testid="explanation-panel" className="space-y-4">
                <div className="markdown-body">
                  <ReactMarkdown>
                    {problem.explanation || '解説はまだありません。'}
                  </ReactMarkdown>
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-editor-muted mb-1">模範解答</h3>
                  <pre className="bg-editor-raised rounded p-3 text-sm font-mono overflow-x-auto">
                    {problem.solutionCode}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* ドラッグでペイン幅を調整する境界(デスクトップのみ) */}
        <div
          data-testid="pane-divider"
          role="separator"
          aria-orientation="vertical"
          onMouseDown={startPaneDrag}
          className="hidden desk:block w-1.5 shrink-0 cursor-col-resize bg-editor-border hover:bg-primary transition-colors"
        />

        <section className="flex-1 flex flex-col min-h-0 min-w-0">
          <div
            data-testid="editor-container"
            className="h-[420px] desk:h-auto desk:flex-1 desk:min-h-0"
          >
            <Editor
              height="100%"
              // 機能12/13: 問題の言語に応じて Monaco の言語モードを切り替える。
              // フレームワーク問題はコード解答(react=TSX は typescript、vue SFC は html で近似)。
              // それ以外の llm-rubric(レビュー/設計)はテキスト解答なので markdown(機能14)
              language={
                problem.framework === 'react'
                  ? 'typescript'
                  : problem.framework === 'vue'
                    ? 'html'
                    : problem.graderType === 'llm-rubric'
                      ? 'markdown'
                      : problem.language
              }
              theme="vs-dark"
              value={code}
              onChange={(v) => setCode(v ?? '')}
              beforeMount={handleBeforeMount}
              onMount={handleEditorMount}
              options={{
                fontSize,
                fontFamily: '"JetBrains Mono", ui-monospace, Menlo, monospace',
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                automaticLayout: true,
              }}
            />
          </div>
        </section>
      </div>

      {/* 下部: 結果パネル(開閉可能、提出で自動オープン) */}
      <div className="border-t border-editor-border bg-editor-surface">
        <button
          type="button"
          data-testid="result-toggle"
          aria-expanded={resultOpen}
          onClick={() => setResultOpen((v) => !v)}
          className="w-full flex items-center gap-3 px-4 py-2 text-sm font-medium hover:bg-editor-raised transition-colors"
        >
          <span>実行結果</span>
          {verdict && (
            <span
              className={`px-2 py-0.5 rounded text-xs font-semibold ${VERDICT_CHIP[verdict].className}`}
            >
              {VERDICT_CHIP[verdict].label}
            </span>
          )}
          <span className="ml-auto text-editor-muted text-xs">
            {resultOpen ? '▼ 閉じる' : '▲ 開く'}
          </span>
        </button>
        {resultOpen && (
          <div data-testid="result-drawer" className="max-h-[40vh] overflow-y-auto px-4 pb-4 space-y-3">
            {submitting && (
              <p data-testid="submitting-indicator" className="text-sm text-editor-muted">
                コードをコンパイル・実行しています(数十秒かかることがあります)...
              </p>
            )}
            {submitError && (
              <p data-testid="submit-error" className="text-sm text-red-400">
                {submitError}
              </p>
            )}
            {result ? (
              <div className="space-y-3">
                {problem.graderType === 'llm-rubric' && (
                  <div
                    data-testid="llm-disclaimer"
                    className="bg-accent-50 text-accent-hover border border-accent/40 rounded px-3 py-2 text-sm"
                  >
                    ⚠️ この採点は LLM によるもので、誤りうる参考評価です。最終的な理解度は下の自己判定で記録してください(復習スケジュールには自己判定が優先で反映されます)。
                  </div>
                )}
                <div className="bg-white text-slate-900 rounded p-3">
                  <ResultPanel result={result} />
                </div>
                {problem.graderType === 'llm-rubric' && (
                  <div data-testid="self-assessment" className="flex items-center gap-2 flex-wrap text-sm">
                    <span className="text-editor-muted">自己判定:</span>
                    <button
                      type="button"
                      data-testid="self-accept"
                      onClick={() => void handleSelfAssess('accepted')}
                      className={`px-3 py-1.5 rounded font-medium border transition-colors ${
                        selfVerdict === 'accepted'
                          ? 'bg-primary text-white border-primary'
                          : 'border-primary/50 text-primary-light hover:bg-editor-raised'
                      }`}
                    >
                      ✓ できていた(正解にする)
                    </button>
                    <button
                      type="button"
                      data-testid="self-wrong"
                      onClick={() => void handleSelfAssess('wrong_answer')}
                      className={`px-3 py-1.5 rounded font-medium border transition-colors ${
                        selfVerdict === 'wrong_answer'
                          ? 'bg-accent text-white border-accent'
                          : 'border-accent/50 text-accent hover:bg-editor-raised'
                      }`}
                    >
                      ↻ できていなかった(要復習にする)
                    </button>
                    {selfMessage && (
                      <span data-testid="self-assessment-message" className="text-editor-muted">
                        {selfMessage}
                      </span>
                    )}
                  </div>
                )}
                {/* UI刷新: 復習モード — 結果を見てその場で SM-2 評価し、次の復習へ */}
                {isReviewMode && (
                  <div
                    data-testid="review-grade-panel"
                    className="bg-editor-raised rounded p-3 space-y-2"
                  >
                    <p className="text-sm font-medium">
                      復習の自己評価(思い出せた度合いを記録して次へ):
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {[1, 2, 3, 4, 5].map((q) => (
                        <button
                          key={q}
                          type="button"
                          data-testid={`review-grade-${q}`}
                          onClick={() => void handleReviewGrade(q)}
                          className={`w-9 h-9 rounded font-semibold border transition-colors ${
                            q <= 2
                              ? 'border-difficulty-hard/50 text-difficulty-hard hover:bg-editor-surface'
                              : 'border-primary/50 text-primary-light hover:bg-editor-surface'
                          }`}
                        >
                          {q}
                        </button>
                      ))}
                      {reviewGraded && (
                        <span data-testid="review-grade-message" className="text-sm text-editor-muted">
                          {reviewGraded}
                        </span>
                      )}
                    </div>
                    {reviewGraded && (
                      <button
                        type="button"
                        data-testid="next-review"
                        onClick={() => void goNextReview()}
                        className="bg-primary hover:bg-primary-hover text-white font-medium px-4 py-1.5 rounded transition-colors"
                      >
                        {remainingReviews && remainingReviews > 0
                          ? `次の復習へ(残り ${remainingReviews} 件)`
                          : '復習キューに戻る'}
                      </button>
                    )}
                  </div>
                )}
                {/* UI刷新: 正解後の次アクション — 学習ループを途切れさせない */}
                {verdict === 'accepted' && !isReviewMode && (
                  <div
                    data-testid="next-actions"
                    className="flex flex-wrap items-center gap-2 text-sm"
                  >
                    <span className="text-editor-muted">次のアクション:</span>
                    <Link
                      to={`/?type=${problem.problemType}&language=${problem.language}&framework=${problem.framework}`}
                      data-testid="next-generate"
                      className="bg-accent hover:bg-accent-hover text-white font-medium px-3 py-1.5 rounded transition-colors"
                    >
                      🔨 同じ条件で次の一問を生成
                    </Link>
                    <Link
                      to="/reviews"
                      data-testid="next-reviews"
                      className="border border-primary/50 text-primary-light hover:bg-editor-raised font-medium px-3 py-1.5 rounded transition-colors"
                    >
                      復習キューへ
                    </Link>
                    <Link
                      to={`/history?problemId=${problem.id}`}
                      data-testid="next-history"
                      className="border border-editor-border text-editor-muted hover:bg-editor-raised font-medium px-3 py-1.5 rounded transition-colors"
                    >
                      この問題の記録を見る
                    </Link>
                  </div>
                )}
              </div>
            ) : (
              !submitting &&
              !submitError && (
                <p data-testid="result-empty" className="text-sm text-editor-muted">
                  まだ提出がありません。「提出する」を押すと採点結果がここに表示されます。
                </p>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );
}
