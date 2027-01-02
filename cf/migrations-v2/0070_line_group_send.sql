-- グループ LINE にも、代表が管理画面から連絡を送れるようにする（docs/LINE.md 16 章。cf/v2/line-group.mjs・line-inbox.mjs）
-- contactId: 届け先。'' は保護者 1 人ずつ（今までの行はすべてこれ）。グループあては、そのグループの lineContacts.id
ALTER TABLE lineOutbox ADD COLUMN contactId TEXT NOT NULL DEFAULT '';
-- lessonNotice: 授業のお知らせ（前日・当日の朝）をこのグループに送るか。つないだだけでは送らない（代表が家族ごとに選ぶ）
ALTER TABLE lineContacts ADD COLUMN lessonNotice INTEGER NOT NULL DEFAULT 0;
