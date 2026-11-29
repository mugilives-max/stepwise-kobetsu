-- 授業の前日の知らせ（docs/LINE.md 段 3。cf/v2/line-remind.mjs）。2026-11-29 本人「段 3 に進む」
-- 送った知らせを授業ごとに 1 行。同じ授業・同じ日時には二度送らない（日時を変えたら、新しい日時でまた送れる）
CREATE TABLE lineReminds (
  lessonId TEXT NOT NULL,
  at TEXT NOT NULL,            -- 送ったときの授業の日時（YYYY-MM-DD HH:MM）
  familyId TEXT NOT NULL,
  effectId INTEGER,            -- 送信の控え（effects.id）
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  PRIMARY KEY (lessonId, at)
);
