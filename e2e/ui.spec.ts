import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { API_BASE, createProblem, resetServer } from './helpers';

async function setReviewDate(
  request: APIRequestContext,
  problemId: number,
  nextReviewDate: string,
): Promise<void> {
  const res = await request.post(`${API_BASE}/api/testing/reviews`, {
    data: { problemId, nextReviewDate },
  });
  expect(res.ok()).toBe(true);
}

async function insertSubmission(
  request: APIRequestContext,
  problemId: number,
  status = 'accepted',
): Promise<void> {
  const res = await request.post(`${API_BASE}/api/testing/submissions`, {
    data: { problemId, status },
  });
  expect(res.ok()).toBe(true);
}

const today = () => new Date().toISOString().slice(0, 10);

// 機能15: UI 刷新
test.describe('feature15 5画面ナビゲーション (基準15-1)', () => {
  test('ナビゲーションから5画面へ遷移でき、各画面の主要要素が存在する', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createProblem(request, { title: 'E2E: UI確認問題' });

    // 問題一覧: フィルタ群・問題カード(難易度バッジ/言語タグ/解答状況アイコン)
    await page.goto('/');
    await expect(page.getByTestId('problem-filters')).toBeVisible();
    await expect(page.getByTestId('filter-language')).toBeVisible();
    await expect(page.getByTestId('filter-difficulty')).toBeVisible();
    await expect(page.getByTestId('filter-type')).toBeVisible();
    await expect(page.getByTestId('filter-status')).toBeVisible();
    const card = page.getByTestId(`problem-card-${problemId}`);
    await expect(card).toBeVisible();
    await expect(page.getByTestId(`difficulty-badge-${problemId}`)).toHaveText('easy');
    await expect(page.getByTestId(`language-tag-${problemId}`)).toHaveText('kotlin');
    await expect(page.getByTestId(`status-${problemId}`)).toHaveAttribute(
      'data-status',
      'untouched',
    );

    // 解答画面: 3ペイン(タブ・エディタ・結果トグル)+ ダークテーマ
    await card.getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`/problems/${problemId}$`));
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByTestId('tab-problem')).toBeVisible();
    await expect(page.getByTestId('problem-description')).toBeVisible();
    await expect(page.locator('.monaco-editor')).toBeVisible();
    await expect(page.getByTestId('result-toggle')).toBeVisible();

    // 復習キュー
    await page.getByRole('link', { name: '復習キュー' }).click();
    await expect(page.getByRole('heading', { name: '復習キュー' })).toBeVisible();
    await expect(page.getByTestId('empty-reviews')).toBeVisible();
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');

    // ダッシュボード
    await page.getByRole('link', { name: 'ダッシュボード' }).click();
    await expect(page.getByTestId('stat-total')).toBeVisible();
    await expect(page.getByTestId('daily-chart')).toBeVisible();

    // 設定
    await page.getByRole('link', { name: '設定' }).click();
    await expect(page.getByTestId('todoist-enabled')).toBeVisible();
    await expect(page.getByTestId('settings-save')).toBeVisible();

    // 問題一覧へ戻る
    await page.getByRole('link', { name: '問題生成' }).click();
    await expect(page.getByTestId(`problem-card-${problemId}`)).toBeVisible();
  });
});

test.describe('feature15 解答画面の3ペイン (基準15-2)', () => {
  let problemId: number;

  test.beforeAll(async ({ request }) => {
    await resetServer(request);
    problemId = await createProblem(request, { title: 'E2E: 3ペイン問題' });
  });

  test('タブ切替: 問題 / 提出履歴 / 解説', async ({ page, request }) => {
    await page.goto(`/problems/${problemId}`);
    await expect(page.getByTestId('problem-description')).toBeVisible();

    // 提出履歴(まだ空)
    await page.getByTestId('tab-submissions').click();
    await expect(page.getByTestId('submissions-panel')).toBeVisible();
    await expect(page.getByTestId('empty-submissions')).toBeVisible();
    await expect(page.getByTestId('problem-description')).toHaveCount(0);

    // 解説: 説明文と模範解答
    await page.getByTestId('tab-explanation').click();
    await expect(page.getByTestId('explanation-panel')).toBeVisible();
    await expect(page.getByTestId('explanation-panel')).toContainText('模範解答');

    // 提出があれば履歴に行が出る
    await insertSubmission(request, problemId, 'accepted');
    await page.getByTestId('tab-submissions').click();
    await expect(page.getByTestId('submissions-list')).toBeVisible();
    await expect(page.locator('[data-testid^="submission-row-"]')).toHaveCount(1);
    await expect(page.getByTestId('submissions-panel')).toContainText('Accepted');
  });

  test('ペイン境界のドラッグで問題パネルの幅が変わる', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();

    const panel = page.getByTestId('problem-panel');
    const before = (await panel.boundingBox())!;

    const divider = page.getByTestId('pane-divider');
    const dividerBox = (await divider.boundingBox())!;
    const startX = dividerBox.x + dividerBox.width / 2;
    const startY = dividerBox.y + dividerBox.height / 2;

    // 右へ 200px ドラッグ → 左ペインが広がる
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 200, startY, { steps: 10 });
    await page.mouse.up();

    const after = (await panel.boundingBox())!;
    expect(after.width).toBeGreaterThan(before.width + 100);

    // 左へ 300px ドラッグ → 狭くなる
    const dividerBox2 = (await divider.boundingBox())!;
    await page.mouse.move(dividerBox2.x + 1, startY);
    await page.mouse.down();
    await page.mouse.move(dividerBox2.x - 300, startY, { steps: 10 });
    await page.mouse.up();
    const shrunk = (await panel.boundingBox())!;
    expect(shrunk.width).toBeLessThan(after.width - 100);
  });

  test('結果パネルの開閉トグルが機能する', async ({ page }) => {
    await page.goto(`/problems/${problemId}`);
    await expect(page.getByTestId('result-toggle')).toBeVisible();
    // 初期状態は閉じている
    await expect(page.getByTestId('result-drawer')).toHaveCount(0);

    await page.getByTestId('result-toggle').click();
    await expect(page.getByTestId('result-drawer')).toBeVisible();
    await expect(page.getByTestId('result-empty')).toBeVisible();

    await page.getByTestId('result-toggle').click();
    await expect(page.getByTestId('result-drawer')).toHaveCount(0);
  });
});

test.describe('feature15 問題一覧の複合フィルタ (基準15-3)', () => {
  test('言語 / 難易度 / 問題タイプ / 解答状況 を組み合わせて絞り込める', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    // A: easy・要復習 / B: easy・未着手 / C: hard・正解 / D: easy・SQLタイプ(result-set)
    const a = await createProblem(request, { title: 'E2E: フィルタA', difficulty: 'easy' });
    const b = await createProblem(request, { title: 'E2E: フィルタB', difficulty: 'easy' });
    const c = await createProblem(request, { title: 'E2E: フィルタC', difficulty: 'hard' });
    const d = await createProblem(request, {
      title: 'E2E: フィルタD',
      difficulty: 'easy',
      graderType: 'result-set',
    });
    await setReviewDate(request, a, today());
    await insertSubmission(request, c, 'accepted');

    await page.goto('/');
    const cards = page.locator('[data-testid^="problem-card-"]');
    await expect(cards).toHaveCount(4);

    // 解答状況アイコンが3種とも正しい
    await expect(page.getByTestId(`status-${a}`)).toHaveAttribute('data-status', 'review');
    await expect(page.getByTestId(`status-${b}`)).toHaveAttribute('data-status', 'untouched');
    await expect(page.getByTestId(`status-${c}`)).toHaveAttribute('data-status', 'solved');

    // 難易度 easy + 解答状況 要復習 → A のみ
    await page.getByTestId('filter-difficulty').selectOption('easy');
    await page.getByTestId('filter-status').selectOption('review');
    await expect(cards).toHaveCount(1);
    await expect(page.getByTestId(`problem-card-${a}`)).toBeVisible();

    // 難易度 easy + 未着手 → B と D
    await page.getByTestId('filter-status').selectOption('untouched');
    await expect(cards).toHaveCount(2);
    await expect(page.getByTestId(`problem-card-${b}`)).toBeVisible();
    await expect(page.getByTestId(`problem-card-${d}`)).toBeVisible();

    // さらに問題タイプ result-set を重ねる → D のみ
    await page.getByTestId('filter-type').selectOption('result-set');
    await expect(cards).toHaveCount(1);
    await expect(page.getByTestId(`problem-card-${d}`)).toBeVisible();

    // タイプを戻し、言語 kotlin + 難易度 hard → C のみ
    await page.getByTestId('filter-type').selectOption('');
    await page.getByTestId('filter-status').selectOption('');
    await page.getByTestId('filter-difficulty').selectOption('hard');
    await page.getByTestId('filter-language').selectOption('kotlin');
    await expect(cards).toHaveCount(1);
    await expect(page.getByTestId(`problem-card-${c}`)).toBeVisible();

    // 言語 typescript → 該当なし
    await page.getByTestId('filter-language').selectOption('typescript');
    await expect(page.getByTestId('empty-problems')).toBeVisible();
  });
});

test.describe('feature15 レスポンシブ (基準15-4)', () => {
  test('768px 以下では解答画面が縦積みになり、境界バーは消える', async ({ page, request }) => {
    await resetServer(request);
    const problemId = await createProblem(request, { title: 'E2E: レスポンシブ問題' });

    await page.setViewportSize({ width: 768, height: 1000 });
    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();

    const description = (await page.getByTestId('problem-description').boundingBox())!;
    const editor = (await page.getByTestId('editor-container').boundingBox())!;
    // 縦積み: 問題文の下端がエディタの上端より上
    expect(description.y + description.height).toBeLessThanOrEqual(editor.y + 1);
    await expect(page.getByTestId('pane-divider')).toBeHidden();

    // 769px 以上では横並びに戻る
    await page.setViewportSize({ width: 1100, height: 800 });
    const desc2 = (await page.getByTestId('problem-description').boundingBox())!;
    const editor2 = (await page.getByTestId('editor-container').boundingBox())!;
    expect(editor2.x).toBeGreaterThan(desc2.x + desc2.width - 1);
    await expect(page.getByTestId('pane-divider')).toBeVisible();
  });
});
