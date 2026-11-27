-- 生徒のこと（志望校・部活・やりたいこと）と面談の記録（2026-11-27 本人「志望校だけ一覧で、ほかは文章」「面談の記録は予定の面談につけるのに加えて、直接も足せる」）。足すだけ。
-- 生徒のことは教室管理者と担当の講師が見る。面談の記録は教室管理者だけ。保護者・生徒には出さない

-- 部活・やりたいこと・その他（1 つの文章。日程の条件と同じ形）
ALTER TABLE students ADD COLUMN profileNote TEXT NOT NULL DEFAULT '';

-- 志望校。変わったら前の行は消さずに endedOn を入れて「前の志望」として残す（移り変わりを見る）
CREATE TABLE studentGoals (
  id TEXT PRIMARY KEY,
  studentId TEXT NOT NULL REFERENCES students(id),
  rank INTEGER NOT NULL DEFAULT 1,          -- 1〜3 = 第 n 志望、9 = 併願
  school TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',            -- ひとことのメモ
  since TEXT NOT NULL DEFAULT '',           -- いつから（YYYY-MM-DD）
  endedOn TEXT NOT NULL DEFAULT '',         -- 空 = 今の志望。日付 = 前の志望になった日
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX studentGoals_student ON studentGoals(studentId, endedOn);

-- 面談の記録。予定の面談（meetingId）につけるか、電話・立ち話など予定に無いものを直接足す（meetingId は空、familyId と date が要る）
CREATE TABLE meetingRecords (
  id TEXT PRIMARY KEY,
  meetingId TEXT NOT NULL DEFAULT '',
  familyId TEXT NOT NULL DEFAULT '',
  studentId TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',           -- 直接足したものの形（例: 電話・立ち話）。予定の面談は面談の題名を使う
  body TEXT NOT NULL DEFAULT '',
  authorId TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX meetingRecords_meeting ON meetingRecords(meetingId) WHERE meetingId <> '';
CREATE INDEX meetingRecords_family ON meetingRecords(familyId, date);
