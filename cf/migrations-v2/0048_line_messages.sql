-- 公式 LINE の個別のトークに届いた文（docs/LINE.md 段 4。cf/v2/line-inbox.mjs）。2026-11-29 本人「個別のトークだけ残す形で、段 4 に進めて」
-- 残すのは 1 対 1 のトーク（kind user）だけ。グループの会話は残さない（保護者とお子さんのやりとりまで残さないため）。結びつけの番号も残さない
-- status: new（届いた）/ drafted（AI が返事の下書きを書いた）/ replied（代表が Stepwise から返した）/ done（代表が済みにした。公式アカウントのチャットで返したときなど）
CREATE TABLE lineMessages (
  id TEXT PRIMARY KEY,
  contactId TEXT NOT NULL,
  lineId TEXT NOT NULL,
  familyId TEXT NOT NULL DEFAULT '',
  messageId TEXT NOT NULL DEFAULT '',  -- LINE のメッセージ ID（同じ知らせが二度届いても 1 行）
  type TEXT NOT NULL DEFAULT 'text',   -- text / image / sticker など
  text TEXT NOT NULL DEFAULT '',
  receivedAt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'drafted', 'replied', 'done')),
  draft TEXT NOT NULL DEFAULT '',
  draftBy TEXT NOT NULL DEFAULT '',
  draftAt TEXT NOT NULL DEFAULT '',
  replyText TEXT NOT NULL DEFAULT '',
  repliedAt TEXT NOT NULL DEFAULT '',
  repliedBy TEXT NOT NULL DEFAULT '',
  effectId INTEGER,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX lineMessages_messageId ON lineMessages(messageId) WHERE messageId <> '';
CREATE INDEX lineMessages_status ON lineMessages(status, receivedAt);
CREATE INDEX lineMessages_contact ON lineMessages(contactId, receivedAt);
