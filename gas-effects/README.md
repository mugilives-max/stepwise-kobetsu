# gas-effects — v2 の送信だけをする独立 Apps Script

Apps Script のプロジェクト `stepwise-effects`。Worker `stepwise-api` に頼まれて、メールを送り、塾の Google カレンダー（Meet つき）に予定を入れ・直し・消す。週に 1 回、台帳の控えをドライブへ置く。シートは使わない。

2026-11-05 に Worker の頼み先をこのスクリプトへ差し替えた（`fe7459a`。`cf/wrangler.jsonc` の `vars` の `GAS_URL` がこのウェブアプリの URL）。前の Apps Script（`gas/`）は 2026-11-27 に外した。差し替えと、書面の添付を前の Apps Script に入れた手順（済み）は [docs/archive/gas-effects_README_2026-11.md](../docs/archive/gas-effects_README_2026-11.md)。

- `Code.gs`：送信（`doPost`。頼まれる形は `cf/v2/effects.mjs` の `deliverEffects` と同じ）と、週 1 回の控え（`setupBackup`・`weeklyBackup`）。同じ送信 ID は 2 度送らない（`deliverOnce_`）。
- `appsscript.json`：Calendar の高度なサービス、要る権限（カレンダー・ドライブ・メール・外への接続・トリガー）、ウェブアプリの公開の形（実行するユーザー「自分」、アクセス「全員」）。
- 設定は Script Properties だけ：`WORKER_SYNC_KEY`（Worker の Secret `SYNC_KEY` と同じ値。24 文字以上。合うときだけ動く）、`CALENDAR_SYNC`（`off` でカレンダーに触らずメールだけ。無ければ on）。値はチャットや文書に書かない。

## 直したものを Apps Script へ入れる

Git に push しても Apps Script には入らない。本人が Google にログインして入れる（AGENTS.md）。

1. https://script.google.com/home で `stepwise-effects` を開く。
2. `Code.gs` と `appsscript.json` の中身を、このフォルダのものに置き換えて保存する（エディタで appsscript.json を出すのは「プロジェクトの設定」→「appsscript.json をエディタで表示」）。
3. 「デプロイ」→「デプロイを管理」→ 今のウェブアプリの鉛筆（編集）→「バージョン」で「新バージョン」→「デプロイ」。**「新しいデプロイ」にしない**（URL が変わり、Worker の `GAS_URL` を直すことになる）。
4. 権限が増えたときは、確認の画面で許可する。
5. スタッフの画面の 設定 → 送信履歴と控え → 「テスト送信」で、代表あてに 1 通届くことを確かめる。カレンダーを直したときは、オンラインの授業を 1 つ確定して Meet つきで入ることも確かめる。

URL を変えたときだけ、`cf/wrangler.jsonc` の `vars` の `GAS_URL` を書き換えて、PR → Worker → マージの順でリリースする。`GAS_URL` は秘密ではないので `vars` に置く（`wrangler secret put` は使わない。同じ名前の Secret は作れず、次のデプロイで `vars` に戻る）。

## 週 1 回の控えをドライブへ置く（2026-11-05）

`weeklyBackup` が毎週日曜の 4 時台に動き、Worker の `backup/drive` から全表（秘密を外したもの）とファイルを受け取り、ドライブ `Kura/塾/バックアップ` の `台帳/<日付>.json` と `ファイル/<生徒名>/<id>_<名前>` に置く。ファイルは前に置いたものを飛ばし、1 回 5 分を超えた分は次の回に回す。

フォルダの名前は Worker が決めて渡す（`cf/v2/backup.mjs` の `driveFolders`）：生徒のもの（成績票・条件書・計画書・学校の書類）はその生徒の名前。家族あての請求書・領収書は、生徒が 1 人の家ならその生徒、きょうだいがいる家は `<家族の名前>（家族）`。どちらにも結びつかないものは `その他`。前に置いたかどうかは `ファイル` の直下と 1 段下のフォルダを id で探すので、フォルダをまたいで動かしても置き直さない（2026-12-09）。

- 始めるとき・トリガーが消えたとき：エディタで関数 `setupBackup` を 1 回実行して権限に同意する（トリガーを作り直し、その場で 1 回取る）。ウェブアプリのデプロイはそのままでよい。
- 止まったら：9 日あくと Worker が代表にメールで知らせる（`cf/v2/backup.mjs` の `backupAlerts`）。状態は 設定 → 送信履歴と控え。
- 控えから戻すとき：[docs/RESTORE.md](../docs/RESTORE.md)。

## 戻すとき

- Apps Script：「デプロイを管理」で今のデプロイを編集し、前のバージョンを選んでデプロイする（URL は変わらない）。
- Worker：`GAS_URL` を変えていたら、前の URL に戻してリリースする。急ぐときは `npx wrangler rollback --config cf/wrangler.jsonc` で Worker を前の版へ。
- 送れなかった送信は、管理画面の 設定 → 送信履歴と控え で送り直す（毎日の定時の処理も、未送信と確かめられたものを 3 回まで送り直す）。
