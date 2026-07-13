import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { API_BASE, resetServer, setEditorValue } from './helpers';

// 機能14: レビュー問題・設計問題(llm-rubric 採点)。
// LLM 採点はモックし(基準「テストでモック」)、自己判定は実サーバーで検証する。
const REVIEW_PROBLEM = {
  title: 'E2E: 注文処理サービスのレビュー',
  description:
    '## 問題\n\n以下のコードをレビューして問題点を指摘してください。\n\n```kotlin\nfun process(orders: List<Order>) { for (i in 0..orders.size) { /* ... */ } }\n```',
  theme: '境界条件レビュー',
  difficulty: 'medium',
  graderType: 'llm-rubric',
  language: 'kotlin',
  problemType: 'review',
  starterCode: '## 指摘事項\n\n1. \n\n## 修正方針\n\n',
  testCases: [
    {
      input: '10',
      expectedOutput: 'オフバイワンを指摘し修正案を示していれば満点',
      description: '境界条件のバグを指摘できている',
    },
    {
      input: '20',
      expectedOutput: '指摘に根拠と具体的な修正方針があるか',
      description: '指摘の質',
    },
  ],
  solutionCode: '模範解答: ループ範囲が size を含んでいる...',
  explanation: '解説',
};

async function createProblemRaw(request: APIRequestContext, data: object): Promise<number> {
  const res = await request.post(`${API_BASE}/api/problems`, { data });
  expect(res.status()).toBe(201);
  return (await res.json()).data.id as number;
}

async function insertSubmissionRaw(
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

/** LLM 採点(サーバー側)をモックした提出レスポンスを返す */
function rubricGradeResponse(submissionId: number, problemId: number) {
  const details = [
    {
      index: 0,
      description: '境界条件のバグを指摘できている',
      passed: true,
      expected: 'オフバイワンを指摘し修正案を示していれば満点',
      actual: 'ループ範囲への言及があり修正案も具体的です',
      score: 10,
      maxScore: 10,
    },
    {
      index: 1,
      description: '指摘の質',
      passed: false,
      expected: '指摘に根拠と具体的な修正方針があるか',
      actual: '根拠はあるが修正方針が一部曖昧です',
      score: 10,
      maxScore: 20,
    },
  ];
  return {
    success: true,
    data: {
      id: submissionId,
      problemId,
      verdict: 'partial',
      status: 'partial',
      score: 20 / 30,
      details,
      testResults: details,
      feedback: '主要な指摘はできています。(獲得 20/30 点)',
      createdAt: new Date().toISOString(),
    },
  };
}

test.describe('feature14 レビュー/設計問題 (基準14-1〜14-5)', () => {
  test('レビュー問題にテキスト解答し、観点別スコア・LLM注意書き・自己判定が機能する', async ({
    page,
    request,
  }) => {
    await resetServer(request);
    const problemId = await createProblemRaw(request, REVIEW_PROBLEM);
    // 自己判定 API の実検証用に、実在する提出行を用意して採点レスポンスをその id でモックする
    const submissionId = await insertSubmissionRaw(request, problemId, 'partial');
    await page.route('**/api/submissions', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(rubricGradeResponse(submissionId, problemId)),
      });
    });

    await page.goto(`/problems/${problemId}`);
    await expect(page.locator('.monaco-editor')).toBeVisible();

    // 問題タイプのタグとテキスト(markdown)解答モード(基準14-1)
    await expect(page.getByTestId('problem-type-tag')).toHaveText('コードレビュー');
    const language = await page.evaluate(() =>
      (
        window as never as {
          monaco: { editor: { getModels(): Array<{ getLanguageId(): string }> } };
        }
      ).monaco.editor
        .getModels()[0]!
        .getLanguageId(),
    );
    expect(language).toBe('markdown');

    // テキストで指摘を書いて提出
    await setEditorValue(page, '## 指摘事項\n1. ループ範囲がオフバイワンです。i in 0 until size に修正。');
    await page.getByTestId('submit-button').click();
    await expect(page.getByTestId('result-panel')).toBeVisible();

    // LLM 採点であり誤りうる旨の表示(基準14-5)
    const disclaimer = page.getByTestId('llm-disclaimer');
    await expect(disclaimer).toBeVisible();
    await expect(disclaimer).toContainText('LLM');
    await expect(disclaimer).toContainText('誤りうる');

    // 観点ごとのスコアと根拠フィードバック(基準14-4)
    await expect(page.getByTestId('criterion-score-0')).toHaveText('10 / 10 点');
    await expect(page.getByTestId('criterion-score-1')).toHaveText('10 / 20 点');
    await page.getByTestId('test-case-1').click();
    const detail = page.getByTestId('test-case-detail-1');
    await expect(detail).toContainText('採点根拠 (LLM)');
    await expect(detail).toContainText('修正方針が一部曖昧');

    // 自己判定: できていなかった → 実サーバーで復習キューに追加される(基準14-5/14-6)
    await page.getByTestId('self-wrong').click();
    await expect(page.getByTestId('self-assessment-message')).toContainText('復習キューに追加');
    const review = await request.get(`${API_BASE}/api/reviews/${problemId}`);
    expect(review.status()).toBe(200);

    // 自己判定: できていた → 初期状態の復習エントリが取り下げられる
    await page.getByTestId('self-accept').click();
    await expect(page.getByTestId('self-assessment-message')).toContainText('復習キューから外れます');
    expect((await request.get(`${API_BASE}/api/reviews/${problemId}`)).status()).toBe(404);
  });

  test('生成フォームで問題タイプ「コードレビュー」を選ぶと problemType が渡り、llm-rubric 問題になる', async ({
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
        body: `event: done\ndata: ${JSON.stringify({ ...REVIEW_PROBLEM, title: 'モック生成レビュー問題' })}\n\n`,
      });
    });

    await page.goto('/');
    await page.getByTestId('gen-problem-type').selectOption('review');
    await page.getByTestId('generate-button').click();

    await expect(page).toHaveURL(/\/problems\/\d+/);
    expect(payload!.problemType).toBe('review');
    // llm-rubric 問題として保存され、タイプタグが表示される
    await expect(page.getByTestId('problem-type-tag')).toHaveText('コードレビュー');
  });
});
