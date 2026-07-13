import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ExecutionResult, TestCase, TestResult } from '../types.js';
import { logger } from '../logger.js';

export interface CodeExecutor {
  execute(code: string, testCases: TestCase[]): Promise<ExecutionResult>;
}

// 危険な操作の静的検出パターン。実行前に拒否することでサンドボックスを守る。
// 子プロセス隔離も併用するため、これは第一防衛線。
const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bjava\.io\b/, label: 'java.io (ファイルI/O)' },
  { pattern: /\bjava\.nio\b/, label: 'java.nio (ファイルI/O)' },
  { pattern: /\bjava\.net\b/, label: 'java.net (ネットワーク)' },
  { pattern: /\bkotlin\.io\.path\b/, label: 'kotlin.io.path (ファイルI/O)' },
  { pattern: /\bFile\s*\(/, label: 'File() (ファイルI/O)' },
  { pattern: /\bProcessBuilder\b/, label: 'ProcessBuilder (プロセス起動)' },
  { pattern: /\bRuntime\s*\.\s*getRuntime\b/, label: 'Runtime.getRuntime (プロセス起動)' },
  { pattern: /\bSystem\s*\.\s*exit\b/, label: 'System.exit' },
  { pattern: /\bexitProcess\b/, label: 'exitProcess' },
  { pattern: /\bClassLoader\b/, label: 'ClassLoader (リフレクション)' },
  { pattern: /\bjava\.lang\.reflect\b/, label: 'java.lang.reflect (リフレクション)' },
];

export function findForbiddenOperation(code: string): string | null {
  for (const { pattern, label } of FORBIDDEN_PATTERNS) {
    if (pattern.test(code)) return label;
  }
  return null;
}

interface ProcessOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; stdin?: string; timeoutMs: number },
): Promise<ProcessOutput> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, JAVA_TOOL_OPTIONS: '' },
      stdio: ['pipe', 'pipe', 'pipe'],
      // Windows の .bat (kotlinc.bat) は shell 経由でないと spawn できない
      shell: process.platform === 'win32' && command.endsWith('.bat'),
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs);

    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < 1_000_000) stdout += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < 1_000_000) stderr += d.toString();
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: `${stderr}\n${err.message}`, exitCode: null, timedOut });
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode, timedOut });
    });

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

/** kotlinc の警告ノイズを取り除いてコンパイルエラー本文だけを残す */
function cleanCompilerOutput(raw: string): string {
  return raw
    .split('\n')
    .filter(
      (line) =>
        !line.startsWith('Picked up JAVA_TOOL_OPTIONS') &&
        !line.startsWith('WARNING:') &&
        line.trim() !== '',
    )
    .join('\n');
}

export interface KotlinExecutorOptions {
  kotlincPath?: string;
  kotlinHome?: string;
  runTimeoutMs?: number;
  compileTimeoutMs?: number;
}

export class KotlinExecutor implements CodeExecutor {
  private readonly kotlincPath: string;
  private readonly kotlinHome: string;
  private readonly runTimeoutMs: number;
  private readonly compileTimeoutMs: number;

  constructor(options: KotlinExecutorOptions = {}) {
    this.kotlinHome = options.kotlinHome ?? process.env.KOTLIN_HOME ?? '/opt/kotlinc';
    // Windows では kotlinc は .bat スクリプト
    const kotlincName = process.platform === 'win32' ? 'kotlinc.bat' : 'kotlinc';
    this.kotlincPath = options.kotlincPath ?? path.join(this.kotlinHome, 'bin', kotlincName);
    this.runTimeoutMs = options.runTimeoutMs ?? 5000;
    this.compileTimeoutMs = options.compileTimeoutMs ?? 180_000;
  }

  async execute(code: string, testCases: TestCase[]): Promise<ExecutionResult> {
    const forbidden = findForbiddenOperation(code);
    if (forbidden) {
      return {
        status: 'forbidden',
        error: `許可されていない操作が含まれています: ${forbidden}`,
        testResults: [],
      };
    }

    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codekata-'));
    try {
      await fs.writeFile(path.join(workDir, 'Main.kt'), code, 'utf8');
      const compile = await runProcess(this.kotlincPath, ['Main.kt', '-d', 'classes'], {
        cwd: workDir,
        timeoutMs: this.compileTimeoutMs,
      });
      if (compile.timedOut) {
        return { status: 'compile_error', compileError: 'コンパイルがタイムアウトしました', testResults: [] };
      }
      if (compile.exitCode !== 0) {
        return {
          status: 'compile_error',
          compileError: cleanCompilerOutput(compile.stderr) || 'コンパイルに失敗しました',
          testResults: [],
        };
      }

      // クラスパス区切りは OS 依存 (Linux ':' / Windows ';')
      const classpath = [
        path.join(workDir, 'classes'),
        path.join(this.kotlinHome, 'lib', 'kotlin-stdlib.jar'),
      ].join(path.delimiter);
      const testResults: TestResult[] = [];
      let anyTimeout = false;

      for (let i = 0; i < testCases.length; i++) {
        const tc = testCases[i]!;
        const started = Date.now();
        const run = await runProcess('java', ['-Xmx256m', '-cp', classpath, 'MainKt'], {
          cwd: workDir,
          stdin: tc.input,
          timeoutMs: this.runTimeoutMs,
        });
        const timeMs = Date.now() - started;
        const actual = run.timedOut
          ? '(タイムアウト)'
          : run.exitCode !== 0
            ? `(実行時エラー) ${cleanCompilerOutput(run.stderr).slice(0, 500)}`
            : run.stdout.trimEnd();
        const passed = !run.timedOut && run.exitCode === 0 && actual.trim() === tc.expectedOutput.trim();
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
