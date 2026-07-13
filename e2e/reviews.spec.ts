import { expect, test } from '@playwright/test';
import { API_BASE, createProblem, resetServer } from './helpers';

// 機能6: 復習スケジューリング UI
test.describe('reviews', () => {
  test('lists problems due today and updates SM-2 state on self-grading', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createProblem(request, { title: 'E2E: 復習対象問題' });

    // 復習日を今日に設定(不正解翌日の状態を再現)
    const today = new Date().toISOString().slice(0, 10);
    const res = await request.post(`${API_BASE}/api/testing/reviews`, {
      data: { problemId, nextReviewDate: today, interval: 1, easinessFactor: 2.5, repetition: 1 },
    });
    expect(res.ok()).toBe(true);

    await page.goto('/reviews');
    const item = page.getByTestId(`review-item-${problemId}`);
    await expect(item).toBeVisible();
    await expect(item).toContainText('E2E: 復習対象問題');

    // 自己評価 4 を入力 → SM-2 で間隔が延び、次回復習日が更新される
    await page.getByTestId(`grade-${problemId}-4`).click();
    const message = page.getByTestId('grade-message');
    await expect(message).toBeVisible();
    await expect(message).toContainText('評価 4 を記録しました');
    await expect(message).toContainText('間隔 6 日');

    // 次回復習日が未来になったので、今日のリストから消える
    await expect(page.getByTestId(`review-item-${problemId}`)).toHaveCount(0);
    await expect(page.getByTestId('empty-reviews')).toBeVisible();

    // サーバー側の SM-2 状態も更新されている
    const review = await (await request.get(`${API_BASE}/api/reviews/${problemId}`)).json();
    expect(review.data.interval).toBe(6);
    expect(review.data.repetition).toBe(2);
  });

  test('shows an empty state when nothing is due', async ({ page, request }) => {
    await resetServer(request);
    await page.goto('/reviews');
    await expect(page.getByTestId('empty-reviews')).toBeVisible();
  });
});
