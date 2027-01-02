# MCP（ChatGPT / Claude / Codex 連携）運用手順

最終整理: 2026-11-28。**MCP の接続・ツール・鍵・停止・再配置・トラブル対応はこのファイルが正本。** 設計の経緯と前の候補は [MCP_DESIGN.md](archive/MCP_DESIGN.md)、全体構成は [SYSTEM.md](SYSTEM.md)、事務員（AI）の仕事は [CLERK.md](CLERK.md)、未完了の作業は Kura の目標 `stepwise-system-backlog`。

照合したのは `stepwise-kobetsu` の `f147664` と、別リポジトリ `stepwise-mcp` の `c43ee9e`（origin/main）。コードと文書の照合で、Cloudflare・ChatGPT・Claude・Codex の今の認証や本番の疎通は確かめていない。

GAS を通していたころ（2026-09〜10）の構成・停止・トラブル対応は [archive/MCP_OPERATIONS_gas_2026-09.md](archive/MCP_OPERATIONS_gas_2026-09.md)。MCP 側の GAS 向けのツールとコードは 2026-11-04 に除いた。

## 1. 構成と置き場所

```
ChatGPT / Claude / Codex ─OAuth(パスフレーズ)─► Workers "stepwise-mcp" /mcp       ─読み取りの鍵・書き込みの鍵─► Workers "stepwise-api" /v2/… ─► D1 stepwise-v2
claude.ai の定時の事務員 ─OAuth(パスフレーズ)─► Workers "stepwise-mcp" /clerk/mcp ─読み取りの鍵・事務員の鍵───► 同じ
```

業務の決まり（範囲・重なり・メール・確認値）はすべて Worker `stepwise-api`（`cf/v2/`）に置く。`stepwise-mcp` は認証と中継だけ。

| もの | 場所 | 備考 |
|---|---|---|
| MCP サーバーのコード | `C:\Users\mugir\dev\stepwise-mcp`、GitHub private `mugilives-max/stepwise-mcp` | `src/worker.ts` リモートの入口（OAuth・`/mcp`・`/clerk/mcp`）、`src/toolsV2.ts` 閲覧、`src/toolsV2Write.ts` 書き込み（`CLERK_WRITE_TOOLS`）、`src/toolsClerk.ts` 事務員の道具（実行記録・提出箱・ファイル・テスト）、`src/v2.ts` Worker への中継、`src/config.ts` 手元の設定と `scrub`、`src/stdio.ts` 手元の予備の入口 |
| リモートの入口 | `https://stepwise-mcp.stepwise-edu.workers.dev/mcp`（代表の席）と `/clerk/mcp`（事務員） | Worker `stepwise-mcp`、KV binding `OAUTH_KV`（認可） |
| `stepwise-mcp` の設定 | Cloudflare の Worker の Secret | `STEPWISE_API_URL`、`STEPWISE_V2_KEY`（読み取り）、`STEPWISE_V2_WRITE_KEY`（書き込み）、`STEPWISE_V2_CLERK_KEY`（事務員）、`MCP_LOGIN_PASSWORD`。`wrangler.jsonc` には書かない（今の `wrangler.jsonc` のコメントは前の GAS の名前のまま） |
| `stepwise-api` の鍵 | Worker の Secret（`cf/wrangler.jsonc` の Worker） | `V2_SERVICE_KEY`・`V2_SERVICE_WRITE_KEY`・`V2_CLERK_KEY`。範囲は `vars` の `V2_SERVICE_WRITE_SCOPE`（今は `all`） |
| 手元の予備（stdio） | `stepwise-mcp\.env`（gitignore）→ `dist/stdio.js` | `STEPWISE_API_URL`・`STEPWISE_V2_KEY`・`STEPWISE_V2_WRITE_KEY`（任意）・`STEPWISE_CLIENT`。閲覧と書き込みのツールだけで、事務員の道具（`toolsClerk.ts`）は出ない。ふだんは使わない |
| 書き込みの記録 | D1 `stepwise-v2` の `mcpRequests`・`mcpRequestItems`（依頼）、`lessonNotices`（送ったお知らせ）、`clerkNotes`（事務員の実行記録とお願い） | メールは送信の控え（effects）に入る |
| ChatGPT・Claude の登録 | 各アプリのコネクタ | claude.ai は全体用「Stepwise」（`/mcp`）と事務員用「Stepwise 事務員」（`/clerk/mcp`）の 2 つ |
| Codex の登録 | `C:\Users\mugir\.codex\config.toml` の `[mcp_servers.stepwise]` | `url = "https://stepwise-mcp.stepwise-edu.workers.dev/mcp"`。stdio の登録はコメントで残す |

### 3 つの鍵

| 鍵 | `stepwise-api` / `stepwise-mcp` の Secret | Worker で通る道 | 使う入口 |
|---|---|---|---|
| 読み取り | `V2_SERVICE_KEY` / `STEPWISE_V2_KEY` | `cf/v2/service.mjs` の `SERVICE_READS`（読むだけ） | `/mcp` と `/clerk/mcp` の閲覧のツール |
| 書き込み | `V2_SERVICE_WRITE_KEY` / `STEPWISE_V2_WRITE_KEY` | `mcp/` の道すべて（`cf/v2/index.mjs` の `MCP_WRITES`） | `/mcp`（あるときだけ書き込みと事務員の道具を出す） |
| 事務員 | `V2_CLERK_KEY` / `STEPWISE_V2_CLERK_KEY` | `cf/v2/service.mjs` の `CLERK_WRITES` だけ | `/clerk/mcp`（無ければ入口を閉じる） |

- 3 つとも別の値にする。同じ値は Worker も MCP も断る。値は 32 文字以上の乱数で、Secret にだけ置く（文書・Git・チャット・コマンド引数に書かない）。
- 鍵が合えば、Worker は代表のスタッフとして通す。どの鍵でも、ほかの道は `service`（403）で断る。
- 範囲：`V2_SERVICE_WRITE_SCOPE` が `all` でなければ、書き込みと事務員の鍵はテスト用の生徒（testOnly か名字が【テスト】）だけ。2026-10-13 から `all`（本人の承認）。
- 返さないもの：メール・電話・専用リンク（名前が Link で終わる項目すべて）・Meet の URL・鍵（`src/config.ts` の `scrub`）。

### ChatGPT・Claude の接続・再接続

コネクタの設定で `/mcp`（事務員用は `/clerk/mcp`）の URL と OAuth を指定し、Stepwise の認可画面で **MCP 専用パスフレーズ**（`MCP_LOGIN_PASSWORD`）を本人が入れる。Google のサインインとも、先生・保護者のパスワードとも別。パスフレーズを会話に貼らない。

- 認可は 1 年で切れる（`refreshTokenTTL`、2026-11-28 `c43ee9e`。前は既定の 30 日で、月に 1 度定時の実行が止まった）。access token は 8 時間で、refresh token で入れ替わる。
- 同じ接続元で別の入口にサインインしても、前の認可は消さない（`revokeExistingGrants: false`、同じ日）。前は claude.ai の 2 つのコネクタの片方でサインインすると、もう片方の定時の実行が「サインインが必要」で止まっていた。
- 会話には代表の席の「Stepwise」（`/mcp`）をつなぐ。「Stepwise 事務員」だけでは、確定・送るなどの道具は出ない（[CLERK.md](CLERK.md) 3-2-1）。

### Codex の接続・再接続

```toml
[mcp_servers.stepwise]
url = "https://stepwise-mcp.stepwise-edu.workers.dev/mcp"
startup_timeout_sec = 60
```

初回か認証が切れたときは PowerShell で `codex mcp login stepwise`。ブラウザの認可画面でパスフレーズを本人が入れる。確かめは `codex mcp get stepwise`、解除は `codex mcp logout stepwise`。

Worker か Cloudflare が止まったときだけ、`config.toml` にコメントで残した stdio の登録に戻す（`npm run build` 済みの `dist/stdio.js` と `.env` が要る）。stdio は `.env` を起動時に読むので、変えたら Codex を再起動する。stdio の信頼境界は PC のアカウントと `.env`。

## 2. いま使える機能

`stepwise-mcp` origin/main の一覧。足したり外したりしたら、この表を直す。

### 2-1. 閲覧（11 こ。`src/toolsV2.ts`。`/mcp` と `/clerk/mcp`）

| ツール | Worker の道 | 返すもの |
|---|---|---|
| `find_student` | `students/list` | 名前で生徒を探す |
| `get_schedule` | `schedule/staff/range` | 授業・連絡・共有予定・先生の休み・面談。`version` と連絡の `id` も |
| `get_student` | `students/hub` | 1 人の生徒のこと（予定・記録・成績・計画・`profile`・`meetingLog` など） |
| `get_pending_actions` | `home/today`・`monthly/overview` | 対応すること。最初の `alerts` はアラート（未公開・重複）。給与は見せない |
| `get_billing_summary` | `billing/month`・`billing/fees/list` | 月の請求とキャンセル料 |
| `get_failed_effects` | `admin/effects/list` | 直近 30 日の送れなかったメール・カレンダー（何の送信か・いつ・理由・送り直せるか）。宛先と本文は返さない。送り直すのは管理画面（2026-11-28） |
| `get_plan_usage` | `plans/usage` | 月・科目×種類ごとの受講計画の回数と、入っている授業の数・差 |
| `get_month_plan` | `students/plan` | 1 人の月の科目×種類ごとの予定・実施済み・確定・合意待ちと単価、計画書ごとの状態・回数、見込み額、計画書に入らない授業 |
| `get_pending_tests` | `grades/overview` | 終わって 60 日以内で結果が入っていないテスト |
| `get_consents` | `admin/consents/list` | 家族ごとの共通規約の同意と、生徒ごとの個別受講条件書が 無い・お願い中・同意済み のどれか（版・日時・方法）。生徒を省くと全家族。連絡先と書面の本文は返さない（2026-12-06。`cf/v2/service-reads.mjs`） |
| `list_sent_notices` | `admin/notices/sent` | 保護者に送ったメールと LINE の記録（送信の控え）：いつ・誰に（契約者の名前）・何の種類・成否。期間（既定 14 日、長くて 92 日）と生徒で絞る。宛先のアドレスと本文は返さない（2026-12-06） |

### 2-2. 書き込み（24 こ。`src/toolsV2Write.ts`。書き込みの鍵があるときだけ `/mcp` に出る）

予定の保存と、選んだ授業だけのお知らせを分ける（2026-10-13〜。きっかけは体験授業の登録で別の生徒を選び、その場でメールが届いたこと）。Worker のコードは `cf/v2/mcp-writes.mjs` ほか、テストは `test/v2-mcp-writes.test.cjs`。

| ツール | Worker の道 | すること | メール |
|---|---|---|---|
| `save_lessons` | `mcp/lessons/save` | 授業をまとめて**下書き（held）**で保存。`dry_run` で判定だけ。`request_id` で冪等（同じ ID の再実行・並行・応答の消失で増えない。違う内容で同じ ID は断る） | 0 |
| `get_lessons` | `mcp/lessons/get` | ID で読み戻す（状態・版・お知らせの履歴） | 0 |
| `fix_unsent_lesson` | `mcp/lessons/fix` | 未送信の授業だけ直す（生徒の付け替えも）。版が合うときだけ | 0 |
| `preview_lesson_notice` | `mcp/notices/preview` | 選んだ授業 ID だけについて、生徒・宛先（伏せ字）・本文・通数・状態の変わり方と確認値（confirm）。対象の生徒と違う授業・送ったあとの授業・重複は断る | 0 |
| `send_lesson_notice` | `mcp/notices/send` | confirm が今の状態と合うときだけ、選んだ授業（下書き・調整中）の**確認をお願いする**（確認待ち。締め切りを 1 つにそろえ、保護者に生徒ごと 1 通。近い授業は締め切りなし。LINE に貼る文 `lineText`）。体験はメールなしで確定（カレンダー）。同じ requestId は二重に送らない | 生徒ごと 1 |
| `reschedule_lesson` | `mcp/lessons/reschedule` | 授業の変更（日時・長さ・科目・種類・形式・担当）。下書きは黙って直す。送ったあとの授業は dry_run の confirm が要る。確認待ちは日時を変えると調整中に戻る | 確定した授業の日時が変わるときだけ 1 通 |
| `reschedule_lessons` | `mcp/lessons/rescheduleMany` | **同じ家族の授業の日時をまとめて変える**（2026-12-09。同じ日の 2 コマを 1 件ずつ動かすと保護者に 2 通届いたため）。変えるのは日付・開始・長さだけ（最大 20 件）。授業ごとの決まりは `reschedule_lesson` と同じ（確認待ちは調整中に戻る・前日 23 時を過ぎた確定の授業は断る・取消料は付かない）。dry_run で届け先と届く文を返す | 確定した授業の日時が変わるとき、家族に 1 通（動かした授業を全部並べる） |
| `create_trial_student` | `mcp/trials/create` | 入塾前の生徒の登録。専用リンクは作らない（`off.` の使えない鍵。管理画面の「専用リンクを作り直す」で使えるようになる）。同じ名前の入塾前の生徒がいれば止める | 0 |
| `get_write_request` | `mcp/requests/get` | requestId の結果と、送ったメールの今の状態（sent / pending / failed） | 0 |
| `add_student_event` | `mcp/events/add` | 生徒のテスト・行事・授業ができない日の登録。同じ期間に同じ種類があれば止める（別の予定なら `allow_overlap`）。直す・消すのは管理画面 | 0 |
| `save_test_session` | `mcp/tests/sessions/save` | 何人もが受けるテスト（北辰テスト・英検など）を 1 回だけ登録・直す。受ける生徒それぞれの予定に入り、代表のカレンダーには 1 つの予定。`students` を渡すとその顔ぶれにそろえる（結果が入った生徒は外せない）。2026-11-27 | 0 |
| `save_school_events` | `mcp/schools/events/save` | 学校の行事・長期休み（冬休み・終業式・公立入試など）を学校と学年に登録・直す。学校 × 行事をまとめて入れられ、もうあるものは飛ばす。当てはまる生徒の予定に自動で出る。消すのは管理画面（室長業務 → 学校の行事）。2026-12-21 | 0 |
| `show_lessons` | `mcp/lessons/show` | 選んだ下書きを**調整中**にする。保護者・生徒のページに「調整中」で出るが、締め切りもメールもない。入塾前の生徒も同じ | 0 |
| `unsend_lessons` | `mcp/lessons/unsend` | 選んだ調整中・確認待ちを**下書きに戻す** | 0 |
| `rest_lesson` | `mcp/lessons/rest` | お休みにする。dry_run の confirm が要る。確定した授業はカレンダーから消す。前日 23 時を過ぎた確定の授業は断る（取消料の判断は管理画面） | 0 |
| `void_lesson` | `mcp/lessons/void` | **登録の取り消し**（2026-12-05）。お休みとは別に、登録そのものを無かったことにする。調整中・確認待ち・確定に加えて、時刻が過ぎて実施済みになった授業も。請求・受講計画の回数・給与・塾のカレンダー・保護者と生徒のページから外れる。取消料はかからない。行は残り、管理画面の「登録に戻す」で戻せる（承認をお願いしていない調整中の取り消しは、予定表にも出ない。戻すときは入れ直す）。dry_run の confirm が要る。請求書・給与の明細に入った授業、記録を公開した授業は理由つきで断る | 0 |
| `add_teacher_off` | `mcp/teacherOff/add` | 先生の休み（1 人か教室全体、31 日まで）。重なる授業は見せるだけ | 0 |
| `resolve_contact` | `mcp/contacts/resolve` | 生徒・保護者からの連絡を済みにする。授業は変えない | 0 |
| `record_exam` | `mcp/exams/save` | 試験と科目ごとの点数の登録・更新。保護者・生徒のページに出る。成績票の添付と試験の削除は管理画面 | 0 |
| `decide_lessons` | `mcp/lessons/decide` | 選んだ授業（1 人の生徒の下書き・調整中・確認待ち）を**確定**する。合意の記録 `agreement` を残し、塾の Google カレンダーに入れる。dry_run の confirm が要る。受講計画の外の追加料金が付く授業（overPlan）は `force` も。2026-11-27 | 0 |
| `set_schedule_note` | `mcp/students/scheduleNote` | 生徒の「日程の条件」を全文で置き換える（塾の画面だけ） | 0 |
| `add_meeting` | `mcp/meetings/create` | 面談の登録（生徒の家族か、登録していない人）。塾の Google カレンダーに入り、家族の面談は保護者ページと生徒ページの予定にも出る（日時・形式・Meet だけ。題名は出ない） | 0 |
| `set_student_profile` | `mcp/students/profile` | 生徒のこと（部活・やりたいこと・その他）を全文で置き換える（教室管理者と担当の講師） | 0 |
| `set_school_goal` | `mcp/students/goals` | 志望校を足す・直す・前の志望にする。消すのは管理画面 | 0 |
| `write_meeting_record` | `mcp/meetings/record` | 面談の記録を全文で書く（予定の面談につけるか、電話・立ち話などを日付と家族で足す）。教室管理者だけが見る | 0 |
| `draft_month_plan` | `mcp/plans/draft` | 1 か月の受講計画の**下書き**。保護者には見えない。単価は Worker が決める（合意済みの特別単価 → 個別受講条件書 → 基本単価を按分）。ある下書きを直す `update` は書き込みの鍵だけ。過ぎた月は作らない。送るのは管理画面 | 0 |
| `record_plan_consent` | `mcp/plans/consent` | LINE・電話・対面で保護者がくれた受講計画書の**承諾を記録**する（管理画面の「承諾を記録」と同じ）。dry_run で承認になる行・合計と、控えのメールの宛先（伏せ字）・本文を見せ、その confirm が要る | 1（控え） |
| `record_bank_credits` | `mcp/bank/credits` | 塾の口座の入金（Moneytree の明細のとおり、日付・金額・摘要・口座）を渡す。Stepwise が AI なしで、まだ入金済みでない請求と突き合わせ、合ったものだけ「入金の確認」の候補に置く。ぴったり合うものは次の朝 8:10 に Worker が入金済みにし（2026-12-26）、ほかは代表が請求の画面で押す。外を読む役が毎朝使う（2026-12-04。docs/REBUILD_DESIGN.md「入金の候補」） | 0 |
| `record_invoice_paid` | `mcp/billing/paid` | 確定した月の請求を**入金済み**にする（管理画面の「入金を記録」と同じ。2026-12-25 本人「mcpでこれも登録できるようにしたいな」）。先生が入金を確かめたと言ったあとだけ。口座に入った日と金額が要り、金額が請求と違えば断る。dry_run で請求・入金日・LINE の届け先と文を見せ、その confirm が要る。戻すのは管理画面。コードは `cf/v2/mcp-billing.mjs` | 0（LINE でつながった家族に 1） |
| `fix_invoice_paid_date` | `mcp/billing/paidDate` | 入金済みの請求の**入金日だけ**を直す（2026-12-26）。領収書を作り直す。dry_run で前と後の日付を見せ、その confirm が要る | 0 |
| `set_guardian_email` | `mcp/families/email` | 保護者のメールアドレスを**登録するだけ**。メールは出ない（2026-12-25 本人「登録=送信のシステムがおかしい」）。保護者ページに登録する前の家族だけ。前に渡した QR・リンクは使えるまま（別のアドレスへ送ったリンクは無効）。画面では入塾の手続きの「保護者のメール」 | 0 |
| `send_enrollment_invite` | `mcp/enrollment/invite` | 作ってある入塾の案内（申込み待ち）を保護者の**メール**へ送る（2026-12-25 本人「2つとも作って」）。受講条件は変えない。登録済みのアドレスにだけ送り、リンクを作り直す（前の QR・リンクは無効）。`email` を渡すと宛先の照合に使い、登録と違えば止まる。リンクは会話に返さない。`send_at`（日本時間・10 分きざみ・14 日先まで）を付けると、その時刻に送る予約になる。条件を決める・変えるのは管理画面。コードは `cf/v2/mcp-invites.mjs` | 1 |
| `cancel_enrollment_invite` | `mcp/enrollment/unbook` | 招待の予約を取り消す。何も送らない | 0 |
| `decline_trial` | `mcp/trials/decline` | 入塾前の生徒を「入塾見送り」にする（案内・QR も使えなくなる）。`undo` で入塾前に戻す。何も送らない | 0 |
| `send_staff_line_invite` | `mcp/staff/line-invite` | 登録済みの講師に、公式 LINE の友だち追加のリンクと合言葉を**メール**で送る（管理画面の「LINE の案内をメールで送る」と同じ。[LINE.md](LINE.md) 13 章）。代表との会話だけ。合言葉は会話に返さない | 1 |
| `send_student_line` | `mcp/line/students` | LINE でつながった生徒本人に、まだ伝えていない授業の決定・変更・取りやめを 1 通で知らせる（ホームの「生徒への知らせ」と同じ。[LINE.md](LINE.md) 15 章）。代表との会話だけ。生徒を省いた dry_run は一覧。confirm が要る。保護者には届かない | LINE 1 |
| `edit_plan_draft` | `mcp/plans/edit` | 受講計画の**下書き**の保護者への説明（お知らせの【備考】・書面の「授業の内容」）と回数を直す、または下書きを消す。お知らせ済み・承認済みは断る。dry_run で前後を見せる（2026-12-01） | 0 |
| `send_month_plan` | `mcp/plans/send` | 選んだ下書きを保護者に**送る**（管理画面の「お知らせする」と同じ。家族に 1 通、LINE でつながっていれば LINE）。dry_run で届け先・届く文・選んでいない下書きを見せ、その confirm が要る（2026-12-01） | 1 |

**講師の給与（2026-12-25 本人「給与の確定まで会話でできる形で作って」。2026-12-25 に本番へ出した。`set_meeting_rate` と、勤務実績の保存が書けているのに conflict を返す不具合の直しは、まだ本番に出していない）**。それまでの「給与は見せない」を、代表との会話の鍵に限って変えた。コードは `cf/v2/mcp-payroll.mjs`、テストは `test/v2-mcp-payroll.test.cjs`。

| ツール | Worker の道 | 渡すもの（Worker での名前） | すること | メール |
|---|---|---|---|---|
| `get_payroll` | `mcp/payroll/month` | `month`（省くと先月）・`staffId`（省くと全員） | 勤務実績・時給・見込み額・足りない設定（`issues`）か、確定した明細。`suggested` は実績をまだ記録していない日の、予定から作った区間 | 0 |
| `save_work_day` | `mcp/payroll/workday` | `staffId`・`date`・`intervals`（`start`・`end`・`kind`・`label`）・`reason`・`note` | 1 日分の勤務実績を記録し、代表の確認まで済ませる。`kind` は `lesson` 授業・`observe` 見学研修・`prep` 準備記録・`other` 事務・`meeting` 面談・`break` 休憩。その日は区間だけで数えるので、準備・記録も入れる | 0 |
| `set_meeting_rate` | `mcp/payroll/meeting-rate` | `staffId`・`startsOn`（いつの月から）・`meetingHourly` | 面談の時給を決める。授業の時給は雇用契約書で決まるので変えない。確定した月からは変えられない。講師への書面の知らせ（雇用契約書 第6条）は別にする | 0 |
| `confirm_payroll` | `mcp/payroll/confirm` | `staffId`・`month` | 給与を確定する。`issues` が残っていれば `confirm` を返さない。取り消しは管理画面 | **講師に 1 通** |
| `record_payroll_paid` | `mcp/payroll/paid` | `staffId`・`month`・`paidOn`（省くと今日） | 振り込んだ日の記録。お金は動かない | 0 |

- 書き込む 4 つは `dryRun: true` で見せ、返った `confirm` と `requestId` を付けて実行する。見せたあとに中身が変われば `needConfirm` で止まる。
- 使えるのは書き込みの鍵だけ（読むだけの `get_payroll` も）。読み取りの鍵と事務員の鍵では通らず、事務員は `get_write_request` でも給与の依頼を読めない。振込先の口座は返さず、メールアドレスは伏せ字。授業の時給・源泉の欄・調整・立替・明細の取り消しは管理画面。

- 決めるのは本人、押すのは AI。どれも `dry_run` で起きることを見せ、本人の「はい」のあとに実行する。メールが届く 5 つ（`send_lesson_notice`・`reschedule_lesson`・`reschedule_lessons`・`record_plan_consent`・`send_month_plan`）は、誰に何が届くかを見せる（AGENTS.md「メールの大原則」）。
- 同じ講師の重なり（`cf/v2/schedule.mjs`）：2 人同時（1:2）は確かめなしで通す（2026-11-07 `069d1c7`）。3 人同時は、下書き・調整中なら要確認で止まり、本人が承知なら `force` で入る。確認をお願いする・確定するときは、確認待ち・確定の授業どうしで 2 人までにしないと断る。確認待ち・確定の授業を 3 人目に動かすのも断る（2026-11-27 `d5de222`）。同じ生徒の重なりは `force` でも通らない。講師の休み・生徒の授業できない時間との重なりは要確認（`force`）。
- 送ったお知らせは `lessonNotices`（授業ごと・宛先は伏せ字・メールの effects の ID）。訂正しても消さない。送れなかった（未送信と確かめられた）メールは毎日の定時の処理が 3 回まで送り直し（`cf/v2/effects-admin.mjs`）、そのあとは管理画面の 設定 → 送信履歴と控え で送り直す。
- **しないこと**：授業の削除、請求・金額・契約・同意の代行（保護者がくれた承諾を記録する `record_plan_consent` は別）・支払い（振り込んだ日の記録は別）、汎用の管理 API の直通。保存や訂正のついでのお知らせ。

### 2-3. 事務員の道具（`src/toolsClerk.ts`。`/mcp` には書き込みの鍵があるときだけ出る。`/clerk/mcp` には `start_inbox_upload` と `answer_clerk_ask` を除いたもの）

| ツール | Worker の道 | すること | メール |
|---|---|---|---|
| `write_clerk_notes` | `mcp/clerk/notes/write` | 実行記録（did）。代表に決めてほしいこと（ask）は 2026-12-29 から新しく書かず、Kura の「連絡」に置く（CLERK.md 5-2） | 0 |
| `list_clerk_notes` | `mcp/clerk/notes/list` | 未済の ask と、近い日の実行記録 | 0 |
| `close_clerk_notes` | `mcp/clerk/notes/close` | 片づいた ask を済みにする | 0 |
| `answer_clerk_ask` | `mcp/clerk/notes/answer` | 本人が会話で答えた ask に、選んだ選択肢と本人の言葉を書く（`/mcp` だけ。事務員の鍵は Worker も断る。2026-11-29） | 0 |
| `get_test_prep` | `mcp/tests/prep` | 3 週間以内に始まる生徒のテストと、その前 14 日の授業 | 0 |
| `list_test_sessions` | `mcp/tests/sessions/list` | テストの日程（北辰テスト・英検など）と受ける生徒（読むだけ。登録は `save_test_session`） | 0 |
| `list_school_events` | `mcp/schools/events/list` | 学校の行事・長期休みと、当てはまる生徒・学校名の一覧（読むだけ） | 0 |
| `list_files` | `mcp/files/list` | 生徒の資料・成績票の一覧 | 0 |
| `read_file` | `mcp/files/read` | 生徒のファイルの中身（4MB まで） | 0 |
| `rename_file` | `mcp/files/rename` | 生徒のファイルの名前を直す（見える範囲は変わらない） | 0 |
| `list_inbox` | `mcp/inbox/list` | 提出箱の一覧と、見分けるための生徒の一覧 | 0 |
| `read_inbox_file` | `mcp/inbox/read` | 提出箱のファイルの中身（4MB まで） | 0 |
| `file_inbox_item` | `mcp/inbox/file` | 生徒・種類（成績票・学校の書類）・名前を決めて生徒の「資料」に振り分ける（塾の中だけ） | 0 |
| `start_inbox_upload` | `mcp/inbox/upload` | 外のファイルを提出箱に入れる送る鍵（10 分・1 回）。**`/mcp` だけ**（Kura 側のエージェントが使う。事務員の入口には出さず、Worker も事務員の鍵では断る。2026-11-28、[MATERIALS.md](MATERIALS.md) 5 章） | 0 |
| `list_line_messages` | `mcp/line/messages/list` | 公式 LINE の個別のトークに届いた連絡（open・recent）と、家族あてに置いてある下書き（`outbox`）、送る予約（`bookings` と、各下書きの `booking`）を読む（[LINE.md](LINE.md) 8・12・17 章） | 0 |
| `draft_line_reply` | `mcp/line/messages/draft` | 届いた連絡に返事の下書きを置く。保護者には届かない。送るのは代表が画面で | 0 |
| `draft_line_message` | `mcp/line/outbox/draft` | 届いた文が無い家族にも、家族（生徒か家族の ID）あての連絡の下書きを足す（`id` を付けるとその 1 通だけを直す。用件ごとに何通でも）。保護者には届かない。代表が画面（ホームの「LINE の連絡」→ その家族のトーク）で届け先と本文を見て「送る」を押したときだけ届く。届け先は `to`：省くと保護者 1 人ずつ、`group` は家族とつないだグループ LINE（2027-01-02。いくつもあれば `contact_id`。[LINE.md](LINE.md) 16 章）。つながっていない家族は `noLine`・`noGroup`（2026-12-04） | 0 |
| `book_line_message` | `mcp/line/book` | 置いてある下書き（返事・保護者あて・グループあて）を、`send_at`（日本時間・10 分きざみ・14 日先まで）に送る**予約**をする。もう予約があれば日時の変更。dry_run で相手・日時・全文・まだ返していない連絡を見せ、代表のはっきりした了解のあと、その confirm と request_id が要る。**`/mcp` だけ**（事務員の入口には出さず、Worker も事務員の鍵では断る）。送る前に新しい連絡が届く・届け先や文が変わると、送らずに代表へメール。予約中の下書きは下書きの道具で直せない（`booked`）。2027-01-02、[LINE.md](LINE.md) 17 章 | LINE 1（その時刻に。グループは人数分） |
| `cancel_line_booking` | `mcp/line/unbook` | その予約を取り消す。文は下書きに残る。**`/mcp` だけ** | 0 |

### 2-4. 事務員の入口（`/clerk/mcp`）に出るもの

閲覧の 11 こ、書き込みのうち `CLERK_WRITE_TOOLS` の 7 つ（`save_lessons`・`get_lessons`・`fix_unsent_lesson`・`preview_lesson_notice`・`get_write_request`・`draft_month_plan`・`record_exam`）、事務員の道具（`start_inbox_upload`・`answer_clerk_ask`・`book_line_message`・`cancel_line_booking` を除く。LINE の 3 つも出る）。Worker の `CLERK_WRITES` も同じ範囲で、柵は入口と Worker の二重。

- `draft_month_plan` は新しい行だけ（`update` は断る）。
- `record_exam` は新しい登録だけ。結果待ちのテストは `event_id` を付け、実施日がテストの予定の期間の中のときだけ（2026-11-28）。予定の無い過去の回は、その生徒の資料にある成績票の `file_id` を付け、その日に結果待ちのテストが無いときだけ（2026-11-30）。どちらも科目ごとの点数がそろい、合計が科目の和と合うときだけ Worker が通す（[CLERK.md](CLERK.md) 4-5）。
- LINE の下書き（`draft_line_reply`・`draft_line_message`）は置けるが、送る道具も予約の道具も無い（送るのは代表が画面で、予約は代表との会話か画面で）。予約中の下書きは書き換えられない。
- メールが届くもの・確定・調整中にする・変更・お休み・連絡を済みにするは出さない。事務員はお願い（ask）で代表に頼む。

## 3. 緊急停止と再開

| 目的 | 手順と影響 |
|---|---|
| **MCP からのアクセスを全部止める** | `stepwise-mcp` で `npx wrangler secret delete STEPWISE_V2_KEY`。`/mcp` と `/clerk/mcp` は 503 を返す。確実にするなら `stepwise-api` の `V2_SERVICE_KEY`・`V2_SERVICE_WRITE_KEY`・`V2_CLERK_KEY` も消す（Worker が鍵を断る）。管理画面・保護者と生徒のページは変わらない。OAuth の認可を消す操作ではない |
| **書き込みだけ止める（閲覧は残す）** | `stepwise-mcp` の `STEPWISE_V2_WRITE_KEY` を消す（書き込みと事務員の道具が `/mcp` から消える）。`stepwise-api` の `V2_SERVICE_WRITE_KEY` も消せば Worker も断る |
| **本物の生徒への書き込みだけ止める** | `cf/wrangler.jsonc` の `vars` から `V2_SERVICE_WRITE_SCOPE` の行を消して `stepwise-api` を出し直す。書き込みと事務員の鍵はテスト用の生徒だけになる |
| **定時の事務員だけ止める** | claude.ai の定時タスクを止める。急ぐときは `stepwise-api` の `V2_CLERK_KEY` か `stepwise-mcp` の `STEPWISE_V2_CLERK_KEY` を消す（入口が 503、Worker も断る） |
| **鍵を替える** | 新しい乱数（32 文字以上。3 つの鍵はそれぞれ別の値）を作り、`stepwise-api`（`npx wrangler secret put V2_… --config cf/wrangler.jsonc`）と `stepwise-mcp`（`npx wrangler secret put STEPWISE_V2_…`）の同じ組に入れる。入れ替えの間はその鍵の道具が `badKey` で失敗する。値は文書・Git・チャットに書かない |
| **この接続元だけ止める** | ChatGPT・Claude・Codex の側でコネクタを外す。サーバー側の認可は残るので、確実にするなら下の「認可を 1 つずつ取り消す」 |
| **パスフレーズを替える** | `stepwise-mcp` で `npx wrangler secret put MCP_LOGIN_PASSWORD`（12 文字以上）。新しい認可は新しい値を求めるが、すでにある認可は続く |

**パスフレーズを替えても、すでにある接続は止まらない。** access token は 8 時間だが refresh token で入れ替わり、認可は 1 年続く。

**認可を 1 つずつ取り消す（2026-11-27）**：`stepwise-mcp` のフォルダで `node scripts/grants.mjs list`（認可の ID・接続元の名前・許可した日時・token の数。秘密の中身は出さない）→ 止めたい接続の ID を確かめて `node scripts/grants.mjs revoke <ID>`。その認可の token をすべて消してから認可を消す（クライアントの登録は消さない）。取り消された接続元は次の呼び出しから 401 になり、パスフレーズでつなぎ直すまで使えない。wrangler にログイン済みの PC で行う。漏えいのときは、パスフレーズを替えてから全部の認可を list で見て 1 つずつ取り消す（替える前に取り消すと、漏れたパスフレーズでつなぎ直される）。

漏えいなどで今の認可も止めたいときは、まず上の鍵を消してアクセスを止める。再開の前に、対象の認可が消えたことを確かめる。OAuth の KV にはクライアントの登録も入っているので、原因を確かめずに全部を消さない。

## 4. よくある作業

`cd C:\Users\mugir\dev\stepwise-mcp` してから（PowerShell）。上から全部を実行するチェックリストではない。作業の前に `git status` で手元の変更を確かめる。

| 目的 | コマンド | 注意 |
|---|---|---|
| Cloudflare のログイン先を確かめる | `npx wrangler whoami` | 想定のアカウントか |
| Cloudflare に入り直す | `npx wrangler login` | 本人がブラウザで |
| Secret の名前を見る | `npx wrangler secret list` | 値が合っているかは分からない |
| 出し直す | `npm run build` → `npx wrangler deploy` | 本番が変わる。5 章のテストを通してから |
| 本番のログを見る | `npx wrangler tail` | 要る間だけ。ログを文書や会話にそのまま貼らない |
| 出ているツールを見る（手元） | `npm run build` → `node test/list-tools.mjs` | `dist/stdio.js` と `.env` を使う（stdio なので事務員の道具は出ない） |

| テスト | 確かめること | 影響 |
|---|---|---|
| `node --test test/v2-tools.test.mjs` | 閲覧の応答の組み立てと `scrub`（`npm run build` のあと） | ネットワークなし |
| `node --test test/v2-write-tools.test.mjs`・`test/plan-tools.test.mjs`・`test/clerk-tools.test.mjs` | 書き込み・計画・事務員の入口のツールと鍵の欄 | ネットワークなし（fetch を差し替える） |
| `node test/v2-client.mjs`・`node test/v2-write-client.mjs` | 手元の Worker までつないだ一回り | `stepwise-kobetsu` で仮の鍵の `scripts/dev-v2-preview.mjs`（書き込みは `--live`）を起動し、`STEPWISE_API_URL=http://localhost:8790` と同じ仮の鍵で。本番に触れない |
| `node test/oauth-flow.mjs` | OAuth のメタデータ・動的登録・認可画面・拒否 | `BASE` の既定は localhost。PASS が空でもクライアントの登録と誤ったパスフレーズ 1 回を行い、KV と失敗回数を変える。本番に向けて繰り返さない |

`stepwise-kobetsu` 側の受入れは `node --test test/v2-mcp-writes.test.cjs`（誤選択 → 訂正 → プレビュー → 送信、冪等、選んだ ID だけ、古いプレビュー、日程変更、入塾前の生徒のリンク）と `node --test test/v2-clerk.test.cjs`。

## 5. ツールを追加・変更する手順

1. `stepwise-kobetsu` の `cf/v2/mcp-writes.mjs`（か、その道を持つファイル）に `mcp/` の道を足す。`dryRun` で何も書かず、`requestId` で冪等にし、範囲（`V2_SERVICE_WRITE_SCOPE`）を通す。事務員にも使わせるなら `cf/v2/service.mjs` の `CLERK_WRITES` に足す。閲覧なら `SERVICE_READS`。テストは `test/v2-mcp-writes.test.cjs`・`test/v2-clerk.test.cjs`。
2. 本番へは stepwise-kobetsu のリリース（PR → Worker → マージ）で出す。
3. `stepwise-mcp` の `src/toolsV2.ts`（閲覧）・`src/toolsV2Write.ts`（書き込み。事務員にも出すなら `CLERK_WRITE_TOOLS`）・`src/toolsClerk.ts`（事務員の道具）に足し、`npm run build` と 4 章のテストを通す。
4. Worker のあとで `npx wrangler deploy` し、dry_run で確かめる。
5. この文書の 2 章の表を直す。メールが届くツールなら「メール」の列と、AGENTS.md「メールの大原則」の確認があるかを見る。

## 6. トラブルシューティング

| 症状 | 確かめることと直し方 |
|---|---|
| 接続できない・認証に失敗する | Worker の `/` に説明のページが出るか、`/mcp` が未認証で 401 を返すか。登録をやり直すのは、OAuth の問題と分かってから |
| 503「STEPWISE_V2_KEY と STEPWISE_API_URL が未設定です」 | `stepwise-mcp` の Secret。`npx wrangler secret list` で名前を確かめる |
| `/clerk/mcp` が 503「事務員の入口は閉じています」 | `STEPWISE_V2_CLERK_KEY` が無い・短い・ほかの鍵と同じ値 |
| 定時の事務員が「サインインが必要」で止まる | 認可が切れたか取り消された。claude.ai の「Stepwise 事務員」でサインインし直す（本人がパスフレーズを入れる）。2026-11-28 から、もう片方のコネクタでのサインインでは消えない |
| パスフレーズ違い・試行の制限 | IP ごとに 10 回の失敗で 10 分止まる。繰り返し試さない。`MCP_LOGIN_PASSWORD` が 12 文字未満だと設定エラー |
| `badKey`（401） | `stepwise-api` と `stepwise-mcp` の鍵の値が違う。3 章の「鍵を替える」で両方に入れ直す |
| `service`（403） | その鍵では通らない道。事務員の鍵で `CLERK_WRITES` の外を呼んだ、など |
| `outOfScope` | `V2_SERVICE_WRITE_SCOPE` が `all` でない。テスト用の生徒だけ通る |
| 要確認（`needsConfirm`・`needForce`）が返る | 3 人同時（下書き・調整中）・先生の休み・生徒の授業できない時間との重なり。本人が承知なら `force=true` で同じ操作をする（dry_run にも付ける） |
| 遅い・応答が受け取れない | 中継は 1 回 25 秒で、自動の再試行はしない。書き込みは届いたか分からないので、同じ `request_id` で `get_write_request` を見てから、同じ `request_id` で再実行する |
| Codex で接続できない | `codex mcp get stepwise` で `url` が `/mcp` か、`codex mcp login stepwise` で入り直す。stdio に戻すなら Node・`dist/stdio.js`・`.env` の項目を確かめ、ビルドのあと再起動。`.env` の値を丸ごと出さない |
| パスフレーズを替えたのに接続できる | 想定どおり（refresh token で続く）。止めたいなら 3 章の認可の取り消し |

## 7. 費用・上限

Workers・KV・D1・Apps Script・接続元のアプリの料金と上限は、アカウントの種類と提供条件で変わる。増えたときや配置を変えたときは、そのアカウントの請求の設定・使用量・上限を確かめる。

今のコードの値：中継は 1 回 25 秒・再試行なし、OAuth の access token 8 時間・認可 1 年。メールが届くのは `send_lesson_notice`・`reschedule_lesson`・`reschedule_lessons`（確定の日時が変わるとき）・`record_plan_consent`（控え）・`send_month_plan`（受講計画書のお知らせ）の 5 つで、送るのは Worker から頼まれた Apps Script（[gas-effects/README.md](../gas-effects/README.md)）。閲覧・OAuth の登録でも、リクエストと保存の使用量は増える。
