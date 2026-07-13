// 機能13: result-set Grader(SQL)。
// 提出 SQL を「使い捨て SQLite」(提出ごとに新規作成する in-memory DB)上で実行し、
// 期待結果セットと照合する。
//
// ※ acceptance-criteria-v2.md の基準13-2 は当初 PostgreSQL 前提だったが、
//   2026-07-12 の /goal 指示で「使い捨て SQLite」に最終決定(PROGRESS.md 参照)。
//   隔離設計は同等: 提出ごとの使い捨て DB(=破壊的操作はその提出内で完結)+
//   子プロセス + SIGKILL タイムアウト(=無限実行の保護)+ 危険操作の静的検査。
//
// 問題データの構造(GeneratedProblem を流用):
//   testCases[i].input          = データセット i のセットアップ SQL(CREATE TABLE + INSERT)
//   testCases[i].expectedOutput = 期待結果セットの JSON: {"columns": [...], "rows": [[...], ...]}
//   testCases[i].description    = データセットの説明
// 行順は提出 SQL に ORDER BY が含まれる場合のみ照合する(基準13-2)。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GradeDetail, GradeResult, Problem } from '../types.js';
import type { Grader, GraderSubmission } from './index.js';

// SQLite からファイルシステム等へ抜ける経路を静的に拒否する(第一防衛線)
const FORBIDDEN_SQL_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\battach\b/i, label: 'ATTACH (外部データベースへのアクセス)' },
  { pattern: /\bload_extension\b/i, label: 'load_extension (拡張の読み込み)' },
];

export function findForbiddenSqlOperation(sql: string): string | null {
  for (const { pattern, label } of FORBIDDEN_SQL_PATTERNS) {
    if (pattern.test(sql)) return label;
  }
  return null;
}

export interface ResultSet {
  columns: string[];
  rows: unknown[][];
}

/** 期待結果セット JSON をパースする。問題データ不備は明示的なエラーにする */
export function parseExpectedResultSet(raw: string): ResultSet {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('期待結果セットが JSON として解析できません(問題データの不備)');
  }
  const rs = parsed as Partial<ResultSet>;
  if (!Array.isArray(rs.columns) || !Array.isArray(rs.rows)) {
    throw new Error('期待結果セットは {"columns": [...], "rows": [[...]]} 形式が必要です');
  }
  return { columns: rs.columns.map(String), rows: rs.rows as unknown[][] };
}

/** 値を照合用に正規化する(1 と 1.0、数値文字列の揺れなどを吸収しすぎない最小限) */
function normalizeValue(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === 'bigint') return v.toString();
  return String(v);
}

function rowKey(row: unknown[]): string {
  return JSON.stringify(row.map(normalizeValue));
}

/** 行順を問わない多重集合としての比較(ORDER BY なしの既定) */
export function compareResultSets(
  expected: ResultSet,
  actual: ResultSet,
  options: { orderSensitive: boolean },
): boolean {
  const colsA = expected.columns.map((c) => c.toLowerCase());
  const colsB = actual.columns.map((c) => c.toLowerCase());
  if (JSON.stringify(colsA) !== JSON.stringify(colsB)) return false;
  if (expected.rows.length !== actual.rows.length) return false;
  const a = expected.rows.map(rowKey);
  const b = actual.rows.map(rowKey);
  if (!options.orderSensitive) {
    a.sort();
    b.sort();
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 提出 SQL が ORDER BY を含むか(含む場合のみ行順を照合する) */
export function hasOrderBy(sql: string): boolean {
  // コメントを除去してから判定する
  const stripped = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return /\border\s+by\b/i.test(stripped);
}

// 子プロセスで実行するランナー。使い捨て in-memory SQLite を作り、
// セットアップ SQL → 提出クエリの順に実行して結果を JSON で返す。
// better-sqlite3 は cwd(server ルート)の node_modules から解決される。
const RUNNER_SCRIPT = `
const Database = require('better-sqlite3');
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  try {
    const { setup, query } = JSON.parse(input);
    const db = new Database(':memory:');
    db.exec(setup);
    const stmt = db.prepare(query);
    if (!stmt.reader) {
      // SELECT 以外(INSERT/DROP 等)。使い捨て DB なので実行自体は許すが、結果セットは空になる
      stmt.run();
      console.log(JSON.stringify({ ok: true, columns: [], rows: [] }));
      return;
    }
    const columns = stmt.columns().map((c) => c.name);
    const rows = stmt.raw().all();
    console.log(JSON.stringify({ ok: true, columns, rows }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
  }
});
`;

interface RunnerResult {
  ok: boolean;
  columns?: string[];
  rows?: unknown[][];
  error?: string;
  timedOut?: boolean;
}

// server ルート(src/graders → ../../、dist/graders → ../../)
const SERVER_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function runSqlInChild(
  setup: string,
  query: string,
  timeoutMs: number,
): Promise<RunnerResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', RUNNER_SCRIPT], {
      cwd: SERVER_ROOT,
      env: { PATH: process.env.PATH ?? '', NODE_OPTIONS: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < 5_000_000) stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < 100_000) stderr += d.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: err.message });
    });
    child.on('close', () => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ ok: false, timedOut: true, error: '実行時間制限を超えました' });
        return;
      }
      try {
        resolve(JSON.parse(stdout) as RunnerResult);
      } catch {
        resolve({ ok: false, error: stderr.trim() || 'SQL ランナーの出力を解析できません' });
      }
    });
    child.stdin.write(JSON.stringify({ setup, query }));
    child.stdin.end();
  });
}

function formatResultSet(rs: ResultSet): string {
  return JSON.stringify(rs);
}

export interface ResultSetGraderOptions {
  runTimeoutMs?: number;
}

export class ResultSetGrader implements Grader {
  readonly type = 'result-set';
  private readonly runTimeoutMs: number;

  constructor(options: ResultSetGraderOptions = {}) {
    // 暴走クエリ(無限再帰CTE等)の打ち切り上限。子プロセス起動+better-sqlite3 の
    // ロードがテスト並列実行などの高負荷時に大きく伸びるため、起動コスト込みで余裕を持たせる
    // (kill 機構自体はテストで短い値を注入して検証している)
    this.runTimeoutMs = options.runTimeoutMs ?? 30_000;
  }

  async grade(problem: Problem, submission: GraderSubmission): Promise<GradeResult> {
    const sql = submission.code;
    const forbidden = findForbiddenSqlOperation(sql);
    if (forbidden) {
      return {
        verdict: 'forbidden',
        score: 0,
        details: [],
        feedback: `許可されていない操作が含まれています: ${forbidden}`,
      };
    }

    const orderSensitive = hasOrderBy(sql);
    const details: GradeDetail[] = [];
    let anyTimeout = false;
    let sqlError: string | null = null;

    for (let i = 0; i < problem.testCases.length; i++) {
      const tc = problem.testCases[i]!;
      const expected = parseExpectedResultSet(tc.expectedOutput);
      const started = Date.now();
      const run = await runSqlInChild(tc.input, sql, this.runTimeoutMs);
      const timeMs = Date.now() - started;

      if (run.timedOut) {
        anyTimeout = true;
        details.push({
          index: i,
          description: tc.description,
          passed: false,
          expected: formatResultSet(expected),
          actual: '(タイムアウト)',
          timeMs,
          timedOut: true,
        });
        continue;
      }
      if (!run.ok) {
        // SQL の構文・実行エラー。コンパイルエラー相当として全体を打ち切る
        sqlError = run.error ?? 'SQL の実行に失敗しました';
        break;
      }
      const actual: ResultSet = { columns: run.columns ?? [], rows: run.rows ?? [] };
      const passed = compareResultSets(expected, actual, { orderSensitive });
      details.push({
        index: i,
        description: tc.description,
        passed,
        expected: formatResultSet(expected),
        actual: formatResultSet(actual),
        timeMs,
        timedOut: false,
      });
    }

    if (sqlError) {
      return {
        verdict: 'compile_error',
        score: 0,
        details: [],
        feedback: `SQL エラー: ${sqlError}`,
      };
    }

    const total = details.length;
    const passed = details.filter((d) => d.passed).length;
    const verdict = anyTimeout ? 'timeout' : passed === total ? 'accepted' : 'wrong_answer';
    const feedback =
      verdict === 'accepted'
        ? `全 ${total} 件のデータセットで期待結果セットと一致しました。`
        : verdict === 'timeout'
          ? '実行時間制限を超えました。'
          : `${total} 件中 ${total - passed} 件のデータセットで結果が一致しませんでした。` +
            (orderSensitive ? '' : '(ORDER BY 指定がないため行順は不問で照合しています)');
    return { verdict, score: total > 0 ? passed / total : 0, details, feedback };
  }
}
