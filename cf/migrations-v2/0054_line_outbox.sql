-- 公式 LINE で、代表の側から家族へ送る連絡（docs/LINE.md 12 章。cf/v2/line-inbox.mjs）。2026-12-04 本人「こういった面談のお願いを公式ラインから送れるように準備しておきたい」
-- 届いた文が無い家族にも、代表が自由な文を 1 通送れる。会話の AI・事務員は下書きを置くだけ（保護者には届かない）。送るのは代表が画面で押したときだけ
-- status: draft（下書き。家族ごとに 1 つ）/ sent（代表が送った）/ dropped（代表が下書きを消した）
CREATE TABLE lineOutbox (
  id TEXT PRIMARY KEY,
  familyId TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'dropped')),
  draft TEXT NOT NULL DEFAULT '',
  draftBy TEXT NOT NULL DEFAULT '',   -- ai / clerk
  draftAt TEXT NOT NULL DEFAULT '',
  sentText TEXT NOT NULL DEFAULT '',
  sentTo TEXT NOT NULL DEFAULT '',    -- 届け先の表示（LINE（名前））
  sentAt TEXT NOT NULL DEFAULT '',
  sentBy TEXT NOT NULL DEFAULT '',
  effectId INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  createdAt TEXT NOT NULL
);
CREATE UNIQUE INDEX lineOutbox_open ON lineOutbox(familyId) WHERE status = 'draft';
CREATE INDEX lineOutbox_family ON lineOutbox(familyId, status, sentAt);
