// 機能12: TypeScript 実行器。
// KotlinExecutor と同じ CodeExecutor 契約で、tsx(esbuild)により提出コードを
// 子プロセスで実行する。防衛は Kotlin と同等の三層:
//   1. 危険操作の静的検査(第一防衛線)
//   2. 子プロセス隔離 + SIGKILL タイムアウト
//   3. 出力サイズ上限
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CodeExecutor } from './executor.js';
import type { ExecutionResult, TestCase, TestResult } from '../types.js';
import { logger } from '../logger.js';

// Kotlin の FORBIDDEN_PATTERNS と同じカテゴリ(ファイルI/O・ネットワーク・プロセス・exit・動的コード)を
// TypeScript/Node の API に対応させたもの。
const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /['"`](?:node:)?fs(?:\/promises)?['"`]/, label: 'fs (ファイルI/O)' },
  { pattern: /['"`](?:node:)?child_process['"`]/, label: 'child_process (プロセス起動)' },
  { pattern: /['"`](?:node:)?(?:net|http|https|dgram|tls)['"`]/, label: 'net/http (ネットワーク)' },
  { pattern: /\bfetch\s*\(/, label: 'fetch (ネットワーク)' },
  { pattern: /['"`](?:node:)?worker_threads['"`]/, label: 'worker_threads (プロセス起動)' },
  { pattern: /\bprocess\s*\.\s*exit\b/, label: 'process.exit' },
  { pattern: /\bprocess\s*\.\s*env\b/, label: 'process.env (環境変数)' },
  { pattern: /\beval\s*\(/, label: 'eval (動的コード実行)' },
  { pattern: /\bnew\s+Function\s*\(/, label: 'new Function (動的コード実行)' },
];

export function findForbiddenTsOperation(code: string): string | null {
  for (const { pattern, label } of FORBIDDEN_PATTERNS) {
    if (pattern.test(code)) return label;
  }
  return null;
}

const require_ = createRequire(import.meta.url);

/** tsx の CLI エントリを server/node_modules から解決する(virtiofs では .bin シムが無い) */
function resolveTsxCli(): string {
  return require_.resolve('tsx/cli');
}

interface ProcessOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

function runNode(
  args: string[],
  options: { cwd: string; stdin: string; timeoutMs: number },
): Promise<ProcessOutput> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: options.cwd,
      // 提出コードには環境変数を渡さない(静的検査と二重の防衛)
      env: { PATH: process.env.PATH ?? '', NODE_OPTIONS: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
      // tsx は esbuild を孫プロセスとして起動する。タイムアウト時に
      // プロセスグループごと SIGKILL するため、独立グループにする
      detached: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const killTree = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, options.timeoutMs);

    const settle = (result: ProcessOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < 1_000_000) stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < 1_000_000) stderr += d.toString();
    });
    child.on('error', (err) => {
      settle({ stdout, stderr: `${stderr}\n${err.message}`, exitCode: null, timedOut });
    });
    // 'close' でなく 'exit' で解決する: 孫プロセス(esbuild)が stdio を
    // 握ったままだと 'close' が発火しないため。exit 後は残りの木を掃除する
    child.on('exit', (exitCode) => {
      killTree();
      // 直後の stdout flush を拾うため 1 tick 待つ
      setImmediate(() => settle({ stdout, stderr, exitCode, timedOut }));
    });

    child.stdin.on('error', () => {
      // 子が先に死んだ場合の EPIPE を無視する
    });
    child.stdin.write(options.stdin);
    child.stdin.end();
  });
}

/** esbuild の Transform エラー(構文エラー)をコンパイルエラーとして扱う */
function isTransformError(stderr: string): boolean {
  return /Transform failed|TransformError/.test(stderr);
}

/** スタックトレースなどのノイズを落としてエラー本文を残す */
function cleanRuntimeError(raw: string): string {
  return raw
    .split('\n')
    .filter((line) => !/^\s+at /.test(line) && line.trim() !== '' && !line.startsWith('Node.js v'))
    .join('\n');
}

export interface TypeScriptExecutorOptions {
  runTimeoutMs?: number;
}

export class TypeScriptExecutor implements CodeExecutor {
  private readonly runTimeoutMs: number;

  constructor(options: TypeScriptExecutorOptions = {}) {
    // 暴走コードを確実に打ち切るための上限。tsx ランタイムの起動コストが
    // virtiofs + 高負荷(テスト並列実行)時に 30 秒近くまで伸びることがあるため、
    // 起動コスト込みで余裕を持たせる(kill 機構はテストで短い値を注入して検証)
    this.runTimeoutMs = options.runTimeoutMs ?? 60_000;
  }

  async execute(code: string, testCases: TestCase[]): Promise<ExecutionResult> {
    const forbidden = findForbiddenTsOperation(code);
    if (forbidden) {
      return {
        status: 'forbidden',
        error: `許可されていない操作が含まれています: ${forbidden}`,
        testResults: [],
      };
    }

    // 構文チェック(コンパイル段階に相当)。esbuild を in-process で使い高速に検査する。
    try {
      const esbuild = require_('esbuild') as typeof import('esbuild');
      esbuild.transformSync(code, { loader: 'ts' });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        status: 'compile_error',
        compileError: message.replace(/^Transform failed with \d+ error(s)?:\n?/, ''),
        testResults: [],
      };
    }

    const tsxCli = resolveTsxCli();
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codekata-ts-'));
    try {
      const file = path.join(workDir, 'main.ts');
      await fs.writeFile(file, code, 'utf8');

      const testResults: TestResult[] = [];
      let anyTimeout = false;

      for (let i = 0; i < testCases.length; i++) {
        const tc = testCases[i]!;
        const started = Date.now();
        const run = await runNode([tsxCli, file], {
          cwd: workDir,
          stdin: tc.input,
          timeoutMs: this.runTimeoutMs,
        });
        const timeMs = Date.now() - started;
        // 初回実行で構文エラーが出た場合もコンパイルエラーとして返す(esbuild と判定条件が異なるケースの保険)
        if (run.exitCode !== 0 && isTransformError(run.stderr)) {
          return {
            status: 'compile_error',
            compileError: cleanRuntimeError(run.stderr).slice(0, 2000),
            testResults: [],
          };
        }
        const actual = run.timedOut
          ? '(タイムアウト)'
          : run.exitCode !== 0
            ? `(実行時エラー) ${cleanRuntimeError(run.stderr).slice(0, 500)}`
            : run.stdout.trimEnd();
        const passed =
          !run.timedOut && run.exitCode === 0 && actual.trim() === tc.expectedOutput.trim();
        if (run.timedOut) anyTimeout = true;
        testResults.push({
          index: i,
          description: tc.description,
          input: tc.input,
          expected: tc.expectedOutput,
          actual,
          passed,
          timeMs,
          timedOut: run.timedOut,
        });
      }

      const status = anyTimeout
        ? 'timeout'
        : testResults.every((r) => r.passed)
          ? 'accepted'
          : 'wrong_answer';
      return { status, testResults };
    } finally {
      fs.rm(workDir, { recursive: true, force: true }).catch((err) =>
        logger.warn(`temp dir cleanup failed: ${workDir}`, err),
      );
    }
  }
}
