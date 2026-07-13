import { expect, test } from '@playwright/test';
import { API_BASE, createProblem, resetServer, SUM_PROBLEM, WRONG_CODE } from './helpers';

// 機能7: ダッシュボード
test.describe('dashboard', () => {
  test('shows an empty state without errors when there is no data', async ({ page, request }) => {
    await resetServer(request);
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/dashboard');
    await expect(page.getByTestId('empty-dashboard')).toBeVisible();
    await expect(page.getByTestId('stat-total')).toContainText('0');
    await expect(page.getByTestId('empty-history')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('shows stat cards, charts and a sorted history table', async ({ page, request }) => {
    test.setTimeout(300_000);
    await resetServer(request);
    const problemId = await createProblem(request);

    // API 経由で実際に2回解答する(正解1・不正解1)
    const ok = await request.post(`${API_BASE}/api/submissions`, {
      data: { problemId, code: SUM_PROBLEM.solutionCode },
      timeout: 180_000,
    });
    expect((await ok.json()).data.status).toBe('accepted');
    const ng = await request.post(`${API_BASE}/api/submissions`, {
      data: { problemId, code: WRONG_CODE },
      timeout: 180_000,
    });
    expect((await ng.json()).data.status).toBe('wrong_answer');

    await page.goto('/dashboard');

    // カード: 総解答数 / 正答率 / 今日の復習残数
    await expect(page.getByTestId('stat-total')).toContainText('2');
    await expect(page.getByTestId('stat-accuracy')).toContainText('50%');
    await expect(page.getByTestId('stat-reviews')).toBeVisible();

    // 直近30日の棒グラフが描画される
    await expect(page.getByTestId('daily-chart').locator('svg')).toBeVisible();

    // カテゴリ別・難易度別の正答率
    await expect(page.getByTestId('language-accuracy')).toContainText('kotlin');
    await expect(page.getByTestId('language-accuracy')).toContainText('50%');
    await expect(page.getByTestId('difficulty-accuracy')).toContainText('easy');

    // 解答履歴: 新しい順(不正解が上)
    const rows = page.getByTestId('history-table').locator('tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('不正解');
    await expect(rows.nth(1)).toContainText('Accepted');
  });
});
