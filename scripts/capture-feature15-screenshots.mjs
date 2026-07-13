// 機能15: PROGRESS.md 添付用の5画面スクリーンショットを撮る。
// 前提: API(3001, ALLOW_TEST_RESET=1)と Vite(5173)が起動していること。
// 実行: node scripts/capture-feature15-screenshots.mjs
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const API = 'http://localhost:3001';
const APP = 'http://localhost:5173';
const OUT = 'screenshots/feature15';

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

const KOTLIN_PROBLEM = (title, category, difficulty, description) => ({
  title,
  category,
  difficulty,
  description,
  starterCode:
    'fun main() {\n    val (a, b) = readLine()!!.trim().split(" ").map { it.toInt() }\n    println(solve(a, b))\n}\n\nfun solve(a: Int, b: Int): Int {\n    TODO("実装してください")\n}\n',
  testCases: [
    { input: '1 2\n', expectedOutput: '3', description: '小さい正の数' },
    { input: '10 -4\n', expectedOutput: '6', description: '負の数を含む' },
    { input: '0 0\n', expectedOutput: '0', description: 'ゼロ同士' },
  ],
  solutionCode: 'fun solve(a: Int, b: Int): Int = a + b',
  explanation: '2数を読み取り、和を返します。入力の分割には split(" ") を使います。',
});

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

async function seed() {
  await post('/api/testing/reset');
  const mk = (t, c, d) => post('/api/problems', KOTLIN_PROBLEM(t, c, d, DESCRIPTION));

  const p1 = await mk('2つの整数の和', 'math', 'easy');
  const p2 = await mk('文字列の反転', 'string', 'easy');
  const p3 = await mk('重複要素の検出', 'hashmap', 'medium');
  const p4 = await mk('クイックソートの実装', 'sorting', 'hard');
  const p5 = await mk('フィボナッチ数列', 'recursion', 'medium');
  const p6 = await mk('二次元配列の回転', 'array', 'hard');

  // 解答状況: 正解 / 要復習(本日) / 期限超過 を作る
  await post('/api/testing/submissions', { problemId: p1.id, status: 'accepted' });
  await post('/api/testing/submissions', { problemId: p3.id, status: 'accepted' });
  await post('/api/testing/submissions', { problemId: p2.id, status: 'wrong_answer' });
  await post('/api/testing/reviews', { problemId: p2.id, nextReviewDate: today });
  await post('/api/testing/reviews', { problemId: p5.id, nextReviewDate: daysAgo(2) });

  return { p4 };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const { p4 } = await seed();

  const browser = await chromium.launch({ channel: 'chromium' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // virtiofs 上の Vite 初回変換は遅いので余裕を持たせる
  page.setDefaultTimeout(180_000);
  page.setDefaultNavigationTimeout(180_000);

  // 1. 問題一覧
  await page.goto(`${APP}/`);
  await page.getByTestId('problem-list').waitFor();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/01-problem-list.png`, fullPage: false });

  // 2. 解答画面(3ペイン・ダーク)
  await page.goto(`${APP}/problems/${p4.id}`);
  await page.locator('.monaco-editor').waitFor();
  await page.waitForTimeout(1200); // シンタックスハイライトの完了待ち
  await page.getByTestId('result-toggle').click(); // 結果パネルを開いた状態で撮る
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/02-problem-answer.png`, fullPage: false });

  // 3. 復習キュー(本日分 + 期限超過)
  await page.goto(`${APP}/reviews`);
  await page.getByTestId('review-list').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/03-reviews.png`, fullPage: false });

  // 4. ダッシュボード
  await page.goto(`${APP}/dashboard`);
  await page.getByTestId('daily-chart').waitFor();
  await page.waitForTimeout(800); // チャート描画待ち
  await page.screenshot({ path: `${OUT}/04-dashboard.png`, fullPage: true });

  // 5. 設定
  await page.goto(`${APP}/settings`);
  await page.getByTestId('settings-save').waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/05-settings.png`, fullPage: true });

  await browser.close();
  console.log(`saved 5 screenshots to ${OUT}/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
