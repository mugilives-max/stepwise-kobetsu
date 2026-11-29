-- 塾の公式 LINE と家族を結びつける（docs/LINE.md 段 1。cf/v2/line.mjs）。2026-11-29 本人「公式ラインの方の構築に取り掛かっていきたい」
-- 送るのは段 2 から。ここでは、友だち追加した人・公式アカウントを招いたグループと、家族を結びつけるだけ
-- lineContacts: kind user（保護者 1 人）/ group（その家族のグループ LINE）。lineId は LINE の userId / groupId
--   status: pending（友だち追加・招待されたが家族とまだ結びついていない）/ linked / unlinked（家族か代表が外した）/ left（ブロック・退出）
CREATE TABLE lineContacts (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'group')),
  lineId TEXT NOT NULL,
  familyId TEXT NOT NULL DEFAULT '',
  displayName TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'linked', 'unlinked', 'left')),
  linkedAt TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE UNIQUE INDEX lineContacts_lineId ON lineContacts(lineId);
CREATE INDEX lineContacts_family ON lineContacts(familyId, status);
-- 保護者ページで出す 6 けたの番号（30 分・1 回だけ）。公式 LINE のトークかグループに送ると、その家族と結びつく
CREATE TABLE lineLinkCodes (
  code TEXT PRIMARY KEY,
  familyId TEXT NOT NULL,
  expiresAt TEXT NOT NULL,
  usedAt TEXT NOT NULL DEFAULT '',
  usedBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL
);
CREATE INDEX lineLinkCodes_family ON lineLinkCodes(familyId, expiresAt);
