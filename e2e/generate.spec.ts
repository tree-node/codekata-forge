import { expect, test } from '@playwright/test';
import { resetServer, SUM_PROBLEM } from './helpers';

// 機能1: 問題生成のUIフロー
// LLM 応答はモックする(実APIは server の統合確認で担保。E2E は決定的に保つ)

/** SSE 形式の生成モックレスポンス(progress → done) */
function sseGenerateBody(problem: object): string {
  return (
    'event: progress\ndata: {"chars":1200}\n\n' +
    'event: progress\ndata: {"chars":3400}\n\n' +
    `event: done\ndata: ${JSON.stringify(problem)}\n\n`
  );
}

test.describe('generate', () => {
  test.beforeEach(async ({ request }) => {
    await resetServer(request);
  });

  test('generates a problem from the form and navigates to it', async ({ page }) => {
    await page.route('**/api/problems/generate/stream', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sseGenerateBody({ ...SUM_PROBLEM, title: 'モック生成問題', theme: '配列の走査', difficulty: 'medium' }),
      });
    });

    await page.goto('/');
    await page.getByTestId('gen-difficulty').selectOption('medium');
    await page.getByTestId('generate-button').click();

    // 生成された問題が保存され、問題ページに遷移する
    await expect(page).toHaveURL(/\/problems\/\d+/);
    await expect(page.getByRole('heading', { name: 'モック生成問題' })).toBeVisible();
    await expect(page.locator('.monaco-editor')).toBeVisible();
  });

  test('shows a retryable error message when the LLM is unavailable', async ({ page }) => {
    await page.route('**/api/problems/generate/stream', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: '問題生成サービスが一時的に利用できません',
          retryable: true,
        }),
      });
    });

    await page.goto('/');
    await page.getByTestId('generate-button').click();

    const error = page.getByTestId('generate-error');
    await expect(error).toBeVisible();
    await expect(error).toContainText('再試行');
    // ボタンが再度押せる状態に戻る
    await expect(page.getByTestId('generate-button')).toBeEnabled();
  });

  test('lists problems with theme tags (テーマタグ化: カテゴリフィルタは廃止)', async ({
    page,
    request,
  }) => {
    const { createProblem } = await import('./helpers');
    const arrayId = await createProblem(request, { title: '配列問題', theme: '配列の走査' });
    const mathId = await createProblem(request, { title: '数学問題', theme: '整数演算' });

    await page.goto('/');
    await expect(page.getByTestId('problem-list')).toContainText('配列問題');
    await expect(page.getByTestId('problem-list')).toContainText('数学問題');

    // LLM が選んだ出題テーマが自由記述タグとして表示される
    await expect(page.getByTestId(`theme-tag-${arrayId}`)).toHaveText('配列の走査');
    await expect(page.getByTestId(`theme-tag-${mathId}`)).toHaveText('整数演算');
  });
});
