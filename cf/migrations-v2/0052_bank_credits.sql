-- 通帳の入金（入金確認の自動化の 1 段目。cf/v2/bank-credits.mjs、docs/REBUILD_DESIGN.md「入金の候補」）
-- 2026-12-04 本人（Kura のコメント #30・#31）「入金確認って技術的には自動化できるはず」→ AI の案
-- 「Moneytree の明細と請求を突き合わせ、最初は本人が押して入金済みにし、まちがいが無ければぴったり合うものだけ自動にする」に「その流れにしましょう。支払いは振込に一本化している」。
-- 外を読む役（Kura の定時の実行役）が Moneytree の塾の口座の入金を record_bank_credits で渡す。突き合わせは AI を使わずにここでする。
-- 置くのは、まだ入金済みでない請求と金額か振込名が合った行だけ（給与など塾に関係のない入金は置かない）。
-- match: exact（金額と振込名の名字が合う）/ amount（金額だけ合う。別の名義かもしれない）/ name（名字だけ合う。金額が違う）
-- status: open（代表の番）/ applied（入金済みにした。請求の画面で手で記録したときも）/ dismissed（この請求の入金ではない）
-- 同じ明細は何度渡しても増えない：口座・日付・金額・振込名をそろえた鍵（dedupeKey）と、同じ鍵の何件目か（seq）で見分ける。
CREATE TABLE bankCredits (
  id TEXT PRIMARY KEY,
  dedupeKey TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 1,
  account TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payer TEXT NOT NULL DEFAULT '',
  familyId TEXT NOT NULL DEFAULT '',
  invoiceId TEXT NOT NULL DEFAULT '',
  match TEXT NOT NULL CHECK (match IN ('exact', 'amount', 'name')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'dismissed')),
  receivedBy TEXT NOT NULL DEFAULT '',
  decidedAt TEXT NOT NULL DEFAULT '',
  decidedBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX bankCredits_key ON bankCredits(dedupeKey, seq);
CREATE INDEX bankCredits_status ON bankCredits(status, date);
CREATE INDEX bankCredits_invoice ON bankCredits(invoiceId);
