import { expect, test } from '@playwright/test';
import {
  COMPILE_ERROR_CODE,
  createProblem,
  INFINITE_LOOP_CODE,
  resetServer,
  setEditorValue,
  submitCode,
  SUM_PROBLEM,
  WRONG_CODE,
} from './helpers';

// 機能5: 結果表示UI(実際に Kotlin をコンパイル・実行する)
test.describe('results', () => {
  let problemId: number;

  test.beforeAll(async ({ request }) => {
    await resetServer(request);
    problemId = await createProblem(request);
  });

  test('shows a loading state and prevents double submission', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    await setEditorValue(page, SUM_PROBLEM.solutionCode);
    await page.getByTestId('submit-button').click();

    // 提出中: ローディング表示 + ボタン無効化(二重押下防止)
    await expect(page.getByTestId('submitting-indicator')).toBeVisible();
    await expect(page.getByTestId('submit-button')).toBeDisabled();

    // 全テスト通過で Accepted! 表示(視覚的に区別できる緑バナー)
    await expect(page.getByTestId('accepted-banner')).toBeVisible({ timeout: 180_000 });
    await expect(page.getByTestId('accepted-banner')).toContainText('Accepted!');

    // 各テストケースが緑(通過)で表示される
    for (let i = 0; i < SUM_PROBLEM.testCases.length; i++) {
      await expect(page.getByTestId(`test-case-${i}`)).toHaveAttribute('data-passed', 'true');
    }
  });

  test('shows red failed cases that expand with expected/actual/description', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    await submitCode(page, WRONG_CODE);

    // 失敗ケースが赤で表示される
    const failed = page.locator('[data-testid^="test-case-"][data-passed="false"]');
    expect(await failed.count()).toBeGreaterThan(0);

    // クリックで expected / actual / description が展開される
    await failed.first().click();
    const detail = page.locator('[data-testid^="test-case-detail-"]').first();
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('期待値');
    await expect(detail).toContainText('実際の出力');
    // description(テストケースの説明)が表示されている
    await expect(detail).toContainText(SUM_PROBLEM.testCases[0].description);
  });

  test('shows the compile error message near the editor', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    await submitCode(page, COMPILE_ERROR_CODE);

    const compileError = page.getByTestId('compile-error');
    await expect(compileError).toBeVisible();
    await expect(compileError).toContainText('コンパイルエラー');
    await expect(compileError).toContainText('error:');
  });

  test('shows a timeout message for long-running code', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    await submitCode(page, INFINITE_LOOP_CODE);

    await expect(page.getByTestId('timeout-banner')).toBeVisible();
    await expect(page.getByTestId('timeout-banner')).toContainText('実行時間制限を超えました');
  });
});
