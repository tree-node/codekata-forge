import { expect, test } from '@playwright/test';
import { resetServer } from './helpers';

// 機能10: 設定画面 UI(トグル・トークン入力・マスク表示・警告)
test.describe('settings', () => {
  test.beforeEach(async ({ request }) => {
    await resetServer(request);
    // 設定もデフォルトに戻す(トグル OFF・トークン空)
    const res = await request.put('http://localhost:3001/api/settings', {
      data: {
        integrations: {
          todoist: { enabled: false, apiToken: '', projectId: null, labels: [] },
          langfuse: { enabled: false, publicKey: '', secretKey: '' },
        },
      },
    });
    expect(res.ok()).toBe(true);
  });

  test('トグルとトークンを保存でき、トークンはマスク表示される(平文は現れない)', async ({
    page,
  }) => {
    await page.goto('/settings');

    await page.getByTestId('todoist-enabled').check();
    await page.getByTestId('todoist-token').fill('my-secret-todoist-token-9876');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-saved')).toBeVisible();

    // マスク表示(末尾4文字のみ)
    await expect(page.getByTestId('todoist-token-masked')).toContainText('****9876');

    // ページのどこにも平文トークンが表示されていない
    const content = await page.content();
    expect(content).not.toContain('my-secret-todoist-token-9876');

    // リロードしても設定が永続化されている(かつ平文は返らない)
    await page.reload();
    await expect(page.getByTestId('todoist-enabled')).toBeChecked();
    await expect(page.getByTestId('todoist-token-masked')).toContainText('****9876');
    const afterReload = await page.content();
    expect(afterReload).not.toContain('my-secret-todoist-token-9876');
  });

  test('トークン未設定のままONにすると警告が表示される', async ({ page }) => {
    await page.goto('/settings');

    await page.getByTestId('todoist-enabled').check();
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-saved')).toBeVisible();

    await page.reload();
    const warnings = page.getByTestId('settings-warnings');
    await expect(warnings).toBeVisible();
    await expect(warnings).toContainText('Todoist');
    await expect(warnings).toContainText('トークンが未設定');
  });

  test('Langfuse のトグルとキーも保存・マスクされる', async ({ page }) => {
    await page.goto('/settings');

    await page.getByTestId('langfuse-enabled').check();
    await page.getByTestId('langfuse-public-key').fill('pk-lf-e2e-1234');
    await page.getByTestId('langfuse-secret-key').fill('sk-lf-e2e-5678');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-saved')).toBeVisible();

    await expect(page.getByTestId('langfuse-secret-key-masked')).toContainText('****5678');
    const content = await page.content();
    expect(content).not.toContain('sk-lf-e2e-5678');
  });
});

// 機能9: 自動生成スケジュール設定の UI
test.describe('generation settings', () => {
  test.beforeEach(async ({ request }) => {
    await resetServer(request);
    const res = await request.put('http://localhost:3001/api/settings', {
      data: {
        generation: {
          enabled: false,
          time: '07:00',
          count: 1,
          languageWeights: { kotlin: 1, typescript: 1, sql: 1 },
          difficultyWeights: { easy: 1, medium: 1, hard: 1 },
        },
      },
    });
    expect(res.ok()).toBe(true);
  });

  test('スケジュール設定(時刻・生成数・重み)を変更・保存でき、リロード後も保持される', async ({
    page,
  }) => {
    await page.goto('/settings');

    await page.getByTestId('generation-enabled').check();
    await page.getByTestId('generation-time').fill('06:15');
    await page.getByTestId('generation-count').fill('3');
    // 重みの変更
    await page.locator('details summary').first().click();
    await page.getByTestId('weight-language-kotlin').fill('5');
    await page.getByTestId('weight-difficulty-hard').fill('0');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-saved')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('generation-enabled')).toBeChecked();
    await expect(page.getByTestId('generation-time')).toHaveValue('06:15');
    await expect(page.getByTestId('generation-count')).toHaveValue('3');
    await page.locator('details summary').first().click();
    await expect(page.getByTestId('weight-language-kotlin')).toHaveValue('5');
    await expect(page.getByTestId('weight-difficulty-hard')).toHaveValue('0');
  });

  test('「今すぐ生成」ボタンが生成フローを起動し結果を表示する(APIはモック)', async ({
    page,
  }) => {
    await page.route('**/api/generation/run-now', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            requested: 1,
            succeeded: 1,
            failed: 0,
            items: [
              { status: 'success', language: 'kotlin', difficulty: 'easy', problemId: 1, title: 'モック問題', attempts: 1 },
            ],
          },
        }),
      });
    });

    await page.goto('/settings');
    await page.getByTestId('generate-now').click();
    const result = page.getByTestId('generate-now-result');
    await expect(result).toBeVisible();
    await expect(result).toContainText('成功 1 / 1 件');
    await expect(result).toContainText('モック問題');
  });
});
