import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { API_BASE, resetServer, setEditorValue } from './helpers';

const TS_SOLUTION = `let input = '';
process.stdin.on('data', (chunk: Buffer) => (input += chunk));
process.stdin.on('end', () => {
  const [a, b] = input.trim().split(' ').map(Number);
  console.log(solve(a, b));
});
function solve(a: number, b: number): number {
  return a + b;
}
`;

const TS_PROBLEM = {
  title: 'E2E: TS 2数の和',
  description: '## 問題\n\n標準入力の2整数の和を出力してください。',
  theme: '数値計算',
  difficulty: 'easy',
  language: 'typescript',
  starterCode: TS_SOLUTION.replace('return a + b;', 'return 0; // TODO'),
  testCases: [
    { input: '1 2\n', expectedOutput: '3', description: '小さい正の数' },
    { input: '10 -4\n', expectedOutput: '6', description: '負の数を含む' },
    { input: '0 0\n', expectedOutput: '0', description: 'ゼロ同士' },
  ],
  solutionCode: TS_SOLUTION,
  explanation: '2数を読み取って和を出力します。',
};

const SQL_SETUP = `CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, age INTEGER);
INSERT INTO users VALUES (1, 'Alice', 30), (2, 'Bob', 25), (3, 'Carol', NULL);`;

const SQL_PROBLEM = {
  title: 'E2E: 年齢が判明しているユーザー',
  description: '## 問題\n\nage が NULL でないユーザーの name と age を返してください。',
  theme: 'NULLの扱い',
  difficulty: 'easy',
  language: 'sql',
  graderType: 'result-set',
  starterCode: '-- ここに SELECT 文を書いてください\n',
  testCases: [
    {
      input: SQL_SETUP,
      expectedOutput: JSON.stringify({
        columns: ['name', 'age'],
        rows: [
          ['Alice', 30],
          ['Bob', 25],
        ],
      }),
      description: '基本データ',
    },
  ],
  solutionCode: 'SELECT name, age FROM users WHERE age IS NOT NULL',
  explanation: 'IS NOT NULL で絞り込みます。',
};

async function createRaw(request: APIRequestContext, data: object): Promise<number> {
  const res = await request.post(`${API_BASE}/api/problems`, { data });
  expect(res.status()).toBe(201);
  return (await res.json()).data.id as number;
}

async function editorLanguage(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() =>
    (
      window as never as {
        monaco: { editor: { getModels(): Array<{ getLanguageId(): string }> } };
      }
    ).monaco.editor
      .getModels()[0]!
      .getLanguageId(),
  );
}

// 機能12: TypeScript 対応
test.describe('feature12 TypeScript (基準12-2/12-3)', () => {
  test('エディタが TypeScript モードになり、提出コードが実行・採点される', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createRaw(request, TS_PROBLEM);

    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();

    // 言語モードが typescript(基準12-3)
    expect(await editorLanguage(page)).toBe('typescript');
    // シンタックスハイライトが効いている(トークンが複数の色クラスに分かれる)
    await page.waitForSelector('.monaco-editor .view-lines span[class*="mtk"]');
    const distinctTokenClasses = await page.evaluate(() => {
      const spans = document.querySelectorAll('.monaco-editor .view-lines span[class*="mtk"]');
      return new Set(Array.from(spans).map((s) => s.className)).size;
    });
    expect(distinctTokenClasses).toBeGreaterThan(1);

    // 正解コードを提出 → サンドボックス実行で accepted(基準12-2)
    await setEditorValue(page, TS_SOLUTION);
    await page.getByTestId('submit-button').click();
    await expect(page.getByTestId('result-panel')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('accepted-banner')).toBeVisible();
  });
});

// 機能13: SQL 対応
test.describe('feature13 SQL (基準13-1/13-3)', () => {
  test('スキーマが表示され、SQL モードのエディタから提出して結果がテーブル描画される', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createRaw(request, SQL_PROBLEM);

    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();

    // テーブルスキーマの表示(基準13-3)
    const schema = page.getByTestId('sql-schema');
    await expect(schema).toBeVisible();
    await expect(schema).toContainText('CREATE TABLE users');
    await expect(schema).toContainText('INSERT INTO users');

    // 言語モードが sql
    expect(await editorLanguage(page)).toBe('sql');

    // 正解の SELECT を提出 → accepted
    await setEditorValue(page, 'SELECT name, age FROM users WHERE age IS NOT NULL');
    await page.getByTestId('submit-button').click();
    await expect(page.getByTestId('result-panel')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('accepted-banner')).toBeVisible();

    // 詳細を開くと結果セットがテーブル形式で描画される(基準13-3)
    await page.getByTestId('test-case-0').click();
    const table = page.getByTestId('result-table-0');
    await expect(table).toBeVisible();
    await expect(table.locator('th').first()).toHaveText('name');
    await expect(table).toContainText('Alice');
    await expect(table).toContainText('30');
    await expect(table).toContainText('Bob');
  });

  test('不正解の SQL では期待値と実際の結果が両方テーブルで比較できる', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createRaw(request, SQL_PROBLEM);

    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();
    await setEditorValue(page, 'SELECT name, age FROM users');
    await page.getByTestId('submit-button').click();
    await expect(page.getByTestId('result-panel')).toBeVisible({ timeout: 60_000 });

    const failed = page.locator('[data-testid^="test-case-"][data-passed="false"]').first();
    await failed.click();
    await expect(page.getByTestId('expected-table-0')).toBeVisible();
    await expect(page.getByTestId('result-table-0')).toBeVisible();
    // 実際の結果には NULL の行(Carol)が含まれている
    await expect(page.getByTestId('result-table-0')).toContainText('Carol');
    await expect(page.getByTestId('result-table-0')).toContainText('NULL');
  });
});

// 機能12-1: 問題生成の言語選択(LLM はモック)
test.describe('feature12/13 生成フォームの言語選択 (基準12-1/13-1)', () => {
  test('言語セレクタで typescript を選ぶと language が API に渡り、TS 問題として保存される', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    let generatePayload: Record<string, unknown> | null = null;
    await page.route('**/api/problems/generate/stream', async (route) => {
      generatePayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `event: done\ndata: ${JSON.stringify({ ...TS_PROBLEM, title: 'モック生成TS問題' })}\n\n`,
      });
    });

    await page.goto('/');
    await page.getByTestId('gen-language').selectOption('typescript');
    await page.getByTestId('generate-button').click();

    await expect(page).toHaveURL(/\/problems\/\d+/);
    expect(generatePayload!.language).toBe('typescript');
    // 保存された問題が TypeScript として開かれる
    await expect(page.locator('.monaco-editor')).toBeVisible();
    expect(await editorLanguage(page)).toBe('typescript');
  });
});
