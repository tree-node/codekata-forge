import { expect, test } from '@playwright/test';
import { API_BASE, createProblem, resetServer } from './helpers';

/** 復習日を任意に設定する(E2E 用テストエンドポイント経由) */
async function setReviewDate(
  request: Parameters<typeof resetServer>[0],
  problemId: number,
  nextReviewDate: string,
): Promise<void> {
  const res = await request.post(`${API_BASE}/api/testing/reviews`, {
    data: { problemId, nextReviewDate, interval: 1, easinessFactor: 2.5, repetition: 1 },
  });
  expect(res.ok()).toBe(true);
}

function isoDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

// 機能11: 復習通知(アプリ内)
test.describe('feature11-notifications', () => {
  test('ヘッダーに「今日の復習 N 件」バッジが表示され、クリックで復習キューへ遷移する(基準11-1)', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const p1 = await createProblem(request, { title: 'E2E: 通知バッジ問題1' });
    const p2 = await createProblem(request, { title: 'E2E: 通知バッジ問題2' });
    await setReviewDate(request, p1, isoDate(0));
    await setReviewDate(request, p2, isoDate(0));

    // 復習キュー以外のページ(問題一覧)でもヘッダーにバッジが出る
    await page.goto('/');
    const badge = page.getByTestId('review-badge');
    await expect(badge).toBeVisible();
    await expect(badge).toContainText('今日の復習 2 件');

    // クリックで復習キューへ遷移する
    await badge.click();
    await expect(page).toHaveURL(/\/reviews$/);
    await expect(page.getByTestId(`review-item-${p1}`)).toBeVisible();
    await expect(page.getByTestId(`review-item-${p2}`)).toBeVisible();
  });

  test('復習がない日はバッジが表示されない', async ({ page, request }) => {
    await resetServer(request);
    await page.goto('/');
    // 問題一覧の描画完了後もバッジは出ない
    await expect(page.getByTestId('empty-problems')).toBeVisible();
    await expect(page.getByTestId('review-badge')).toHaveCount(0);
  });

  test('復習を消化するとページ遷移後にバッジの件数が減る(基準11-1)', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const p1 = await createProblem(request, { title: 'E2E: 消化対象問題' });
    await setReviewDate(request, p1, isoDate(0));

    await page.goto('/reviews');
    await expect(page.getByTestId('review-badge')).toContainText('今日の復習 1 件');

    // 自己評価 5 → 次回復習日が未来になる
    await page.getByTestId(`grade-${p1}-5`).click();
    await expect(page.getByTestId('empty-reviews')).toBeVisible();

    // ページ遷移でバッジが再取得され、0 件になって消える
    await page.getByRole('link', { name: '問題生成' }).click();
    await expect(page.getByTestId('problem-list')).toBeVisible();
    await expect(page.getByTestId('review-badge')).toHaveCount(0);
  });

  test('期限超過の問題は「期限超過」バッジで視覚的に区別される(基準11-2)', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const overdueId = await createProblem(request, { title: 'E2E: 期限超過問題' });
    const todayId = await createProblem(request, { title: 'E2E: 本日期日問題' });
    await setReviewDate(request, overdueId, isoDate(-3)); // 3日前が復習日 → 超過
    await setReviewDate(request, todayId, isoDate(0)); // 今日が復習日 → 超過ではない

    await page.goto('/reviews');
    await expect(page.getByTestId(`review-item-${overdueId}`)).toBeVisible();
    await expect(page.getByTestId(`review-item-${todayId}`)).toBeVisible();

    // 超過した問題にだけ「期限超過」バッジが付く
    const overdueBadge = page.getByTestId(`overdue-badge-${overdueId}`);
    await expect(overdueBadge).toBeVisible();
    await expect(overdueBadge).toHaveText('期限超過');
    await expect(page.getByTestId(`overdue-badge-${todayId}`)).toHaveCount(0);
  });
});
