import type { APIRequestContext, Page } from '@playwright/test';
import { expect } from '@playwright/test';

export const API_BASE = 'http://localhost:3001';

export const SUM_PROBLEM = {
  title: 'E2E: 2数の和',
  description: `## 問題

標準入力から2つの整数が空白区切りで与えられます。その和を出力してください。

### 入力形式

\`\`\`
a b
\`\`\`

### 出力形式

a + b の値を1行で出力する。`,
  theme: '基本演算',
  difficulty: 'easy',
  starterCode: `fun main() {
    val (a, b) = readLine()!!.trim().split(" ").map { it.toInt() }
    println(solve(a, b))
}

fun solve(a: Int, b: Int): Int {
    TODO("実装してください")
}
`,
  testCases: [
    { input: '1 2\n', expectedOutput: '3', description: '小さい正の数' },
    { input: '10 -4\n', expectedOutput: '6', description: '負の数を含む' },
    { input: '0 0\n', expectedOutput: '0', description: 'ゼロ同士' },
  ],
  solutionCode: `fun main() {
    val (a, b) = readLine()!!.trim().split(" ").map { it.toInt() }
    println(solve(a, b))
}

fun solve(a: Int, b: Int): Int = a + b
`,
  explanation: '入力を分割して和を出力します。',
};

export const WRONG_CODE = `fun main() {
    val (a, b) = readLine()!!.trim().split(" ").map { it.toInt() }
    println(a - b)
}
`;

export const COMPILE_ERROR_CODE = `fun main() {
    this is definitely not valid kotlin
`;

export const INFINITE_LOOP_CODE = `fun main() {
    readLine()
    while (true) { }
}
`;

export async function resetServer(request: APIRequestContext): Promise<void> {
  const res = await request.post(`${API_BASE}/api/testing/reset`);
  expect(res.ok()).toBe(true);
}

export async function createProblem(
  request: APIRequestContext,
  overrides: Partial<typeof SUM_PROBLEM> & Record<string, unknown> = {},
): Promise<number> {
  const res = await request.post(`${API_BASE}/api/problems`, {
    data: { ...SUM_PROBLEM, ...overrides },
  });
  expect(res.status()).toBe(201);
  const body = await res.json();
  return body.data.id as number;
}

/** Monaco エディタの内容を丸ごと置き換える(自動括弧補完の影響を避ける) */
export async function setEditorValue(page: Page, code: string): Promise<void> {
  await page.waitForFunction(() => window.monaco?.editor.getModels().length > 0);
  await page.evaluate((value) => {
    const model = window.monaco.editor.getModels()[0];
    model.setValue(value);
  }, code);
}

export async function getEditorValue(page: Page): Promise<string> {
  return page.evaluate(() => window.monaco.editor.getModels()[0].getValue());
}

/** コードを提出して結果パネルが出るまで待つ(コンパイルに時間がかかる) */
export async function submitCode(page: Page, code: string): Promise<void> {
  await setEditorValue(page, code);
  await page.getByTestId('submit-button').click();
  await expect(page.getByTestId('result-panel')).toBeVisible({ timeout: 180_000 });
}

declare global {
  interface Window {
    monaco: {
      editor: {
        getModels(): Array<{ setValue(v: string): void; getValue(): string }>;
      };
    };
  }
}
