import { expect, test } from '@playwright/test';
import { createProblem, getEditorValue, resetServer, SUM_PROBLEM } from './helpers';

// 機能3: Webコードエディタ
test.describe('editor', () => {
  let problemId: number;

  test.beforeAll(async ({ request }) => {
    await resetServer(request);
    problemId = await createProblem(request);
  });

  test('shows Monaco with Kotlin highlighting and the starter code', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();

    // starterCode が初期表示される
    const value = await getEditorValue(page);
    expect(value).toBe(SUM_PROBLEM.starterCode);

    // Kotlin のシンタックスハイライトが効いている(トークンが複数の色クラスに分かれる)
    await page.waitForSelector('.monaco-editor .view-lines span[class*="mtk"]');
    const distinctTokenClasses = await page.evaluate(() => {
      const spans = document.querySelectorAll('.monaco-editor .view-lines span[class*="mtk"]');
      return new Set(Array.from(spans).map((s) => s.className)).size;
    });
    expect(distinctTokenClasses).toBeGreaterThan(1);

    // 言語が kotlin として登録されている
    const language = await page.evaluate(() =>
      (window as never as { monaco: { editor: { getModels(): Array<{ getLanguageId(): string }> } } })
        .monaco.editor.getModels()[0]
        .getLanguageId(),
    );
    expect(language).toBe('kotlin');
  });

  test('renders the problem description as Markdown next to the editor', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    const description = page.getByTestId('problem-description');
    await expect(description).toBeVisible();
    // Markdown の見出しが h2 としてレンダリングされている(生テキストではない)
    await expect(description.locator('h2').first()).toHaveText('問題');
    await expect(description.locator('pre').first()).toBeVisible();
  });

  test('allows editing and submits the code to the server', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    await page.locator('.monaco-editor').click();

    // キーボードで実際に編集できる
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('// edited by e2e');
    expect(await getEditorValue(page)).toContain('// edited by e2e');

    // 提出ボタンでエディタの内容がサーバーに送信される
    const [request] = await Promise.all([
      page.waitForRequest((req) => req.url().includes('/api/submissions') && req.method() === 'POST'),
      page.getByTestId('submit-button').click(),
    ]);
    expect(request.postDataJSON().code).toContain('// edited by e2e');
    // 結果(この場合はコンパイルエラー)が返ってくるまで待つ
    await expect(page.getByTestId('result-panel')).toBeVisible({ timeout: 180_000 });
  });

  test('changes font size with Ctrl+= / Ctrl+-', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    await expect(page.getByTestId('font-size')).toHaveText('14px');

    await page.locator('.monaco-editor').click();
    await page.keyboard.press('Control+=');
    await expect(page.getByTestId('font-size')).toHaveText('15px');

    await page.keyboard.press('Control+-');
    await page.keyboard.press('Control+-');
    await expect(page.getByTestId('font-size')).toHaveText('13px');
  });

  test('stacks description above the editor at mobile width (<=768px)', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();

    const description = await page.getByTestId('problem-description').boundingBox();
    const editor = await page.getByTestId('editor-container').boundingBox();
    expect(description).not.toBeNull();
    expect(editor).not.toBeNull();
    // 縦並び: 問題文の下端がエディタの上端より上にある
    expect(description!.y + description!.height).toBeLessThanOrEqual(editor!.y + 1);
  });

  test('places description and editor side by side on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();

    const description = await page.getByTestId('problem-description').boundingBox();
    const editor = await page.getByTestId('editor-container').boundingBox();
    // 横並び: エディタが問題文の右にある
    expect(editor!.x).toBeGreaterThan(description!.x + description!.width - 1);
  });
});
