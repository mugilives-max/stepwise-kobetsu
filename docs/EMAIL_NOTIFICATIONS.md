# メール通知の一覧

システム（cf/v2）が送るメールの正本。誰に・何をきっかけに・どの件名で届くか、押す前の確認、止まる条件をまとめる。メールを足す・減らす・件名を変えるときは、コードと一緒にこの表を直す。2026-10 までの見本・作業案・旧 GAS の一覧は [archive/EMAIL_NOTIFICATIONS_2026-10.md](archive/EMAIL_NOTIFICATIONS_2026-10.md)。

## 大原則

人にメールが届く操作は、押す前に誰に何が届くかを確かめる。確認の文には「メール」と書き、条件で届くときは届く条件のときだけ確認を出す。MCP では `dry_run` と `confirm` が同じ役目。詳しくは [AGENTS.md「メールの大原則」](../AGENTS.md#メールの大原則送る前に必ず確かめる2026-11-04-本人)。

## 送り方

- Worker は送るメールを `effects` 表に控え、応答のあとで Apps Script（`gas-effects/`）に頼む（`cf/v2/effects.mjs` の `recordEffects`・`deliverEffects`）。Apps Script が代表の Google アカウントから送る。宛先 `TEACHER` は Apps Script の持ち主（代表）。
- 差出人名は保護者あてが「ステップワイズ個別指導」、スタッフあてが「ステップワイズ」。保護者あての返信先は代表のアドレス。
- 件名の頭は保護者あてが「【ステップワイズ】」、スタッフあて（`staffNotice` ほか）が「[ステップワイズ] 」。
- 保護者あての業務メール（`familyNotice`）は、家族が active でメールがあるときだけ作る。テスト用の家族は送らない（dismissed）。settings の `live` が 1 でないあいだは送らない。対象の授業・書類がもう変わった・終わったものは送る前に取り下げる（`notice-policy.mjs` の `currentNotice`）。
- 送れなかったもの：明らかな未送信だけ、毎日 8:10 の定期実行で 48 時間以内・3 回まで送り直す（`effects-admin.mjs` の `retryFailedEffects`）。結果が分からないもの（unknown）は自動で送り直さない。スタッフ画面の「設定 → 送信の記録と控え」（`#effects`）で見て、送り直す・取り下げる。ホームの「送信失敗」に数が出る。事務員の MCP は `get_failed_effects` で読む（[CLERK.md](CLERK.md)）。
- 同意・承認の控えのメール（条件書・特別単価・受講計画書）には、その版の書面を付ける。settings の `mailAttachments` が `on` のときだけ本文を「添付しています」にする（`consent-evidence.mjs` の `copyMail`）。

## 押す前の確認の見張り

`test/v2-staff-mail-confirm.test.cjs` の `ROUTES` が、スタッフ画面でメールが届く道を呼ぶ前に `confirm(` があることを見張る。下の表の「確認」欄で「ROUTES」と書いたものがこれ。メールが届く道を足したら、ここにも足す。

- 別の形の確認：`employment/invite`（宛先を書いた必須のチェック）、`employment/contract/issue`（同じテストの別の項目）、`admin/effects/test`（代表あて）。
- 保護者・生徒の画面の操作（`family/…`・`student/…`）は見張りの外。届くのは本人あての受付か代表あて。
- MCP の道は `dryRun` で宛先（伏せ字）・通数・本文を返し、その `confirm` が無いと実行しない。

## 保護者あて

件名は頭の「【ステップワイズ】」を省く。

| 件名 | きっかけ（操作と API の道） | 押す前の確認 | 止まる条件 |
|---|---|---|---|
| 保護者ページの登録 | 家族の画面の招待 `admin/families/invite`（`people.mjs`） | ROUTES | 7 日のリンク。出し直すと前のリンクは使えない |
| パスワードの再設定 | 保護者が再設定を申し込む `family/reset/request`（`accounts.mjs`） | 本人の操作 | 30 分のリンク。1 時間あたりの回数に上限 |
| 入塾のお手続きのご案内 | 入塾前の生徒の家族へ入塾の案内 `admin/enrollment/offer`・`admin/enrollment/resend`（`enrollment.mjs`）、会話から `mcp/enrollment/invite`（`mcp-invites.mjs`。dry_run の confirm が要る）。保護者ページ未登録の家族。日時を決めた予約 `admin/enrollment/book` は、10 分ごとの定期実行（`invite-booking.mjs`）が時刻に送る | ROUTES | 登録済みの家族には次の行の文になる |
| 入塾のお手続きのお願い | 同じ操作で、保護者ページ登録済みの家族 | ROUTES | 家族が active でないと送らない |
| 共通規約と個別受講条件書のご確認のお願い | 契約の更新の案内 `admin/renewal/offer`・`admin/enrollment/resend`。兄弟を 1 通にまとめる。未登録なら招待のリンクつき | ROUTES | 同上 |
| 共通規約への同意のお願い | 共通規約の同意のお願い `admin/terms/request`（`terms.mjs`） | ROUTES | 画面で「メールでも知らせる」を選び、登録済み・active の家族だけ。同意済み・お願い中は送らない |
| 入塾のお申込みを受け付けました | 保護者が入塾の申込みを終える `family/enrollment/apply` | 本人の操作 | 契約の更新のときは次の行になる |
| 契約更新の手続きを受け付けました | 同じ道で、契約の更新への同意（兄弟を 1 通） | 本人の操作 | — |
| 個別受講条件書のお知らせ | 条件書を出す `admin/conditions/propose`（`conditions.mjs`） | ROUTES | — |
| 個別受講条件書の控え | 同意したとき：保護者ページ `family/conditions/agree`、教室が記録 `admin/conditions/record` | ROUTES（記録） | 同意済みの行だけ。入塾の申込み・契約の更新では送らない |
| 特別単価のご提案 | `admin/specials/propose`（`specials.mjs`） | ROUTES | — |
| 特別単価合意書の控え | 承認したとき：`family/specials/agree`、`admin/specials/record` | ROUTES（記録） | 承認済みの行だけ |
| （月）の授業内容・回数・料金をご確認ください（受講計画書） | 受講計画の下書きを送る `billing/plans/send`（`billing.mjs`） | ROUTES | 選んだ下書きを家族に 1 通。行の「保護者への説明」があれば、その行の下に【備考】として添える（2026-12-01） |
| （月）受講計画書の確認のお願い（再案内） | `billing/plans/remind` | ROUTES | 同じ家族に 1 日 1 回まで |
| 受講計画書の控え | 承認したとき：保護者ページ `family/plans/decideMany`（月の分をまとめて。生徒・期間ごとに 1 通）・`family/plans/decide`、教室が記録 `billing/plans/consent`、MCP `mcp/plans/consent`（`billing/plans/consentGroup` を通る） | ROUTES（consent）／MCP の dry_run | 承認だけ。見送りでは送らない |
| 授業の日程の承認のお願い | 確認待ちにする `schedule/lessons/ask`、作るときに確認をお願いする `schedule/lessons/create`、案内のやり直し `schedule/lessons/renotify`、MCP `mcp/notices/send`（`notifySchedule`） | ROUTES／MCP の `mcp/notices/preview` の confirm | 生徒ごとに 1 通。下書き・調整中のまま見せるとき、作ってすぐ確定するときは送らない。やり直しは連絡方法が「メール」のときだけ。入塾前の生徒は確定するだけで送らない |
| 授業の日時を変更しました | 授業を直す `schedule/lessons/update`、まとめて直す `schedule/lessons/moveMany`、MCP `mcp/lessons/reschedule`・`mcp/lessons/rescheduleMany` | ROUTES（まとめては確かめの画面）／MCP の dry_run | 確定した授業の日時・長さが変わったときだけ。調整中・確認待ち・実施済みの直しでは送らない。まとめて直したときは、同じ家族の分を 1 通に並べる（`movedManyText`。2026-12-09 本人。1 件ずつ直すと 1 件ごとに 1 通） |
| 授業を代わりの日時に行いました | 振替の記録 `schedule/lessons/swap` | ROUTES | 確定した授業だけ |
| 授業をキャンセルしました | `schedule/lessons/cancel` | ROUTES | 確定した授業（請求・給与の前の実施済みも）。お休み `schedule/lessons/rest` では送らない |
| 退塾の手続きをしました | `admin/withdrawal/save`（`withdrawal.mjs`） | ROUTES | 生徒ごとに 1 通。やめた授業に調整中は書かない |
| キャンセルの連絡を受け付けました／遅刻の連絡を受け付けました | 生徒本人が、取消料のかかるキャンセル・遅刻を連絡した `student/lessons/request`（規約 第12条4項。2026-12-29 本人） | 生徒の操作 | 取消料が 0 円より大きいときだけ。今までの決まりの授業（塾が金額を判断する）は、判断の前でもこの時点で送り、金額は「キャンセル料のお知らせ」で知らせる。取消料のかからない連絡（前日 23 時までのお休み・日時の変更）と、保護者が自分で出した連絡は、LINE でつながった家族への受け付けだけ（メールなし） |
| 遅刻の取消料のお知らせ | 塾が遅刻を記録する `schedule/lessons/tardy`（2026-12-29 本人） | ROUTES | 取消料が 0 円より大きいときだけ。もう記録してある遅刻と同じ分数・金額なら送らない。0 分に戻したときは送らない |
| キャンセル料のお知らせ | 料金を決める `billing/fees/decide` | ROUTES | — |
| キャンセル料の申請への回答 | 減額・免除の申請に答える `billing/fees/relief` | ROUTES | — |
| （月）月分の授業料のお知らせ | 請求を確定する `billing/confirm`・`billing/confirmMany` | ROUTES | 自動では確定しない（e06e3ca 以降）。家族に 1 通 |
| （月）月分の授業料のお支払期限のお知らせ | 毎日 8:10 の定期実行（`pay-remind.mjs` の `autoPayRemind`）。支払期限の 5 日前から期限の日までに 1 回 | 定期実行 | 請求が確定のままの家族だけ。振込の連絡・入金・取り消し・通帳の入金の候補があれば送らない。`live` でないあいだは送らない |
| （月）月分の授業料のお支払いのご確認 | 期限を過ぎた請求を代表が送る `billing/reminds/send`（ホームの「期限を過ぎた授業料」） | ROUTES | 同じ請求に 1 日 1 回まで。止まる条件は上と同じ |
| 請求取消しのお知らせ | `billing/void` | ROUTES | — |

## 講師・スタッフあて

スタッフ本人に届くもの。件名は「[ステップワイズ] 」か「【ステップワイズ】」から始まる。

| 件名 | きっかけ（操作と API の道） | 押す前の確認 | 止まる条件 |
|---|---|---|---|
| [ステップワイズ] 入金を確認しました（件数） | 毎日 8:10 の定期実行（`bank-credits.mjs` の `autoApplyCredits`）が通帳の入金を入金済みにしたとき。代表に 1 通。途中で止まったら件名が「入金の自動の記録が止まりました」 | 定期実行 | 記録がない朝は送らない。「請求書の設定」で自動の記録を止められる |
| 【ステップワイズ】スタッフのアカウントの設定 | `admin/staff/invite`・`admin/staff/reinvite`（`staff.mjs`） | ROUTES | 7 日のリンク。最初の代表の `staff/bootstrap` はメールなし |
| 【ステップワイズ】雇用契約の確認・アカウント設定 | 雇用の画面の招待 `employment/invite`（`employment.mjs`） | 宛先を書いた必須のチェック | 7 日のリンク。出し直すと前のリンクは使えない |
| 【ステップワイズ】雇用契約書（第 n 版）をお送りします | 代表が契約書を出す `employment/contract/issue` | テストの別の項目（「メール」と書いた confirm） | 電子交付で、本人がメールでの受け取りを希望して宛先があるときだけ。送れたら交付を記録する |
| 【ステップワイズ】公式 LINE の連携のご案内 | スタッフの画面の「LINE の案内をメールで送る」 `admin/line/staff/invite`（`line.mjs`）、会話から `mcp/staff/line-invite`（`mcp-invites.mjs`。dry_run の confirm が要る） | ROUTES | 登録済みでまだ LINE とつながっていない講師だけ。7 日の合言葉。同じ案内は招待の 2 つのメールにも入る（[LINE.md](LINE.md) 13 章） |
| 【ステップワイズ】パスワードの再設定 | `staff/reset/request` | 本人の操作 | 30 分のリンク |
| [ステップワイズ] （月）月分の給与明細 | 給与を確定する `payroll/confirm`（`payroll.mjs`） | ROUTES | 確定した講師に 1 通。公式 LINE がつながっていれば、同じ知らせを LINE にも 1 通（メールは止めない。[LINE.md](LINE.md) 13 章） |
| [ステップワイズ] テストが終わりました（結果の入力のお願い） | 毎日 8:10 の定期実行（`grades.mjs` の `remindTestResults`）。前日に終わったテスト | 定期実行 | 教室管理者でない講師に、担当の生徒の分だけ。`live` でないあいだは送らない |

## 代表あて

教室管理者（`manager` の役のスタッフ全員。`staffNotice`）か、Apps Script の持ち主（`TEACHER`）に届く。件名の頭の「[ステップワイズ] 」を省く。

| 件名 | きっかけ（操作と API の道） | 押す前の確認 | 止まる条件 |
|---|---|---|---|
| 【日程の確認】（生徒）さん | 保護者が日程を承認する `family/lessons/agree` | 保護者の操作 | 生徒ごとに 1 通 |
| 【日時の変更のお願い】【お休みの連絡】【開始を遅らせたい】【キャンセル】（生徒）さん | 保護者・生徒の連絡 `family/lessons/request`・`student/lessons/request`（`schedule.mjs` の `lessonRequest`） | 保護者・生徒の操作 | 同じ連絡の重ね押しでは送らない |
| 【計画の承認】／【計画の見送り】／【計画の承認・見送り】（生徒）さん | 保護者が受講計画に答える `family/plans/decideMany`（まとめて 1 通）・`family/plans/decide` | 保護者の操作 | — |
| 【計画の問い合わせ】（生徒）さん | 教室が記録した承認に保護者が問い合わせる `family/plans/ack` | 保護者の操作 | 問い合わせのときだけ |
| 【振込の連絡】（家族） | 保護者の「振り込みました」 `family/invoices/report` | 保護者の操作 | — |
| 【キャンセル料の申請】（生徒）さん | 保護者の減額・免除の申請 `family/fees/relief` | 保護者の操作 | — |
| 【入塾の申込み】（生徒）さん | `family/enrollment/apply`（入塾） | 保護者の操作 | — |
| 【契約更新】（生徒） | `family/enrollment/apply`（契約の更新） | 保護者の操作 | — |
| 【成績票】（生徒）さん | 保護者・生徒が成績票を上げ終えたとき（`grades.mjs` の `whenReady('scoreSheet')`） | 保護者・生徒の操作 | スタッフが上げた成績票では送らない |
| テストが終わりました（結果の入力のお願い） | 毎日 8:10 の定期実行（`remindTestResults`） | 定期実行 | 前日に終わったテストがあるときだけ。`live` でないあいだは送らない |
| 台帳の控えが止まっています | 毎日 8:10 の定期実行（`backup.mjs` の `backupAlerts`）。宛先は `TEACHER` | 定期実行 | R2 への控えが止まったときだけ |
| 今月の LINE の通数が少なくなっています・残りわずかです・使い切りました | 毎日 8:10 と 22:00 の定期実行（`line-quota.mjs` の `watchLineQuota`）。宛先は `TEACHER` | 定期実行 | 7 割か月末に足りない見込み・9 割・使い切りで、その月に 1 回ずつ（[LINE.md](LINE.md) 14 章） |
| LINE の通数を確かめられていません | 同上 | 定期実行 | LINE から 3 日読めないとき 1 回 |
| 予約した招待を送れませんでした | 10 分ごとの定期実行（`invite-booking.mjs`）。宛先は教室管理者 | 定期実行 | アドレス・受講条件が変わった、登録済みになった、時刻を 6 時間過ぎた、送信に失敗したとき。予約 1 つに 1 回 |
| 予約した LINE を送れませんでした | 10 分ごとの定期実行（`line-booking.mjs`）。宛先は教室管理者 | 定期実行 | 新しい連絡が届いた・届け先や文や人数が変わった・通数が足りない・1 時間以上遅れた・送信に失敗した・途中で止まったとき。予約 1 つに 1 回（[LINE.md](LINE.md) 17 章） |
| （LINE で送る家族あての知らせと同じ件名） | LINE の通数を使い切って断られたとき（`effects.mjs` の `deliverLine`） | もとの知らせと同じ | LINE の代わりに保護者へ 1 通。LINE だけの知らせ（入金の確認・受け付け）は送らない（[LINE.md](LINE.md) 14 章） |
| 送信の確認 | 「設定 → 送信の記録と控え」の送信の確認 `admin/effects/test`（`effects-admin.mjs`）。宛先は `TEACHER` | 代表あてなので確認なし | 添付の確認ファイルつき。その場で送り、結果を返す |

## メールを送らない操作

- 日程：下書き・調整中で見せる、調整中・確認待ちの日時を直す、教室が確定する（`schedule/lessons/create` の確定・MCP `mcp/lessons/decide`）、下書きに戻す、お休みにする、お休みを元に戻す。締め切りで自動に確定する処理は無い（9fba6a7 で外した）。
- 請求：自動では確定しない（e06e3ca で外した）。入金の確認は、保護者へのメールでは送らない（LINE だけ。通帳の入金を自動で記録したときも同じ）。
- 授業記録の公開・宿題・テストの点数の保存（MCP `mcp/exams/save`）。
- カレンダーへの書き込みも `effects` を通るが、メールではない（代表のカレンダーだけ）。
