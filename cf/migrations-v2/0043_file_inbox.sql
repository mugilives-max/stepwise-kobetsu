-- 受け取り箱（2026-11-27 本人「ファイルの取り込みや名前を付けるのも事務員の仕事に回したい」）。cf/v2/inbox.mjs・docs/CLERK.md 8 章
-- 代表が管理画面の「ファイルを入れる」で入れたファイル（files の category='other'・refType='inbox'。塾の中だけ）を、事務員（AI）が読んで
-- どの生徒の何か（成績票・学校の書類）を見分け、名前を付けて生徒の「資料」に振り分ける。保護者・生徒のページには出さない（公開は代表の一言のあと）
CREATE TABLE inboxItems (
  fileId TEXT PRIMARY KEY REFERENCES files(id),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'filed', 'dismissed')),
  originalName TEXT NOT NULL DEFAULT '',   -- 入れたときの名前（振り分けで files.name を付け直す）
  kind TEXT NOT NULL DEFAULT '',           -- 振り分けた種類: scoreSheet（成績票）/ schoolDoc（学校の書類）
  studentId TEXT NOT NULL DEFAULT '',
  filedBy TEXT NOT NULL DEFAULT '',        -- clerk / service / staff:<id>
  filedAt TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX inboxItems_status ON inboxItems(status, createdAt);
