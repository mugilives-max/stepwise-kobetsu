# StepWise個別

ステップワイズ個別指導のホームページと、生徒マイページ・先生の管理システムです。

公開URL: [ホームページ](https://www.stepwise-education.jp/)

GitHub Pages (main ブランチ / root) で配信しています。

画面の入口: 先生・講師は `/staff/`、保護者は `/family/`、生徒は `/student/`、共通規約は `/terms/`。前の画面の `/kanri/`・`/hogosha/`・`/yoyaku/` は新しい画面へ案内するだけのページです。API は Cloudflare Worker（`cf/`）。

トップページ（`index.html`）は 2026-12-05 から正式版です（2026-10-05〜12-05 は準備中ページ。問い合わせは公式 LINE とページ内フォーム、docs/LINE.md 13 章。検索向けの `robots.txt`・`sitemap.xml` もここ）。作り方と元データは非公開リポジトリ `mugilives-max/agents` の `stepwise-site/` にあります。それまでのホームページ（2026-09 版）は公開をやめ、控えを同じリポジトリの `stepwise-brand/old-homepage-2026-09/` に置いています（このリポジトリではコミット `57dd6bc` まで）。

## 作業と資料の入口

- AI共通の制約と、作業別の資料案内: [AGENTS.md](AGENTS.md)（Claudeも同じ指示を使用）
- 今の構成・台帳・API・公開のしかた: [SYSTEM.md](docs/SYSTEM.md)
- 未完了事項と判断待ち: 本人の Kura（2026-11-27 から。[FUTURE_WORK.md](docs/FUTURE_WORK.md) は移した先の案内）

文書の正本はこのリポジトリ。Driveの同名資料は正本への案内と、日付付きの原案・過去の記録を残す。すべての資料を毎回読む必要はありません。
