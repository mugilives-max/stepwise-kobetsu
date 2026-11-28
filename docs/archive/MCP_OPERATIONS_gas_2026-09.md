（2026-11-28 に docs/MCP_OPERATIONS.md から移した過去の記録。今の仕組みは [MCP_OPERATIONS.md](../MCP_OPERATIONS.md) を見る）

# MCP 運用手順のうち、GAS を通していたころの部分（2026-09-08 整理）

照合基準は `stepwise-kobetsu` の `1f0f522` と、別リポジトリ `stepwise-mcp` の `c3fc9e0`。今回の整理はローカルソースと既存文書の確認であり、Cloudflare・ChatGPT・Codexの現在の認証や本番疎通を再検証したものではありません。過去の登録済み記録を現在の疎通確認に代えず、作業目的に必要な状態を確認します。

（0 章の終わりの 2 行）

- 以下の 1〜 章は今の仕組み（GAS / 今の Worker）向けの記述で、切り替え後は参考。
- **使えるようにする手順（本人の承認が要る）**：①DB2 の移行 `0021_mcp_writes.sql` → ②`stepwise-api` の deploy → ③新しい乱数を作り、`stepwise-api` に `V2_SERVICE_WRITE_KEY`、`stepwise-mcp` に `STEPWISE_V2_WRITE_KEY` を Secret で入れる（値は文書・Git・チャットに書かない）→ ④`stepwise-mcp` の deploy（ツールが出る）→ ⑤【テスト】の生徒で一回りを確かめる → ⑥`V2_SERVICE_WRITE_SCOPE=all`。止めるときは ③の Secret を消す（ツールが消え、Worker も断る）。

## 1. 構成と置き場所

```
ChatGPT(Chat/Work)  ─OAuth(パスフレーズ)─►  Cloudflare Workers "stepwise-mcp"  ─mcpKey─►  GAS(/exec)  ─►  スプレッドシート
Codex(このPC)       ─OAuth(パスフレーズ)─►  同じ Cloudflare Workers(/mcp)      ─mcpKey─►  GAS(/exec)   ※2026-09-08 にリモート版へ一本化
(予備)Codex         ─stdio────────────►  PC内の同じコード(dist/stdio.js) ─mcpKey─►  GAS(/exec)   ※config.toml にコメントアウトで残置
```

| もの | 場所 | 備考 |
|---|---|---|
| MCPサーバーのコード | `C:\Users\mugir\dev\stepwise-mcp`、GitHub private `mugilives-max/stepwise-mcp` | `src/tools.ts` ツール、`src/gas.ts` 中継・再試行、`src/stdio.ts` ローカル入口、`src/worker.ts` リモート入口、`wrangler.jsonc` 配置先 |
| リモート接続先 | `https://stepwise-mcp.stepwise-edu.workers.dev/mcp` | Worker `stepwise-mcp`、workers.devサブドメイン `stepwise-edu`、Cloudflareアカウント mugilives@gmail.com、KV binding `OAUTH_KV` |
| Cloudflare Secrets | Workerに設定 | `STEPWISE_GAS_URL`、`STEPWISE_MCP_KEY`、`MCP_LOGIN_PASSWORD`。値を文書・Git・チャット・コマンド引数に残さない |
| PC側の設定(予備のstdio用) | `C:\Users\mugir\dev\stepwise-mcp\.env`(gitignore) | `STEPWISE_GAS_URL`、`STEPWISE_MCP_KEY`、`STEPWISE_CLIENT=codex`。stdioは実行ファイルからプロジェクト直下の.envを解決するため、別の作業ディレクトリから起動できる。通常運用(リモート版)では使わない |
| GAS側 | Apps Script「ステップワイズ予約システム」のScript Properties `MCP_KEY` | `Code.gs`の `mcpEntry_`、`MCP_READ_OPS` / `MCP_WRITE_OPS`。先生用adminTokenとは独立 |
| 呼び出し記録 | 予約台帳の `mcpLog` | `time / requestId / client / op / target / params / result / ms`。requestIdは監査欄で、重複実行防止機能ではない |
| ChatGPT側の登録 | 接続設定内の「Stepwise」 | 2026-09-07にOAuthで登録した記録。設定画面の分類名や提供条件は使用中の画面で確認 |
| Codex側の登録 | `C:\Users\mugir\.codex\config.toml` の `[mcp_servers.stepwise]` | 2026-09-08 から `url = "https://stepwise-mcp.stepwise-edu.workers.dev/mcp"`(ChatGPTと同じ接続先)。認証は `codex mcp login stepwise`(OAuth、パスフレーズ)。旧stdio登録はコメントアウトで残置 |

### ChatGPTの接続・再接続

接続設定で上記 `/mcp` URLとOAuthを指定し、Stepwiseの認可画面で**MCP専用パスフレーズ**を入力します。Googleサインインではなく、先生・保護者ページのパスワードとも別です。接続先を確認し、パスフレーズをAIとの会話へ貼り付けません。

登録済みなら、まず既存Stepwiseの有効状態・認証エラーを確認します。削除して作り直すのは登録修復や再認証に必要な場合に限り、Worker障害やGASキー不一致を再登録で直そうとしません。組織の接続制限が表示される場合は、その制限に従って設定します。

### Codexの接続・再接続(リモート版、2026-09-08〜)

既存登録を重複させず、必要な項目だけ合わせます。秘密値を含まない登録形:

```toml
[mcp_servers.stepwise]
url = "https://stepwise-mcp.stepwise-edu.workers.dev/mcp"
startup_timeout_sec = 60
```

初回、または認証が切れたときは PowerShell で `codex mcp login stepwise` を実行します(Codex CLI 0.153 で確認。`codex mcp add --url` と `codex mcp login` が使える)。ブラウザに Stepwise の認可画面が開くので、**MCP専用パスフレーズ**(ChatGPT と同じもの)を本人が入力します。Codex は動的クライアント登録(DCR)で接続するため、認可画面と `mcpLog` の `client` 列には Codex 側が名乗る client_name が出ます(Worker は 2026-09-08 から OAuth の client_name を `client` として GAS に渡す)。登録の確認は `codex mcp get stepwise`、認証の解除は `codex mcp logout stepwise`。

利点: コード変更の反映が `npx wrangler deploy` の1系統だけになり、PC の `.env` と `dist` に依存しません。欠点: Worker か Cloudflare が止まると Codex からも読めません。その場合は `config.toml` にコメントアウトで残してある stdio 登録に戻し(`npm run build` 済みの `dist/stdio.js` と `.env` が必要)、Codex を再起動します。

(参考・予備)stdio 登録形:

```toml
[mcp_servers.stepwise]
command = "node"
args = ["C:/Users/mugir/dev/stepwise-mcp/dist/stdio.js"]
```

stdio は `.env` をプロセス開始時に読みます。`dist` や .env 変更後は Codex を再起動して読み直します。stdio に別の OAuth ログインはありませんが、PC アカウントと .env へのアクセスが信頼境界です。

## 3. 緊急停止と再開

| 目的 | 手順と影響 |
|---|---|
| **MCPのデータアクセスを全部止める** | Apps Scriptエディタで `mcpDisable` を実行し、Script Propertiesの `MCP_KEY` を削除。ChatGPT・CodexのMCPリクエストを拒否する。管理画面・生徒/保護者ページの認証は変えない。OAuth認可そのものを削除する操作ではない |
| **登録だけ止める(閲覧は残す)** | エディタで `mcpRestrictWritesToTest` を実行(`MCP_WRITE_SCOPE=test`)。実生徒・先生の休みへの登録が `scope` エラーで拒否される。戻すのは `mcpEnableWrites` |
| 再開する / キーを交換する | `mcpRotateKey` を実行し、新キーをPC.envの `STEPWISE_MCP_KEY` とWorker Secretの同名項目へ設定。キーは実行ログに表示されるので公開ログ等へ転記しない。旧キーは即無効で、設定途中はMCPが使えない。PC側プロセスを再起動し、両経路で必要最小限の読み取りを確認 |
| このChatGPTの登録だけを止める | ChatGPT側でStepwiseを無効化・削除。他の接続元や発行済みOAuth認可のサーバー側失効は保証しない |
| リモートMCPを止め、stdioを残す | Cloudflare側で当該Workerの公開入口を停止し、`/mcp`からデータを取得できないことを確認。既存OAuth認可を消したことにはならない |
| MCPログイン用パスフレーズ変更 | `npx wrangler secret put MCP_LOGIN_PASSWORD` の秘密入力を使う。12文字以上。新規認可は新しい値を要求するが、既存認可は別途扱う |

**パスフレーズ変更だけでは既存接続を失効できません。** access tokenは8時間ですが、refresh tokenで更新されます。「8時間待てば新パスフレーズが必要になる」という旧説明は使用しません。

**認可を 1 つずつ取り消す（2026-11-27）**：`stepwise-mcp` のフォルダで `node scripts/grants.mjs list`（認可の ID・接続元の名前・許可した日時・token の数。秘密の中身は出さない）→ 止めたい接続の ID を確かめて `node scripts/grants.mjs revoke <ID>`。ライブラリの revokeGrant と同じく、その認可の token をすべて消してから認可を消す（クライアントの登録は消さない）。取り消された接続元は次の呼び出しから 401 になり、パスフレーズでつなぎ直すまで使えない。wrangler にログイン済みの PC で行う。漏えいのときは、パスフレーズ（`MCP_LOGIN_PASSWORD`）を替えてから、全部の認可を list で見て 1 つずつ取り消す（替える前に取り消すと、漏れたパスフレーズでつなぎ直される）。

漏えい等で既存認可も止める必要がある場合は、まずWorkerの鍵（`STEPWISE_V2_KEY` など）の無効化またはWorker入口停止でアクセスを遮断します。再開前に対象認可・トークンの失効を確認し、キーやパスフレーズの交換だけで解決したと扱いません。OAuth用KVにはクライアント登録等も入るため、原因確認なしに全件削除する手順にはしません。

GASのキー認証失敗は共通キャッシュで数え、20回以上で一時拒否します。失敗記録のTTLは600秒です。誤ったキーを繰り返し試さず、設定を確認して再試行します。

## 4. よくある作業(PowerShell、`cd C:\Users\mugir\dev\stepwise-mcp` してから)

目的別のコマンドです。上から全部実行するチェックリストではありません。作業前に `git status` で未完了変更を確認し、同じファイルを他のAIと同時編集しません。

| 目的 | コマンド | 注意点 |
|---|---|---|
| Cloudflareログイン先確認 | `npx wrangler whoami` | 想定アカウント・配置先と照合 |
| Cloudflare再ログイン | `npx wrangler login` | 認証が切れたときに本人がブラウザで認証 |
| Secret項目確認 | `npx wrangler secret list` | 名前だけで値の一致は確認できない |
| 専用パスフレーズ変更 | `npx wrangler secret put MCP_LOGIN_PASSWORD` | 3章の既存認可への影響を確認 |
| 予備stdio用コード生成 | `npm run build` | 通常運用(リモート版)では不要。stdioに戻すときだけ。`dist`更新後はプロセス再起動 |
| Workers再配置 | `npx wrangler deploy` | 本番変更。5章の検証と対象確認後に実行 |
| 本番ログ参照 | `npx wrangler tail` | 必要な期間だけ実行しCtrl+Cで終了。ログを公開文書や会話へそのまま貼らない |

既存テストには本番接続設定を使うものがあります。ドキュメント変更だけなら実行しません。実行前にソース・接続先・出力対象を確認します。

| テスト | 確認できること | 実行時の影響・限界 |
|---|---|---|
| `node --test test/v2-tools.test.mjs` | 応答の組み立てと `scrub`（`npm run build` のあと） | ネットワークなし |
| `node test/oauth-flow.mjs` | OAuthメタデータ・動的登録・認可画面・拒否。PASS指定時は認可後の呼び出しも実行 | BASEの既定はlocalhost。PASSが空でもクライアント登録と誤パスフレーズ1回を実行し、KVや失敗回数を変更する。本番へ単なる読み取り疎通として繰り返さない |

本番OAuth試験が必要な場合は `BASE`を対象のWorker originへ設定し、既存の `PASS`環境変数を意図せず引き継いでいないことを確認します。パスフレーズを使う試験は秘密値を安全に入力できる環境で行い、認可コードを含む出力や生徒データを外部へ貼り付けません。全体データが不要なら既存スクリプトを一括実行せず、対象を絞った読み取りや `mcpPing`で確認します。

## 6. トラブルシューティング

| 症状 | 確認と対応 |
|---|---|
| ChatGPTで認証・接続失敗 | Workerの `/`に説明ページが出るか、`/mcp`が未認証を拒否するか確認。入口が動くことだけではGAS疎通は確認できない。Worker、OAuth、GASキーのどこで失敗したかを調べ、登録修復が必要と分かってから再接続 |
| パスフレーズ違い・試行制限 | WorkerはIP単位の失敗10回、失敗記録TTL600秒。繰り返し試さず、必要なら3章で変更。12文字未満のSecretでは設定エラー |
| ツールが要確認（`needsConfirm`・`needForce`）を返す | 先生の休み・生徒の授業できない時間と重なっている。先生が承知なら `force=true` で再実行 |
| 遅い・通信失敗 | 中継は1試行25秒、例外時に1.5秒待って1回再試行。起動待ち・Spreadsheet・ScriptLock待ち等を切り分ける。正常なJSONの業務エラーは自動再試行しない。更新ツールへこの再送を流用しない |
| Codexで接続できない | まず `codex mcp get stepwise` で `url` が上記 `/mcp` か確認し、`codex mcp login stepwise` で再認証。Workerの `/` と `/mcp`(未認証で401)の応答も確認。予備のstdioに戻す場合は Node、生成済みdist/stdio.js、プロジェクト直下.envの存在・項目を確認し、ビルド後に再起動。.envの値を丸ごと出力しない |
| パスフレーズ変更後も接続可能 | refresh tokenで更新され得るため想定内。強制切断が目的なら3章の停止・認可失効を確認 |
| deployでsubdomain設定を要求 | whoamiとwrangler.jsoncが既存アカウント・Workerを指すか確認。新規作成が意図された作業と確認してから画面に沿って設定 |

## 7. 費用・上限

Workers、KV、GAS、接続元アプリの料金・上限は契約・アカウント種別・提供条件で変わります。初期文書の「追加費用0円」「規模的に超えない」「固定の無料枠・メール通数」を現在の保証に使いません。利用増加や配置変更時は、対象アカウントの請求設定・使用量・適用上限を確認してください。

現行コードの指定はGAS中継1試行25秒・例外時1回再試行、OAuth access token 8時間です。サービス側のCPU・実行時間・メール・KV上限とは区別します。現在MCPはメールを送る業務更新を公開していませんが、閲覧・ログ・OAuth登録でもリクエストや保存の使用量は増えます。
