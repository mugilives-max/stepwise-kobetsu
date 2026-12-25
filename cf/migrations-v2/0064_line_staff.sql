-- 公式 LINE と講師のつなぎ（docs/LINE.md 13 章。cf/v2/line.mjs）。2026-12-25 本人「福地さんへの給与のお知らせもLINEで届くようにして」
-- lineContacts の 1 行は、家族（familyId）か講師（staffId）のどちらか一方とだけつながる
ALTER TABLE lineContacts ADD COLUMN staffId TEXT NOT NULL DEFAULT '';
CREATE INDEX lineContacts_staff ON lineContacts(staffId, status);
-- 講師が自分でつなぐための合言葉（2026-12-25 本人「招待用のメールに合言葉と公式ラインのリンクを渡して、合言葉を送ったら連携される」。cf/v2/line-staff-code.mjs）
-- 合言葉そのものは残さず sha256 だけ残す。1 人ずつ別・7 日・1 回だけ
CREATE TABLE lineStaffCodes (
  codeHash TEXT PRIMARY KEY,
  staffId TEXT NOT NULL,
  email TEXT NOT NULL,                 -- 送った宛先。講師の宛先が変わったら使えない
  expiresAt TEXT NOT NULL,
  usedAt TEXT NOT NULL DEFAULT '',     -- つながったか、新しい合言葉・手でのつなぎで要らなくなった日時
  createdAt TEXT NOT NULL
);
CREATE INDEX lineStaffCodes_staff ON lineStaffCodes(staffId, usedAt);
