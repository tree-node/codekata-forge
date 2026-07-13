// UI刷新(6画面構成)の PROGRESS.md 添付用スクリーンショットを撮る。
// 前提: API(3001, ALLOW_TEST_RESET=1)と Vite(5173)が起動していること。
// 実行: node scripts/capture-ui-v2-screenshots.mjs
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const API = 'http://localhost:3001';
const APP = 'http://localhost:5173';
const OUT = 'screenshots/ui-v2';

const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
};

async function post(path, body) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return (await res.json()).data;
}

const DESCRIPTION = `## 問題

標準入力から2つの整数が空白区切りで与えられます。その和を出力してください。

### 入力形式

\`\`\`
a b
\`\`\`

### 出力形式

a + b の値を1行で出力する。

### 例

- 入力 \`1 2\` → 出力 \`3\`
- 入力 \`10 -4\` → 出力 \`6\`
`;

const KOTLIN_PROBLEM = (title, theme, difficulty) => ({
  title,
  theme,
  difficulty,
  description: DESCRIPTION,
  starterCode:
    'fun main() {\n    val (a, b) = readLine()!!.trim().split(" ").map { it.toInt() }\n    println(solve(a, b))\n}\n\nfun solve(a: Int, b: Int): Int {\n    TODO("実装してください")\n}\n',
  testCases: [
    { input: '1 2\n', expectedOutput: '3', description: '小さい正の数' },
    { input: '10 -4\n', expectedOutput: '6', description: '負の数を含む' },
    { input: '0 0\n', expectedOutput: '0', description: 'ゼロ同士' },
  ],
  solutionCode: 'fun solve(a: Int, b: Int): Int = a + b',
  explanation: '2数を読み取り、和を返します。',
});

async function seed() {
  await post('/api/testing/reset');
  const mk = (t, theme, d) => post('/api/problems', KOTLIN_PROBLEM(t, theme, d));

  const p1 = await mk('2つの整数の和', '基本演算', 'easy');
  const p2 = await mk('文字列の反転', '文字列操作', 'easy');
  const p3 = await mk('重複要素の検出', 'Map/Setの活用', 'medium');
  const p4 = await mk('クイックソートの実装', '分割統治', 'hard');
  const p5 = await mk('フィボナッチ数列', '再帰と計算量', 'medium');
  await mk('二次元配列の回転', '配列操作', 'hard');

  // 学習記録・解答状況・復習のデータを作る
  const s1 = await post('/api/testing/submissions', { problemId: p1.id, status: 'wrong_answer' });
  const s2 = await post('/api/testing/submissions', { problemId: p1.id, status: 'accepted' });
  await post('/api/testing/submissions', { problemId: p3.id, status: 'accepted' });
  await post('/api/testing/submissions', { problemId: p2.id, status: 'wrong_answer' });
  await post('/api/testing/reviews', { problemId: p2.id, nextReviewDate: today });
  await post('/api/testing/reviews', { problemId: p5.id, nextReviewDate: daysAgo(2) });

  return { p4, detailSubmissionId: s2.id, s1: s1.id };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { p4, detailSubmissionId } = await seed();

  const browser = await chromium.launch({ channel: 'chromium' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(180_000);
  page.setDefaultNavigationTimeout(180_000);

  // 1. 問題生成(Forge: 生成フォーム+問題バンク)
  await page.goto(`${APP}/`);
  await page.getByTestId('problem-list').waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/01-forge.png` });

  // 2. 回答画面(3ペイン・戻るリンク付き)
  await page.goto(`${APP}/problems/${p4.id}`);
  await page.locator('.monaco-editor').waitFor();
  await page.waitForTimeout(1200);
  await page.getByTestId('result-toggle').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/02-answer.png` });

  // 3. 学習記録(一覧)
  await page.goto(`${APP}/history`);
  await page.getByTestId('record-list').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/03-history-list.png` });

  // 4. 学習記録(詳細: 提出推移+コード+採点結果)
  await page.goto(`${APP}/history/${detailSubmissionId}`);
  await page.getByTestId('record-result').waitFor();
  await page.locator('.monaco-editor').waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/04-history-detail.png`, fullPage: true });

  // 5. 復習キュー(進捗バー・解き直すCTA・期限超過)
  await page.goto(`${APP}/reviews`);
  await page.getByTestId('review-list').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/05-reviews.png` });

  // 6. 分析ダッシュボード(ストリーク・ドリルダウン)
  await page.goto(`${APP}/dashboard`);
  await page.getByTestId('daily-chart').waitFor();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}/06-dashboard.png`, fullPage: true });

  // 7. 設定
  await page.goto(`${APP}/settings`);
  await page.getByTestId('settings-save').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/07-settings.png`, fullPage: true });

  await browser.close();
  console.log(`saved 7 screenshots to ${OUT}/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
