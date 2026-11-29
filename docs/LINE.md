# 塾の公式 LINE

保護者への連絡を、塾の公式 LINE から Stepwise が送るための設計と手順。方針の正本は Kura の課題「公式 LINE で連絡を送る」（issues/stepwise-official-line。2026-11-28 本人「推奨どおり」で決まった）。ここには Stepwise の側のことだけを書く。

## 1. 決まっていること（2026-11-28）

- 公式アカウントは無料のプラン（コミュニケーションプラン、月 200 通）で作る。
- 送り先は家族ごとに選ぶ。ふつうは保護者 1 人ずつ。授業の前日の知らせのように保護者に見えることに意味がある連絡は、その家族のグループ LINE に公式アカウントを招いて送る。金額の知らせはグループに入れた家族でも保護者 1 人ずつ。
- 最初に送る型は日程の連絡（了承のリンクつき）。
- LINE でつながった家族にはメールを止める。つながっていない家族にはメールを残す。
- 友だち追加のお願いは、先に話す家族への規約の説明（12 月）のあと、全家族に同じ文で出す。
- 人に届く操作は、押す前に誰に何が届くかを見せる（AGENTS.md「メールの大原則」と同じ）。

## 2. 段

| 段 | 中身 | 状態 |
|---|---|---|
| 0 用意 | 公式アカウントと Messaging API のチャネルを作る。鍵を Worker の秘密に入れる | 2026-11-29 済み（前からあるアカウント @500fulcf を使う。本番で本人の LINE をテスト用の家族に結びつけて確かめた。家庭教師の集客用だった名前・あいさつを塾の連絡窓口に作り直した：アカウント名「ステップワイズ個別指導」、ステータスメッセージ「保護者の方との連絡窓口です」、あいさつメッセージは 3 章の 1 通） |
| 1 つなぐ | 受け口（Webhook）と、家族と LINE の結びつけ。代表の画面に結びついた LINE を出す | 2026-11-29 に作った（この文書の 3〜5 章） |
| 2 押して送る | 日程の連絡を LINE で。代表の画面で誰に何が届くかを見てから押す。つながった家族はメールを止める | 2026-11-29 済み（この文書の 6 章。本番でテスト用の家族の生徒「【テスト】LINE 花子」に確認のお願いを送り、本人の LINE に届いた。授業は下書きに戻した） |
| 3 型を増やす | 授業の前日の知らせ（グループへ）、請求のお知らせ | 2026-11-29 済み（この文書の 7 章。本番でテスト用の家族に明日の知らせを送り、本人の LINE に届いた。請求のお知らせはテストだけで、本番ではまだ送っていない） |
| 4 自動にする | 5 回事故なく送れた型だけ、本人が決めたら自動に。保護者の返事は AI が読み、返事の下書きを作る | 返事の下書きは 2026-11-29 に作った（この文書の 8 章。本番で本人の LINE から送った文が残り、下書きを入れた返事を本人が「送る」で返して届いた）。型を自動で送るのは、家族に 5 回事故なく送れてから本人が決める |

## 3. 結びつけ（段 1、`cf/v2/line.mjs`・`0046_line.sql`）

1. 保護者ページの「アカウント」→「LINE でお知らせを受け取る」で「番号を出す」を押す。6 けたの番号が出る（30 分・1 回だけ。出し直すと前の番号は消える）。
2. 保護者が公式 LINE を友だち追加し（リンクは画面に出る）、トークにその番号を送る。全角の数字でも通る。
3. Stepwise が番号を確かめ、その LINE（userId）を家族と結びつけ、Reply API で「受け取れるようになりました」と返す（Reply API は通数に数えない）。
4. グループで受け取る家族は、本人がそのグループに公式アカウントを招き、保護者ページの番号をグループに送る。グループ（groupId）が家族と結びつく（グループの中の 1 人ではない）。

- 友だち追加には Stepwise は返事をしない。あいさつは公式アカウントのあいさつメッセージ 1 通で、在籍の保護者（番号を送る）と体験・相談の方（このトークで連絡）の両方に向ける（2026-11-29 本人）。グループに招かれたときだけ、Stepwise が番号の案内を返す。
- 番号でない文には返事をしない。保護者からの連絡は、代表が LINE Official Account Manager のチャットで読む（応答設定でチャットを入れ、自動の応答メッセージは使わない。2026-11-29 本人「今のまま代表がチャットで読む」）。
- ブロック・グループからの退出は `left`、保護者か代表が外すと `unlinked`。もう一度番号を送れば結びつけ直せる。
- 表 `lineContacts`（kind user / group・lineId・familyId・displayName・status）、`lineLinkCodes`（番号・期限・使った日）。
- 道：`line/webhook`（署名 `X-Line-Signature` を `LINE_CHANNEL_SECRET` の HMAC-SHA256 で確かめる。違えば 401、鍵が無ければ 503）・`family/line`・`family/line/code`・`family/line/unlink`・`admin/line/list`・`admin/line/unlink`。
- 画面：保護者ページの「アカウント」（`family/app.js` の `lineSection`）、代表の契約者の画面の「LINE」の行（`staff/families.js` の `lineRow`。鍵が入るまでは出ない）。

## 6. 押して送る（段 2、`cf/v2/line-send.mjs`）

- 日程の確認のお願い（`notifySchedule` → `familyNotice`、notice.type `schedule`）は、その家族に LINE でつながった保護者（kind user・linked）がいれば LINE で送り、メールは送らない。いなければ今までどおりメール。グループには送らない（段 3 の前日の知らせから）。
- 押す前に届け先を見せる：代表の予定表・生徒の画面の確認の一言が「保護者に LINE（名前）でお願いしますか？」になる（`schedule/staff/range` と `students/hub` の `notifyVia`）。会話の AI の `mcp/notices/preview` も `to: LINE（名前）`・`via: line` を返す。
- 送るのは送信の控え（effects、kind `line`）から。Apps Script を通さず `deliverEffects` が LINE の push（1 人）か multicast（2 人以上）に送る。`X-Line-Retry-Key` は控えの鍵から作るので、同じ控えを送り直しても二重に届かない（409 は受け付け済みとして sent）。
- 送る直前に、授業の状態と、まだ同じ家族とつながっているかを確かめる（外れていれば送らず dismissed）。結果は授業の noticeState（sent / hold）に返り、送信の記録の画面に「LINE（名前）」と本文が出る。
- LINE はつながった本人にだけ届くので、テスト用の家族（testOnly）にも送る（メールは送らない）。切り替え前（live でない）は送らない。

## 7. 型を増やす（段 3、`cf/v2/line-remind.mjs`・`0047_line_reminds.sql`）

- 請求のお知らせ（notice.type `invoice`）も、LINE でつながった保護者 1 人ずつに LINE で送り、メールは止める。グループには送らない（金額の知らせ。11/28 の決まり）。請求の確定の確認の一言に、家族ごとの「LINE（名前）」と、メール・LINE の通数が出る。
- 授業の前日の知らせ：ホームの「明日の知らせ」（LINE で届く家族のうち、まだ送っていない家族の数）→ `#remind`。家族ごとに届け先と本文を見て「送る」。グループ LINE がつながっていればグループへ、なければ保護者 1 人ずつ。LINE のつながっていない家族は「LINE なし」に並ぶだけで、メールでは送らない。
- 同じ授業・同じ日時には二度送らない（`lineReminds`）。日時を変えた授業は、新しい日時でまた送れる。送る直前に、授業がまだ確定で同じ版か・つながりが外れていないかを確かめる。送れるのは今日か明日の授業だけ。
- 道：`line/remind/list`・`line/remind/send`（list の confirm が今と合うときだけ）。

## 8. 個別のトークを読んで返す（段 4、`cf/v2/line-inbox.mjs`・`0048_line_messages.sql`）

- 公式アカウントの 1 対 1 のトークに届いた文を `lineMessages` に残す（結びつけの番号は残さない）。グループの会話は残さない（保護者とお子さんのやりとりまで残さないため。2026-11-29 本人「個別のトークだけ残す形で」）。画像・スタンプは「［画像］」などとして、届いたことだけ残す。同じ知らせが二度届いても 1 行。
- 家族と結びついた保護者の文は家族つき、まだ結びついていない方（体験・相談）の文は「体験・相談」として残す。名前は LINE のプロフィールから読む。
- 会話の AI と事務員は stepwise-mcp の `list_line_messages` で読み、`draft_line_reply` で返事の下書きを置く（`mcp/line/messages/list`・`mcp/line/messages/draft`）。AI は送らない。
- 代表はホームの「LINE の連絡」（まだ済んでいない文の数）→ `#line` で、人ごとに届いた文と返事の欄（下書きが入る）を見て「送る」（push。通数に数える）か「済み」（公式アカウントのチャットで返したときなど）。送ると同じ人の前の文も済む。
- 公式アカウントのチャットでも同じ文が読める。Stepwise で返した返事は、チャットの画面には出ないことがある（API で送ったもの）。

## 4. 設定（Worker `stepwise-api`）

| 名前 | 種類 | 中身 |
|---|---|---|
| `LINE_CHANNEL_SECRET` | 秘密（`wrangler secret put`） | チャネルシークレット。LINE Developers のチャネルの「チャネル基本設定」 |
| `LINE_CHANNEL_ACCESS_TOKEN` | 秘密 | チャネルアクセストークン（長期）。「Messaging API 設定」で発行 |
| `LINE_OA_ID` | vars | 公式アカウントの ID（`@500fulcf`）。友だち追加のリンクに使う |
| `LINE_FAMILY_OPEN` | vars | `1` で保護者ページに「LINE でお知らせを受け取る」を出す。それまではテスト用の家族（testOnly）にだけ出る |

秘密は本人が入れる（AI は値を見ない・書かない）：

```powershell
npx wrangler secret put LINE_CHANNEL_SECRET --config cf/wrangler.jsonc
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN --config cf/wrangler.jsonc
```

Webhook の URL は `https://stepwise-api.stepwise-edu.workers.dev/v2/line/webhook`。LINE Developers の「Messaging API 設定」で入れ、「Webhook の利用」を入れて「検証」を押す（events が空の知らせに 200 を返す）。

## 5. 試し方

- 手元：`LINE_CHANNEL_SECRET` などを環境変数に入れて `node scripts/dev-v2-preview.mjs --live`（LINE の API には届かない値で）。署名つきの知らせを `http://localhost:8790/v2/line/webhook` に送る。テストは `test/v2-line.test.cjs`。
- 本番：秘密を入れたら、テスト用の家族（testOnly）で番号を出し、本人の LINE で友だち追加して番号を送る。代表の画面にその家族の LINE が出れば段 1 は終わり。
