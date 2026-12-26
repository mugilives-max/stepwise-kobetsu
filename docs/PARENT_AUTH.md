# 保護者専用認証

最終更新: 2026-11-28。保護者（と生徒）のログインの今の形。正本はコード（`cf/v2/accounts.mjs`・`cf/v2/family.mjs`・`cf/v2/util.mjs`）とテスト（`test/v2-accounts.test.cjs`）。前の仕組み（Apps Script）の時代の認証・検証・戻し方の記録は [PARENT_AUTH_gas_2026-09.md](archive/PARENT_AUTH_gas_2026-09.md)。

## v2 のログイン

- **保護者**：家族（`families`）に 1 つのログイン（両親で共有）。メールとパスワードで `/family/` に入る。API は `family/login`・`family/logout`・`family/me`・`family/password`・`family/reset/request`・`family/reset/confirm`・`family/invite/info`・`family/invite/accept`（`cf/v2/family.mjs`）。作りはスタッフと同じ（`cf/v2/accounts.mjs`）。
- **パスワード**：PBKDF2-SHA256・60万回。Workers の組み込みは 10 万回までなので、Worker の中で純粋な JavaScript（`@noble/hashes`）で計算する（`cf/v2/util.mjs`、約 1.3 秒）。保存の形は `pbkdf2-sha256$回数$hex`。前の仕組みで作ったパスワードもそのまま使える。12〜128 文字、メールアドレスと同じものは使えない。
- **ログインの保ち方**：端末ごとの `sessions`。トークンは `f2.` で始まり、保存するのは SHA-256 だけ。30 日使わなければ切れる（使うたびに延びる）。1 家族 20 端末まで、古いものから外す。パスワードを変えると、ほかの端末は入り直し。
- **失敗**：5 回続けて間違えると 15 分ロック。ない宛先と間違いは同じ答えにし、ない宛先でも同じだけ計算する。停止中の家族は入れない。
- **招待**：教室管理者が家族の画面から送る（`admin/families/invite`）。メールのリンク（`#invite=`、7 日）。入塾の案内もこの招待で始まる（`cf/v2/enrollment.mjs`）。
- **メールアドレスなしの招待**（2026-12-18）：`admin/enrollment/start`・`admin/enrollment/offer`（`link`）・`admin/enrollment/resend`（`link`）は、メールを出さずにリンクだけを作る（7 日・1 回だけ。作り直すと前のリンクは使えない）。アドレスは `family/invite/accept` で保護者が入れる。ほかの家族のアドレスは受け付けない。アドレスが登録してある招待では、入れた値を使わない。QR は画面の中で作り（`assets/v2/qr.js`）、外のサービスに送らない。
- **再設定**：メールのリンク（`#reset=`、30 分）。1 分に 1 回・1 時間に 5 回まで。超えても、登録がなくても答えは同じ。
- 招待・再設定のリンクは 1 回だけ使える。新しいリンクを出すと、同じ目的の古いリンクは使えなくなる。トークンそのものは保存しない（`authChallenges` に SHA-256）。受け入れると、ほかの端末のログインは外れる。
- **生徒**：ログインはなく、専用リンク `/student/?k=<鍵>`（`students.linkCode`）で本人を確かめる（`student/me`）。退会した生徒と、`off.` で始まる鍵（MCP で登録した入塾前の生徒）は使えない。教室管理者が専用リンクを作り直すと（`admin/students/newLink`）、前のリンクはすぐ使えなくなる。

<a id="notification-return-20261016"></a>
## v2：通知の用事へ戻る導線（2026-10-16、PR #82・本番反映）

以下は `/family/` と `cf/v2/` の改修。旧GAS方式の記録は [PARENT_AUTH_gas_2026-09.md](archive/PARENT_AUTH_gas_2026-09.md)。既存の認証情報・契約・同意記録は保持した。公開結果は [通知改善の記録](archive/UI_UX_REVIEW_log_2026-09-10.md#parent-notification-review-20261016) を参照する。

- 業務メールは対象の書類・日程・請求を指す。リンクのIDは閲覧権限にならず、ログインした家庭と対象の所属をAPIで照合する。
- 未ログインでは「何の確認のためのログインか」を示す。氏名・金額はログイン前に出さない。通常ログイン後は元の用事へ戻る。
- 再設定の依頼時に、許可した保護者ページ内の戻り先だけを `authChallenges.returnTo` に保存する。別のブラウザーで再設定してもサーバーが確認した戻り先へ進める。外部URL、スタッフ画面、認証用フラグメントは受け付けない。古い再設定リンクは戻り先なしで引き続き使える。
- 招待・再設定の無効／期限切れ時は、ログイン・再設定のやり直しと、教室のLINE／メールへの連絡を案内する。登録されているメールアドレスかどうかを再設定APIの返答から明かさない。
- 再送前に、招待・再設定の使用済み状態、期限、宛先の現状、アカウント停止を確認する。秘密のトークンは業務リンクの識別子や公開見本へ流用しない。

確認範囲・画面見本・公開前に残る実受信確認は [通知改善の実装記録](archive/UI_UX_REVIEW_log_2026-09-10.md#parent-notification-implementation-20261016)。
