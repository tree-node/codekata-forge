import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { API_BASE, resetServer } from './helpers';

// フレームワーク軸(Vue/React)。Phase 1 = llm-rubric 採点。
const VUE_PROBLEM = {
  title: 'E2E: 商品リストのフィルタ実装',
  description:
    '## 問題\n\n以下の SFC を要件どおりに実装してください。\n\n```vue\n<template>\n  <ul><li v-for="p in products" :key="p.id">{{ p.name }}</li></ul>\n</template>\n```',
  theme: 'computedによる導出',
  difficulty: 'medium',
  graderType: 'llm-rubric',
  language: 'typescript',
  problemType: 'coding',
  framework: 'vue',
  starterCode: '<template>\n</template>\n<script>\nexport default {}\n</script>',
  testCases: [
    {
      input: '10',
      expectedOutput: 'フィルタ結果を data に持たず computed で導出していれば満点',
      description: 'リアクティビティを設計の起点にする',
    },
    { input: '10', expectedOutput: '要件どおりに動作するか', description: '要件の充足' },
  ],
  solutionCode: 'Vue2 での解答...',
  explanation: '解説',
};

const REACT_PROBLEM = {
  ...VUE_PROBLEM,
  title: 'E2E: 検索フォームのリファクタリング',
  framework: 'react',
  starterCode: 'export function SearchForm() {\n  return null; // TODO\n}\n',
};

async function createRaw(request: APIRequestContext, data: object): Promise<number> {
  const res = await request.post(`${API_BASE}/api/problems`, { data });
  expect(res.status()).toBe(201);
  return (await res.json()).data.id as number;
}

async function editorLanguage(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() =>
    (
      window as never as {
        monaco: { editor: { getModels(): Array<{ getLanguageId(): string }> } };
      }
    ).monaco.editor
      .getModels()[0]!
      .getLanguageId(),
  );
}

test.describe('framework-axis Vue/React 問題', () => {
  test('Vue 問題: フレームワークタグとバンクのフィルタ、エディタは SFC(html 近似)モード', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const vueId = await createRaw(request, VUE_PROBLEM);
    await createRaw(request, REACT_PROBLEM);

    // 問題バンク: フレームワークタグとフィルタ
    await page.goto('/');
    await expect(page.getByTestId(`framework-tag-${vueId}`)).toHaveText('Vue');
    await page.getByTestId('filter-framework').selectOption('vue');
    await expect(page.locator('[data-testid^="problem-card-"]')).toHaveCount(1);
    await expect(page.getByTestId(`problem-card-${vueId}`)).toBeVisible();

    // 解答画面: フレームワークタグ + エディタモード
    await page.goto(`/problems/${vueId}`);
    await expect(page.getByTestId('problem-framework-tag')).toHaveText('Vue');
    await expect(page.locator('.monaco-editor')).toBeVisible();
    expect(await editorLanguage(page)).toBe('html');
  });

  test('React 問題はエディタが typescript(TSX)モードになる', async ({ page, request }) => {
    await resetServer(request);
    const reactId = await createRaw(request, REACT_PROBLEM);

    await page.goto(`/problems/${reactId}`);
    await expect(page.getByTestId('problem-framework-tag')).toHaveText('React');
    await expect(page.locator('.monaco-editor')).toBeVisible();
    expect(await editorLanguage(page)).toBe('typescript');
  });

  test('生成フォーム: typescript 選択時のみライブラリが選べ、framework が API に渡る', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    let payload: Record<string, unknown> | null = null;
    await page.route('**/api/problems/generate/stream', async (route) => {
      payload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `event: done\ndata: ${JSON.stringify({ ...REACT_PROBLEM, title: 'モック生成React問題' })}\n\n`,
      });
    });

    await page.goto('/');
    // kotlin(既定)ではライブラリセレクタは出ない
    await expect(page.getByTestId('gen-framework')).toHaveCount(0);

    await page.getByTestId('gen-language').selectOption('typescript');
    await expect(page.getByTestId('gen-framework')).toBeVisible();
    await page.getByTestId('gen-framework').selectOption('react');
    await page.getByTestId('generate-button').click();

    await expect(page).toHaveURL(/\/problems\/\d+/);
    expect(payload!.framework).toBe('react');
    await expect(page.getByTestId('problem-framework-tag')).toHaveText('React');
  });
});
