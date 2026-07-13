import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { API_BASE, createProblem, resetServer } from './helpers';

async function insertSubmission(
  request: APIRequestContext,
  problemId: number,
  status: string,
): Promise<number> {
  const res = await request.post(`${API_BASE}/api/testing/submissions`, {
    data: { problemId, status },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()).data.id as number;
}

// UI刷新: 学習記録(一覧・詳細)
test.describe('ui-restructure 学習記録', () => {
  test('一覧: 提出が日付ごとにグルーピングされ、結果フィルタで絞り込める', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const a = await createProblem(request, { title: 'E2E: 記録問題A' });
    const b = await createProblem(request, { title: 'E2E: 記録問題B', difficulty: 'hard' });
    await insertSubmission(request, a, 'accepted');
    await insertSubmission(request, b, 'wrong_answer');

    await page.goto('/history');
    await expect(page.getByTestId('record-list')).toBeVisible();
    const rows = page.locator('[data-testid^="record-item-"]');
    await expect(rows).toHaveCount(2);

    // 今日の日付グループ見出しがある
    const today = new Date().toISOString().slice(0, 10);
    await expect(page.getByTestId(`record-date-${today}`)).toBeVisible();
    await expect(page.getByTestId(`record-date-${today}`)).toContainText('2件');

    // 結果フィルタ: Accepted のみ
    await page.getByTestId('record-filter-verdict').selectOption('accepted');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('E2E: 記録問題A');

    // 該当なしの空状態
    await page.getByTestId('record-filter-verdict').selectOption('timeout');
    await expect(page.getByTestId('record-empty')).toBeVisible();
  });

  test('詳細: 提出コード・採点結果・提出推移が見え、推移の切替と解き直し導線が機能する', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createProblem(request, { title: 'E2E: 記録詳細問題' });
    const firstId = await insertSubmission(request, problemId, 'wrong_answer');
    const secondId = await insertSubmission(request, problemId, 'accepted');

    // 一覧から最新の提出(accepted)を開く
    await page.goto('/history');
    await page.getByTestId(`record-item-${secondId}`).click();
    await expect(page).toHaveURL(new RegExp(`/history/${secondId}$`));

    // 問題リンク・提出コード・採点結果
    await expect(page.getByTestId('record-problem-link')).toHaveText('E2E: 記録詳細問題');
    await expect(page.getByTestId('record-code')).toBeVisible();
    await expect(page.locator('.monaco-editor')).toBeVisible();
    await expect(page.getByTestId('record-result')).toContainText('Accepted');
    await expect(page.getByTestId('accepted-banner')).toBeVisible();

    // 提出推移: 2件あり、古い提出へ切り替えられる
    const timeline = page.getByTestId('record-timeline');
    await expect(timeline.locator('[data-testid^="record-timeline-"]')).toHaveCount(2);
    await page.getByTestId(`record-timeline-${firstId}`).click();
    await expect(page).toHaveURL(new RegExp(`/history/${firstId}$`));
    await expect(page.getByTestId('record-result')).toContainText('不正解');

    // 復習状態の表示と解き直し導線
    await expect(page.getByTestId('record-review-state')).toBeVisible();
    await page.getByTestId('record-retry').click();
    await expect(page).toHaveURL(new RegExp(`/problems/${problemId}\\?from=history`));
    await expect(page.getByTestId('back-link')).toHaveText('← 学習記録');
  });

  test('直リンクでも詳細が開ける(GET /api/submissions/:id フォールバック)', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createProblem(request, { title: 'E2E: 直リンク問題' });
    const id = await insertSubmission(request, problemId, 'accepted');

    await page.goto(`/history/${id}`);
    await expect(page.getByTestId('record-problem-link')).toHaveText('E2E: 直リンク問題');
    await expect(page.getByTestId('record-result')).toContainText('Accepted');
  });

  test('ダッシュボードから学習記録へ導線がある', async ({ page, request }) => {
    await resetServer(request);
    const problemId = await createProblem(request, { title: 'E2E: ダッシュ導線問題' });
    await insertSubmission(request, problemId, 'accepted');

    await page.goto('/dashboard');
    await expect(page.getByTestId('stat-streak')).toBeVisible();
    await page.getByTestId('history-see-all').click();
    await expect(page).toHaveURL(/\/history$/);
    await expect(page.locator('[data-testid^="record-item-"]')).toHaveCount(1);
  });
});
