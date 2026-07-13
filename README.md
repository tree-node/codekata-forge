# ⚒️ CodeKata Forge

LLM が生成するコーディング問題を解いて、自動採点と SM-2 間隔反復で定着させる、セルフホストの個人学習ツールです。

*A self-hosted coding-kata trainer: LLM-generated problems, automatic grading, and SM-2 spaced repetition — all in one local app.*

![問題生成](docs/screenshots/01-forge.png)

## 特徴

- **問題の自動生成**: 問題タイプ × 言語 × 難易度を選ぶだけ。出題テーマは LLM がプロンプト内のテーマ一覧から選び、テーマタグとして記録されます(生成の進捗はストリーミング表示)
- **3つの採点方式**(統一された結果表示):
  - `test-exec` — Kotlin / TypeScript をサンドボックス実行してテストケース照合
  - `result-set` — SQL を使い捨て SQLite で実行し期待結果セットと照合(ORDER BY 指定がない限り行順不問)
  - `llm-rubric` — コードレビュー問題・設計問題・Vue/React コンポーネント実装を、観点別ルーブリックで LLM 採点(自己判定で上書き可能)
- **SM-2 間隔反復**: 不正解の問題は自動で復習キューへ。復習モードで「解き直す → その場で自己評価 → 次の復習へ」を連続消化
- **学習記録**: 提出の全履歴をタイムラインで振り返り(コード・採点結果・提出推移)
- **分析ダッシュボード**: 連続学習日数、言語別/難易度別の正答率、直近30日の推移
- **通知**: 今日の復習件数のアプリ内バッジ + Todoist 連携(任意)

![解答画面](docs/screenshots/02-answer.png)
![ダッシュボード](docs/screenshots/06-dashboard.png)

## 必要なもの

| 依存 | 必須? | 用途 |
|---|---|---|
| Node.js 22+ | ✅ 必須 | アプリ本体・TypeScript/SQL の採点 |
| Anthropic API キー | 問題生成と LLM 採点に必要 | **BYOK**(自分のキーを使います)。キーがなくても手動作成済みの問題を解く機能は動作します |
| JDK 17+ と Kotlin コンパイラ | ⭕ 任意 | **Kotlin の問題を解く場合のみ**。未導入でも TypeScript / SQL / レビュー / 設計問題はすべて使えます |

## セットアップ

```bash
git clone https://github.com/OWNER/codekata-forge.git
cd codekata-forge
npm run setup        # ルート/server/client の依存インストール + エディタアセットの準備

# Anthropic API キー(BYOK)
cp server/.env.example server/.env
# server/.env の ANTHROPIC_API_KEY を自分のキーに設定

npm run dev          # http://localhost:5173 が開発サーバー
```

Kotlin の問題も解く場合は、[Kotlin コンパイラ](https://kotlinlang.org/docs/command-line.html)を導入して `KOTLIN_HOME` を設定してください(`kotlinc` が PATH にあれば不要)。

## 使い方

1. **問題生成** 画面でタイプ(コーディング / コードレビュー / 設計)・言語(Kotlin / TypeScript / SQL)・ライブラリ(Vue / React)・難易度を選んで生成
2. 解答画面(3ペイン)でコードを書いて提出 → 即採点
3. 不正解なら翌日から **復習キュー** に登場。「解き直す」で復習モードへ
4. **学習記録** と **ダッシュボード** で振り返り

## テストと開発

```bash
npm test             # サーバーのユニット/API テスト(Vitest)
npm run test:e2e     # ブラウザ E2E(Playwright。Kotlin 実行環境が必要なテストを含む)
npm run build        # 型チェック + 本番ビルド
```

詳細は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

## ライセンス

[MIT](LICENSE)
