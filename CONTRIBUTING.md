# Contributing

Issue・PR を歓迎します。小さな修正は直接 PR で、大きめの変更は先に Issue で相談してもらえると助かります。

## 開発セットアップ

```bash
npm run setup        # 依存インストール(root / server / client)+ Monaco アセット準備
npm run dev          # サーバー(3001)+ クライアント(5173)を起動
```

構成: `client/`(React + Vite + Tailwind + Monaco)/ `server/`(Hono + better-sqlite3)/ `e2e/`(Playwright)。
3パッケージは独立した npm パッケージです(workspaces 不使用)。

## テスト

```bash
npm test             # Vitest(server/src/__tests__)。LLM・外部 API はすべてモック
npm run test:e2e     # Playwright E2E。Kotlin のコンパイルを伴うテストがあるため kotlinc が必要
```

- 新機能にはテストを付けてください(API は Vitest、UI の挙動は E2E)
- 既存テストを全件パスさせてから PR してください(リグレッション禁止)
- テストのスキップや期待値の実装合わせによる「見せかけの合格」は不可

## コーディング規約

- すべて TypeScript(`any` 禁止)。API レスポンスは `{ success, data?, error? }` の一貫形式
- 外部 API(Anthropic / Todoist / Langfuse)は `server/src/integrations/` に分離し、設定トグルで完全に無効化できること。失敗はアプリ本体を壊さないこと
- 採点方式の追加は `server/src/graders/` への Grader 追加で完結させる(統一形式 `GradeResult` を返す)
- シークレットをコード・テスト・コミットに含めないこと

## CI

push / PR で Vitest と build が走ります。E2E は Kotlin 実行環境(kotlinc + JDK)が必要なため CI の必須ジョブには含めていません — ローカルで `npm run test:e2e` を実行してから PR してください。
