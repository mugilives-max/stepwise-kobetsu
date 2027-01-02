# ステップワイズ個別指導 システム概要

最終更新: 2026-11-28。今の構成・台帳・画面・定時の処理・公開と戻し方の入口。細部はそれぞれの正本へリンクする。

Apps Script とスプレッドシートの時代（`/kanri/`・`/yoyaku/`・`/hogosha/`、GAS の版ごとの反映記録、2026-10-08 の切り替えまでの作業ログ）は [archive/SYSTEM_v1_2026-09.md](archive/SYSTEM_v1_2026-09.md) に移した。前の API・`gas/`・旧台帳 D1 `stepwise` は 2026-11-27 に外した（`0e2ffb0`・`3112204`）。

## 基本方針：生徒に料金情報を開示しない

生徒画面・生徒プレビュー・生徒権限のAPI応答には、授業料、単価、請求額、入金額などの料金情報を含めない。CSSで隠すだけでなく、APIは学習に必要な項目だけを許可して返す。料金の閲覧・承認は認証済みの保護者と管理者に限定する。生徒と共有するコメント・授業内容にも料金を書かない。今後の画面・API追加もこの方針を必須とし、回帰テストで確認する（例 `test/v2-people.test.cjs`）。

## 1. 構成

```
画面（GitHub Pages、www.stepwise-education.jp）
  /staff/ /family/ /student/ /terms/
        │ POST JSON
        ▼
Worker stepwise-api（cf/worker/index.mjs → cf/v2/index.mjs の /v2/…）
  ├─ D1 stepwise-v2（binding DB2、cf/migrations-v2）
  ├─ R2 stepwise-files（binding FILES。ファイルと台帳の控え）
  └─ メール・カレンダー → Apps Script stepwise-effects（gas-effects/、vars の GAS_URL）

ChatGPT / Codex / 事務員 → Worker stepwise-mcp（別リポジトリ）の /mcp・/clerk/mcp → stepwise-api の /v2/
```

| 部品 | 置き場 | 中身 |
|---|---|---|
| 画面 | `staff/`・`family/`・`student/`・`terms/`、共通部品 `assets/v2/` | main の内容を GitHub Pages が配る（`CNAME` は `www.stepwise-education.jp`）。API の住所は `assets/v2/api.js`（`https://stepwise-api.stepwise-edu.workers.dev/v2/`） |
| API | `cf/worker/index.mjs`（入口）、`cf/v2/*.mjs`（操作） | `/v2/<操作>` は POST だけ（`files/put`・`files/get` を除く）。操作の一覧は `cf/v2/index.mjs` の `ROUTES`。`/v2/` 以外の GET は疎通確認（`cf/worker/health.mjs`）、前の画面からの呼び出しには「新しいページに切り替えました」（`MOVED`）を返す |
| 台帳 | D1 `stepwise-v2` | 家族が根っこの表。表の形は `cf/migrations-v2/0001_foundation.sql`〜`0071_line_bookings.sql`。設計は [REBUILD_DESIGN.md](REBUILD_DESIGN.md) |
| ファイル | R2 `stepwise-files`（公開しない） | 成績票・請求書・支払明細など。鍵は `f/<id>`（`cf/v2/files.mjs`）。台帳の控えは `backup/` |
| 付随処理 | Apps Script `stepwise-effects`（`gas-effects/Code.gs`） | メール送信、カレンダーの作成・変更・削除と Meet、週 1 回のドライブへの控え。2026-11-05 に旧シートの Apps Script から差し替えた（`fe7459a`）。反映は手で行う（[gas-effects/README.md](../gas-effects/README.md)） |
| MCP | Worker `stepwise-mcp`（別リポジトリ `stepwise-mcp`） | 下の 4 章 |
| 検証環境 | Worker `stepwise-staging`（`cf/staging/`） | 6-0 |

設定は `cf/wrangler.jsonc`。秘密（`SYNC_KEY`・`V2_SERVICE_KEY`・`V2_SERVICE_WRITE_KEY`・`V2_CLERK_KEY` など）は `wrangler secret put` で入れ、文書・Git に書かない。`GAS_URL` は秘密ではないので `vars` に置く。

## 2. 台帳と控え

- 正本は D1 `stepwise-v2` だけ。表の形を変えるときは `cf/migrations-v2/` に次の番号の SQL を足す。消さない・足すだけを基本にする。
- 操作は `effects` 表に送るものを積み、Apps Script へ 1 件ずつ頼む（`cf/v2/effects.mjs`）。送れなかったものは毎朝の処理で 48 時間以内・3 回まで送り直す（`cf/v2/effects-admin.mjs` の `retryFailedEffects`）。結果不明のものは自動で送り直さない。スタッフ画面の 設定 → 送信の記録と控え で見る。
- 控えは 3 段（[RESTORE.md](RESTORE.md)）。

| 控え | 作る処理 | 残る長さ |
|---|---|---|
| D1 の巻き戻し（Time Travel） | Cloudflare | 30 日 |
| 毎日の控え R2 `backup/<日付>.json` | 毎朝の定時処理の `backupToR2`（`cf/v2/backup.mjs`）。教室管理者は `admin/backup/run` でいつでも取れる | 90 日 |
| 週次の控え（ドライブ `Kura/塾/バックアップ`） | `gas-effects` の `weeklyBackup`（毎週日曜 4 時台）が Worker の `backup/drive` を取りに来る | 消すまで |

控えが古くなると、Worker が代表へメールで知らせる（`backupAlerts`）。

## 3. 画面

| URL | だれが | 入り方 |
|---|---|---|
| `/staff/` | 代表・講師 | メールアドレスとパスワード |
| `/family/` | 保護者 | メールアドレスとパスワード（[PARENT_AUTH.md](PARENT_AUTH.md)） |
| `/student/?k=<鍵>` | 生徒 | 専用リンク。料金は出さない（上の基本方針） |
| `/terms/` | 保護者ページかスタッフの画面にログインしている人 | 共通規約の正式版。版の一覧は `terms/versions.json`（[採用・公開の状態](terms-restructure-2026-11/README.md)）。ログインしていない人には「保護者ページからお読みいただけます」の画面だけを返す（関門 `cf/site/terms-gate.mjs` が Pages の `_worker.js` として `/terms/*` を通す。通行証は `cf/v2/terms-pass.mjs`・Cookie `sw_terms`・7 日。2026-12-05 本人「規約のページも保護者ページからだけ開けるようにして」） |
| `/kanri/`・`/yoyaku/`・`/hogosha/` | 昔のリンクから来た人 | 中身は無く、`assets/v2-move.js` が `/staff/`・`/student/?k=…`・`/family/` へ転送するだけ（2026-11-05 から） |

画面の組み立てと入口は [UX_STRUCTURE.md](UX_STRUCTURE.md)、画面の決まりは [AGENTS.md](../AGENTS.md) の「画面の大原則」、届くメールは [EMAIL_NOTIFICATIONS.md](EMAIL_NOTIFICATIONS.md)、要件は [REQUIREMENTS.md](REQUIREMENTS.md)。

## 4. MCP

MCP のサーバーは別の Worker `stepwise-mcp`（`https://stepwise-mcp.stepwise-edu.workers.dev`）。この Worker が鍵を付けて `stepwise-api` の `/v2/` を呼ぶ。

| 入口 | 使う人 | stepwise-api 側の鍵と範囲 |
|---|---|---|
| `/mcp` | 代表の ChatGPT・Codex・Claude | 読み取りは `V2_SERVICE_KEY`（`cf/v2/service.mjs` の `SERVICE_READS` だけ）。書き込みは別の鍵 `V2_SERVICE_WRITE_KEY` で `mcp/` の道だけ（`cf/v2/mcp-writes.mjs`）。範囲は vars の `V2_SERVICE_WRITE_SCOPE` |
| `/clerk/mcp` | 定時の事務員 | `V2_CLERK_KEY`。読み取りと、事務員に許した書き込み（`cf/v2/clerk.mjs`） |

MCP とは別に、代表の資金の見通し（Kura の Worker `kura`・`kura-mcp`）が、月謝の入金の見込みを読む口がある（2026-12-20）。`cf/worker/index.mjs` の `KuraEntrypoint.incomeOutlook` で、中身は `cf/v2/income.mjs`。同じ Cloudflare アカウントの service binding からしか呼べず、インターネットには出ない。鍵は無い。返すのは月・家族の名字と ID・額・支払期限・入金待ちかどうかだけで、何も書かない。この口の名前か返す形を変えるときは、Kura の `money/lib/tuition.ts` も直す。台帳は、要る表を 1 回の往復（batch・11 本）でまとめて読み、請求と同じ計算（`monthPreview` など）にはその行から答える（2026-12-27。家族 × 月の数だけ問い合わせていて、本番で 5 秒かかった）。請求の側（`billing.mjs`・`plan-calc.mjs`・`lesson-plan.mjs`・`plan-usage.mjs`・`specials.mjs`）で問い合わせの文を変えたら、`income.mjs` の `ANSWERS` の同じ文も合わせる（合わせ忘れても結果は正しいままで、遅くなる。`test/v2-income-same.test.cjs` が知らせる）。

同じ入口に、まだ終わっていない用件を読む口もある（2026-12-29。`KuraEntrypoint.openItems`、中身は `cf/v2/open-items.mjs`）。代表が見る用件は Kura の「連絡」1 か所に集める形にしたため（2026-12-29 本人「ステップワイズ管理システムは箱であって、実行機能はKura側に寄せる」）。返すのは、返していない LINE・問い合わせ・授業の連絡・送っていない下書き・5 日以内の未確定の授業・受講計画の送信と承認・キャンセル料の判断・期限を過ぎた入金・結果待ちのテスト・事務員のメモなどで、金額と連絡先は返さず、何も書かない。台帳で済めば次に読んだとき消える。形を変えるときは Kura の `task/lib/desk.ts` も直す。

ツールの一覧・鍵の替え方・確かめ方は [MCP_OPERATIONS.md](MCP_OPERATIONS.md)、事務員の仕事と線引きは [CLERK.md](CLERK.md)。

## 5. 定時の処理

`cf/wrangler.jsonc` の `triggers.crons`（時刻は UTC）。入口は `cf/worker/index.mjs` の `scheduled`。

| cron | 日本時間 | 中身 |
|---|---|---|
| `10 23 * * *` | 毎日 8:10 | `runV2Scheduled`（`cf/v2/index.mjs`）：台帳の控え → 控えの警告 → 終わった授業を実施済みに（`settlePastLessons`）→ 前日のテストの結果入力の依頼 → 送られなかったファイルの片付け → 送れなかったメール・カレンダーの送り直し |
| `0 13 * * *` | 毎日 22:00 | `runV2Nightly`：調整中・確認待ちの授業を代表のカレンダーへ写す（`cf/v2/tentative-calendar.mjs`） |
| `*/10 * * * *` | 10 分ごと | `runV2Bookings`：時刻になった公式 LINE の予約（`cf/v2/line-booking.mjs`。[LINE.md](LINE.md) 17 章）と入塾の招待の予約（`cf/v2/invite-booking.mjs`）を送り、途中で切れたカレンダーの送信を片付けて続きを送る（`resumeCalendarEffects`。カレンダーだけ。メール・LINE は送り直さない）。それより前のコードは知らない cron を朝の処理として扱うので、前の版へ戻すときは `wrangler rollback` ではなく、前のコミットを `cf:deploy` で出し直す（cron の設定も一緒に戻る） |

夜中に保護者へメールを送らないよう、朝の処理は 8:10 にしてある。日程の締め切りでの自動確定と請求の自動確定は 2026-11-24 に外した（`9fba6a7`・`e06e3ca`）。決めるのは人（[AGENTS.md](../AGENTS.md) の「授業の日程と合意の考え方」）。

## 6. 更新・デプロイ手順

関連する変更を、利用の流れを通して確かめられるまとまりにして公開する。開発中は作業ブランチで実装・レビュー・手元の確認を進め、まとまりが整ってから本番へ出す。未完成の変更を main（Pages の配信元）へ入れない。緊急の不具合直しや、単独で移行・復旧を確かめるべき台帳の変更は、公開を分ける。まとめることを理由に必要な確かめや戻す手段を省かない。

### 6-0. 検証環境（ステージング、2026-10-19）

本番とは別の、本人が自分で触って試すための場所（本人「テスト用の仕組みを整えたい。今は記録を削除できなかったりしてややこしい」）。本番の記録（同意・契約など）は消さない作りのままにし、試すのはこちらで行う。

- 住所：https://stepwise-staging.stepwise-edu.workers.dev 。入口のページに、架空の代表・新しい講師・保護者・生徒で押すだけで入れるボタンと、自分で入れるときのメールアドレス・パスワードがある。
- 仕組み：Worker `stepwise-staging`（`cf/staging/`）が画面（staff・family・student）と API（`/v2/`）を同じ場所から出す。台帳は D1 `stepwise-staging`、ファイルは R2 `stepwise-staging-files` で、本番の `stepwise-v2`・`stepwise-files` とは別。Apps Script の住所と鍵を持たせないので、メール・カレンダーは本当には送らない。定期の処理も動かさない。
- 画面の上の帯：「送ったメール」（本番なら届くメールの控え。招待などのリンクはこの検証環境の住所にして開ける）・「ログインの一覧」・「最初の状態に戻す」（記録をすべて消して架空のデータを入れ直す。数回に分けて行う）。
- 架空のデータ：`scripts/demo-seed.mjs`（手元のプレビュー `scripts/dev-v2-preview.mjs` と同じもの）を `scripts/build-staging.mjs` がメモリの台帳で作り、`cf/staging/snapshot.json`（生成物）にする。
- 公開：`.github/workflows/staging-deploy.yml`。main に入るたびに自動で出す（データはそのまま。初めてだけ架空のデータを入れる）。本番に出す前のブランチを試すときは、Actions の「Staging deploy」を Run workflow（ブランチ名・最初の状態に戻すか）。AI からは `gh workflow run staging-deploy.yml -f ref=<ブランチ> -f reset=true`。手元のパソコンからは `npm run staging:deploy`、最初の状態に戻すだけなら `npm run staging:reset`。
- GitHub の鍵（CLOUDFLARE_API_TOKEN、Cloudflare の名前は「Stepwise contract release GitHub 20261013」）：2026-10-19 に本人が Worker の編集の対象へ `stepwise-staging` を足し、期限を延ばした。この鍵はアカウント全体の workers.dev の設定を読めないので、公開は `wrangler deploy` ではなく「版を上げて切り替える」（versions upload → versions deploy）で行う。自動の公開はリポジトリの変数 `STAGING_AUTO_DEPLOY=true` のとき。
- 本番を指さないことは、公開の手順の最初に設定ファイルで確かめる（本番の台帳・ファイル置き場・Worker の名前・Apps Script の住所・定期の処理が書かれていたら止まる）。
- 架空のアカウントのパスワードは公開のリポジトリにも書いてある見本の値で、中のデータもすべて架空。だれでも開ける場所なので、本物の個人情報は入れない。

### 6-1. 手元での確かめ

- `npm run check`（構文）と、変更に関わるテスト（`node --test test/<対象>.test.cjs`）。広く触ったときは `npm test`。文書だけならリンクと記述の整合だけ。
- 画面と導線は `node scripts/dev-v2-preview.mjs`（http://localhost:8790/、架空のデータ）で、使う人の役になって通す。
- PR を出すと `.github/workflows/contract-checks.yml` が `test/v2-*.test.cjs` と、手元の D1 への `cf/migrations-v2` の適用を確かめる。
- 規約・条件書・計画書の今の版は `cf/v2/current-docs.mjs` が指す。資料・公開している規約・実際に出る書面とずれると `test/v2-current-docs.test.cjs` が落ちる（資料だけの PR は `.github/workflows/current-docs.yml`）。

### 6-2. 本番への出し方

順番は PR → 台帳 → Worker → マージ。新しい API に頼る画面より先に Worker を出す。

1. 台帳の形を変えるとき：先に控えを取る（`admin/backup/run`、または D1 の巻き戻しの時刻を控える）。`npm run cf:migrate:v2:remote` で `cf/migrations-v2` の未適用分を当てる。
2. Worker：`npm run cf:deploy`（`cf/wrangler.jsonc` の `stepwise-api`）。
3. 画面：PR を main にマージすると GitHub Pages が配る。main に入ると検証環境にも出る（6-0）。

#### 画面の置き場を Cloudflare Pages へ移す（2026-12-05 から移行中）

本人「Cloudflare への移行を進めて」。理由は、リポジトリを非公開にできるようにすること（GitHub Pages は公開リポジトリが要る）と、出すファイルを画面だけに絞ること（GitHub Pages はコードと資料も配っていた）。

- 出すもの：`scripts/build-site.mjs` が `cf/site/public/` に集める画面のファイルだけ（`SITE_DIRS`・`SITE_FILES`、`cf/site/404.html`・`_headers`）。Cloudflare Pages のプロジェクト `stepwise-site`（仮の住所 `https://stepwise-site-bf9.pages.dev`、検索には出さない）
- Workers ではなく Pages にした理由：ドメインの DNS が Cloudflare の外（dnsv.jp）にあり、外の DNS から `www` を CNAME で向けられるのは Pages だけ
- 出し方：手元は `npm run site:deploy`。main に入ったら自動で出すのは `.github/workflows/site-deploy.yml`（変数 `SITE_AUTO_DEPLOY = true` と、鍵に Pages の編集の権限が要る）
- GitHub Pages との違い：`/staff/index.html` や `/assets/line/richmenu.html` は `.html` なしの住所へ 308 で送られる（中身は同じ）。`/README.md`・`/docs/`・`/cf/` などは 404 になる
- 切り替えの順：① Pages に独自ドメイン `www.stepwise-education.jp` を足す（ダッシュボード）→ ② DNS の `www` の CNAME を `stepwise-site-bf9.pages.dev` へ → ③ 数日見てから GitHub Pages を止め、リポジトリを非公開に。`www` なしの `stepwise-education.jp` は今 GitHub の IP を向いているので、③ の前に DNS 側で `www` へ転送する設定に替える
- 切り替えが済むまでは、GitHub Pages と Cloudflare Pages の両方に同じ中身が出る
4. `gas-effects/` を変えたときは、Apps Script へ手で反映する（[gas-effects/README.md](../gas-effects/README.md)）。Git へ入れただけでは反映されない。
5. 出したあとは、変えた流れを本番で 1 回通す。メール・カレンダーが動く確かめは、【テスト】の生徒か代表あてで行い、作ったものを片付ける。

2026-10〜11-09 は、リリースごとに `.github/workflows/<名前>-release.yml` と `scripts/release-<名前>.mjs` を作り、リリース用のブランチへ依頼の JSON を push して inspect → publish → verify → pages の順に GitHub Actions から出していた（R2 の `release-backups/` に控えを取り、業務の記録が変わらないことを照合する）。今のファイルはその時の記録で、同じ版を出し直すものではない。

人にメールが届く操作を足す・変えるときは、[AGENTS.md](../AGENTS.md) の「メールの大原則：送る前に必ず確かめる」に従う。

### 6-3. 戻し方

- Worker：`npx wrangler rollback --config cf/wrangler.jsonc` で前の版へ。
- 画面：対象のコミットを revert して main へ。
- 付随処理：`gas-effects` は Apps Script の「デプロイを管理」で前のバージョンへ。
- 台帳：[RESTORE.md](RESTORE.md)。巻き戻しはその時刻より後の実際の操作も消すので、自動ではしない。本人に確かめてから行う。足した列・表は残し、コードだけ戻すのを先に考える。

## 7. 関連する資料

| 知りたいこと | 資料 |
|---|---|
| 共通の決まりと資料の案内 | [AGENTS.md](../AGENTS.md) |
| 要件 | [REQUIREMENTS.md](REQUIREMENTS.md) |
| 作り直し（v2）の設計と表 | [REBUILD_DESIGN.md](REBUILD_DESIGN.md) |
| 画面の組み立て | [UX_STRUCTURE.md](UX_STRUCTURE.md) |
| メール | [EMAIL_NOTIFICATIONS.md](EMAIL_NOTIFICATIONS.md) |
| 保護者の認証 | [PARENT_AUTH.md](PARENT_AUTH.md) |
| MCP と事務員 | [MCP_OPERATIONS.md](MCP_OPERATIONS.md)・[CLERK.md](CLERK.md) |
| 台帳を戻す | [RESTORE.md](RESTORE.md) |
| 残っている仕事 | [FUTURE_WORK.md](FUTURE_WORK.md) |
| 前の仕組みの記録 | [archive/SYSTEM_v1_2026-09.md](archive/SYSTEM_v1_2026-09.md) |
