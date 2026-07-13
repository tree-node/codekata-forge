// 機能8: 統一採点結果(GradeResult)の表示コンポーネント。
// どの Grader(test-exec / result-set / llm-rubric)の結果も
// verdict / score / details / feedback の統一形式でこの1コンポーネントが描画する。
import { useState } from 'react';
import type { GradeDetail, SubmissionResult } from '../lib/api';

interface ResultSetData {
  columns: string[];
  rows: unknown[][];
}

/** 機能13: expected/actual が結果セット JSON ならパースする(SQL 問題の結果テーブル描画用) */
function tryParseResultSet(raw: string | undefined): ResultSetData | null {
  if (!raw || !raw.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ResultSetData>;
    if (Array.isArray(parsed.columns) && Array.isArray(parsed.rows)) {
      return { columns: parsed.columns.map(String), rows: parsed.rows as unknown[][] };
    }
  } catch {
    // JSON でなければ通常のテキストとして表示する
  }
  return null;
}

function formatCell(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  return String(v);
}

/** SQL の結果セットをテーブル形式で描画する(基準13-3) */
function ResultSetTable({ data, testId }: { data: ResultSetData; testId: string }) {
  return (
    <div className="overflow-x-auto">
      <table data-testid={testId} className="text-xs border-collapse">
        <thead>
          <tr>
            {data.columns.map((col) => (
              <th
                key={col}
                className="border border-slate-300 bg-slate-100 px-2 py-1 text-left font-semibold"
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.length === 0 ? (
            <tr>
              <td
                colSpan={Math.max(1, data.columns.length)}
                className="border border-slate-300 px-2 py-1 text-slate-400"
              >
                (0行)
              </td>
            </tr>
          ) : (
            data.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j} className="border border-slate-300 px-2 py-1 font-mono">
                    {formatCell(cell)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function DetailRow({ detail }: { detail: GradeDetail }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <li
      data-testid={`test-case-${detail.index}`}
      data-passed={detail.passed}
      className={`rounded border ${
        detail.passed ? 'border-green-300 bg-green-50' : 'border-red-300 bg-red-50'
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left"
      >
        <span
          aria-hidden
          className={`inline-block w-2.5 h-2.5 rounded-full ${
            detail.passed ? 'bg-green-500' : 'bg-red-500'
          }`}
        />
        <span className="text-sm font-medium">
          {detail.maxScore !== undefined
            ? // 機能14: llm-rubric は「観点名」で表示する
              detail.description
            : `テストケース ${detail.index + 1}: ${detail.passed ? '通過' : '失敗'}`}
        </span>
        {detail.maxScore !== undefined && (
          <span
            data-testid={`criterion-score-${detail.index}`}
            className="ml-auto text-xs font-semibold text-slate-600 tabular-nums"
          >
            {detail.score ?? 0} / {detail.maxScore} 点
          </span>
        )}
        {detail.timeMs !== undefined && detail.maxScore === undefined && (
          <span className="ml-auto text-xs text-slate-500">{detail.timeMs}ms</span>
        )}
      </button>
      {expanded && (
        <div data-testid={`test-case-detail-${detail.index}`} className="px-3 pb-3 text-sm space-y-2">
          <p className="text-slate-600">{detail.description}</p>
          {detail.input !== undefined && tryParseResultSet(detail.expected) === null && (
            <div>
              <p className="font-semibold text-xs text-slate-500">入力</p>
              <pre className="bg-white border border-slate-200 rounded p-2 text-xs overflow-x-auto">{detail.input}</pre>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {detail.expected !== undefined && (
              <div>
                <p className="font-semibold text-xs text-slate-500">
                  {detail.maxScore !== undefined ? '採点基準' : '期待値 (expected)'}
                </p>
                {(() => {
                  const rs = tryParseResultSet(detail.expected);
                  return rs ? (
                    <ResultSetTable data={rs} testId={`expected-table-${detail.index}`} />
                  ) : (
                    <pre className="bg-white border border-slate-200 rounded p-2 text-xs overflow-x-auto">{detail.expected}</pre>
                  );
                })()}
              </div>
            )}
            {detail.actual !== undefined && (
              <div>
                <p className="font-semibold text-xs text-slate-500">
                  {detail.maxScore !== undefined ? '採点根拠 (LLM)' : '実際の出力 (actual)'}
                </p>
                {(() => {
                  const rs = tryParseResultSet(detail.actual);
                  return rs ? (
                    <ResultSetTable data={rs} testId={`result-table-${detail.index}`} />
                  ) : (
                    <pre className="bg-white border border-slate-200 rounded p-2 text-xs overflow-x-auto">{detail.actual}</pre>
                  );
                })()}
              </div>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export default function ResultPanel({ result }: { result: SubmissionResult }) {
  // 後方互換: 古いレスポンス形式(status/testResults)も受け付ける
  const verdict = result.verdict ?? result.status;
  const details = result.details ?? result.testResults ?? [];

  return (
    <div data-testid="result-panel" className="space-y-3">
      {verdict === 'accepted' && (
        <div
          data-testid="accepted-banner"
          className="rounded-lg bg-green-600 text-white px-4 py-3 font-bold text-lg flex items-center gap-2"
        >
          🎉 Accepted!
          <span className="text-sm font-normal">全テストケースを通過しました</span>
        </div>
      )}
      {verdict === 'wrong_answer' && (
        <div className="rounded-lg bg-red-100 text-red-800 px-4 py-3 font-semibold">
          不正解のテストケースがあります
        </div>
      )}
      {verdict === 'partial' && (
        <div
          data-testid="partial-banner"
          className="rounded-lg bg-yellow-100 text-yellow-800 px-4 py-3 font-semibold"
        >
          部分的に正解です(スコア {Math.round(result.score * 100)}%)
        </div>
      )}
      {verdict === 'timeout' && (
        <div data-testid="timeout-banner" className="rounded-lg bg-orange-100 text-orange-800 px-4 py-3 font-semibold">
          実行時間制限を超えました
        </div>
      )}
      {verdict === 'compile_error' && (
        <div data-testid="compile-error" className="rounded-lg bg-red-100 text-red-800 px-4 py-3">
          <p className="font-semibold mb-1">コンパイルエラー</p>
          <pre className="text-xs whitespace-pre-wrap overflow-x-auto">
            {result.compileError ?? result.feedback}
          </pre>
        </div>
      )}
      {verdict === 'forbidden' && (
        <div data-testid="forbidden-banner" className="rounded-lg bg-red-100 text-red-800 px-4 py-3 font-semibold">
          {result.error ?? result.feedback ?? '許可されていない操作が含まれています'}
        </div>
      )}
      {result.feedback &&
        verdict !== 'compile_error' &&
        verdict !== 'forbidden' && (
          <p data-testid="grade-feedback" className="text-sm text-slate-600">
            {result.feedback}
          </p>
        )}
      {details.length > 0 && (
        <ul className="space-y-2">
          {details.map((d) => (
            <DetailRow key={d.index} detail={d} />
          ))}
        </ul>
      )}
    </div>
  );
}
