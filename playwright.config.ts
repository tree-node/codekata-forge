import { defineConfig, devices } from '@playwright/test';

// Kotlin のコンパイルに1回15秒前後かかるため、タイムアウトは全体的に長めに設定する。
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 1,
  timeout: 300_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      // このサンドボックスには full Chromium のみ提供されている(headless shell が無い)
      // ため、channel: 'chromium' で新ヘッドレスモードを使う。
      use: { ...devices['Desktop Chrome'], channel: 'chromium' },
    },
  ],
  webServer: [
    {
      command: 'node node_modules/tsx/dist/cli.mjs src/index.ts',
      cwd: './server',
      url: 'http://localhost:3001/api/health',
      // 野良サーバー(古いコード)を掴んで途中死する事故があったため、常に自前で起動する
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        DB_PATH: 'data/e2e.db',
        ALLOW_TEST_RESET: '1',
        PORT: '3001',
        NODE_ENV: 'test',
      },
    },
    {
      command: 'node node_modules/vite/bin/vite.js --port 5173 --strictPort',
      cwd: './client',
      url: 'http://localhost:5173',
      // 野良サーバー(古いコード)を掴んで途中死する事故があったため、常に自前で起動する
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
