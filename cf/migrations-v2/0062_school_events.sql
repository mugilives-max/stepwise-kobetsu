-- 学校の行事・長期休み（学校と学年に 1 回だけ登録し、当てはまる生徒の予定に自動で出す。2026-12-21 本人「学校ごとでよい」）。cf/v2/school-events.mjs
-- 生徒ごとの写しは作らない。読むときに students.school・students.grade と合わせる（新しい生徒にも、学校を直した生徒にも、そのまま付く）
CREATE TABLE schoolEvents (
  id TEXT PRIMARY KEY,
  school TEXT NOT NULL DEFAULT '',         -- 学校名（students.school と同じ書き方）。空 = すべての学校（公立入試など）
  grade TEXT NOT NULL DEFAULT '',          -- 対象の学年（中3 など）。空 = 全学年
  kind TEXT NOT NULL,                      -- event 行事 | break 長期休み（この間は「休み中」と判定する）
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  dateTo TEXT NOT NULL,
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX schoolEvents_date ON schoolEvents(date);
