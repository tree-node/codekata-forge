# Changelog

## [Unreleased]

### v0.1.0 — 初回公開

個人利用で開発してきた CodeKata Forge の初回 OSS 公開。

- 問題の自動生成(問題タイプ × 言語 × 難易度、テーマは LLM が選択、SSE ストリーミング進捗)
- 3つの採点方式: test-exec(Kotlin / TypeScript)、result-set(SQL、使い捨て SQLite)、llm-rubric(コードレビュー / 設計 / Vue / React、観点別採点+自己判定上書き)
- SM-2 間隔反復による復習キュー(復習モードで連続消化、期限超過の可視化)
- 学習記録(提出タイムライン・提出推移・コード/採点結果の振り返り)
- 分析ダッシュボード(連続学習日数、言語別/難易度別正答率、直近30日)
- 復習通知(アプリ内バッジ + Todoist 連携)・問題の日次自動生成スケジューラ
- Langfuse 連携(LLM 呼び出しの計装、任意)
