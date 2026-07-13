import { expect, test } from '@playwright/test';
import { API_BASE, createProblem, resetServer, setEditorValue, SUM_PROBLEM, WRONG_CODE } from './helpers';

// UI刷新: 「生成→解答→結果→復習」ループを繋ぐ導線
test.describe('ui-restructure 学習ループ導線', () => {
  test('解答画面の戻るリンクは遷移元に応じて切り替わる', async ({ page, request }) => {
    await resetServer(request);
    const problemId = await createProblem(request, { title: 'E2E: 戻るリンク問題' });

    await page.goto(`/problems/${problemId}`);
    const back = page.getByTestId('back-link');
    await expect(back).toHaveText('← 問題バンク');
    await back.click();
    await expect(page).toHaveURL(/\/$/);

    await page.goto(`/problems/${problemId}?from=reviews`);
    await expect(page.getByTestId('back-link')).toHaveText('← 復習キュー');
  });

  test('正解すると次のアクション(次の一問・復習キュー・記録)が提示される', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createProblem(request, { title: 'E2E: 次アクション問題' });

    await page.goto(`/problems/${problemId}`);
    await setEditorValue(page, SUM_PROBLEM.solutionCode);
    await page.getByTestId('submit-button').click();
    await expect(page.getByTestId('accepted-banner')).toBeVisible({ timeout: 180_000 });

    // 次アクションが出る(生成リンクは同じ条件でプリセット)
    const actions = page.getByTestId('next-actions');
    await expect(actions).toBeVisible();
    await expect(page.getByTestId('next-generate')).toHaveAttribute(
      'href',
      /\/\?type=coding&language=kotlin/,
    );
    await expect(page.getByTestId('next-reviews')).toBeVisible();

    // 記録を見る → この問題で絞り込まれた学習記録
    await page.getByTestId('next-history').click();
    await expect(page).toHaveURL(new RegExp(`/history\\?problemId=${problemId}`));
    await expect(page.locator('[data-testid^="record-item-"]')).toHaveCount(1);
  });

  test('復習モード: 解答→その場でSM-2評価→次の復習へ連続消化できる', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const a = await createProblem(request, { title: 'E2E: 復習モードA' });
    const b = await createProblem(request, { title: 'E2E: 復習モードB' });
    const today = new Date().toISOString().slice(0, 10);
    for (const problemId of [a, b]) {
      const res = await request.post(`${API_BASE}/api/testing/reviews`, {
        data: { problemId, nextReviewDate: today },
      });
      expect(res.ok()).toBe(true);
    }

    // 復習キューの「解き直す」から復習モードで開く
    await page.goto('/reviews');
    await expect(page.getByTestId('review-progress')).toContainText('0 / 2 完了');
    await page.getByTestId(`retry-${a}`).click();
    await expect(page).toHaveURL(new RegExp(`/problems/${a}\\?mode=review&from=reviews`));

    // 解答を提出すると、結果と一緒に SM-2 評価パネルが出る
    await setEditorValue(page, WRONG_CODE);
    await page.getByTestId('submit-button').click();
    await expect(page.getByTestId('result-panel')).toBeVisible({ timeout: 180_000 });
    const gradePanel = page.getByTestId('review-grade-panel');
    await expect(gradePanel).toBeVisible();

    // 評価 4 を記録 → 次回復習日が伸び、次の復習へ進める
    await page.getByTestId('review-grade-4').click();
    await expect(page.getByTestId('review-grade-message')).toContainText('評価 4 を記録');
    const review = await (await request.get(`${API_BASE}/api/reviews/${a}`)).json();
    expect(review.data.interval).toBeGreaterThan(1);

    await page.getByTestId('next-review').click();
    await expect(page).toHaveURL(new RegExp(`/problems/${b}\\?mode=review&from=reviews`));
  });
});
