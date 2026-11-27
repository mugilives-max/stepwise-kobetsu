-- テストの日程（模試などを 1 回だけ登録して、受ける生徒をぶら下げる。2026-11-27 本人「模試とかをまとめて登録しておくような受け皿」）。cf/v2/test-sessions.mjs
-- 受ける生徒それぞれに、今までどおり生徒の予定（sharedEvents の kind='test'）を作り、sessionId でつなぐ。
-- 結果（exams.eventId）・結果待ち・月の予定表・保護者や生徒のページは、生徒の予定のまま動く。日付や回を直すと、つながる生徒の予定もそろえて直る
CREATE TABLE testSessions (
  id TEXT PRIMARY KEY,
  series TEXT NOT NULL,                    -- 何の試験か（北辰テスト・東部地区テスト・英検 …）
  name TEXT NOT NULL,                      -- 回（3年7回・2級 …）
  date TEXT NOT NULL,
  dateTo TEXT NOT NULL,
  start TEXT NOT NULL DEFAULT '',          -- 空 = 終日
  end TEXT NOT NULL DEFAULT '',
  grade TEXT NOT NULL DEFAULT '',          -- 対象の学年（受ける生徒の候補を出すため。空なら全員）
  note TEXT NOT NULL DEFAULT '',
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX testSessions_date ON testSessions(date);
ALTER TABLE sharedEvents ADD COLUMN sessionId TEXT NOT NULL DEFAULT '';
CREATE INDEX sharedEvents_session ON sharedEvents(sessionId);
