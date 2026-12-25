-- 公式 LINE と講師のつなぎ（docs/LINE.md 13 章。cf/v2/line.mjs）。2026-12-25 本人「福地さんへの給与のお知らせもLINEで届くようにして」
-- lineContacts の 1 行は、家族（familyId）か講師（staffId）のどちらか一方とだけつながる
ALTER TABLE lineContacts ADD COLUMN staffId TEXT NOT NULL DEFAULT '';
CREATE INDEX lineContacts_staff ON lineContacts(staffId, status);
