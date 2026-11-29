-- 公式 LINE の専用リンク（docs/LINE.md 3 章。cf/v2/line.mjs）。2026-11-29 本人「挨拶⇒在籍中の方は送られたリンクからログイン⇒…登録」→「作る」
-- 友だち追加した人に、Stepwise が返事でその人だけのリンクを送る。保護者ページにログインして開くと、その LINE とその家族がつながる
-- リンクの鍵はそのまま残さず、sha256 だけ残す。7 日・1 回だけ
CREATE TABLE lineClaims (
  tokenHash TEXT PRIMARY KEY,
  contactId TEXT NOT NULL,     -- lineContacts.id
  expiresAt TEXT NOT NULL,
  usedAt TEXT NOT NULL DEFAULT '',
  familyId TEXT NOT NULL DEFAULT '',   -- つながった家族（使ったとき）
  createdAt TEXT NOT NULL
);
CREATE INDEX lineClaims_contact ON lineClaims(contactId, expiresAt);
