-- 公式 LINE と生徒本人のつなぎ（docs/LINE.md 15 章。cf/v2/line-student.mjs）。2026-12-25 本人「やっぱり各生徒と公式ラインを繋いだほうがいいね」
-- lineContacts の 1 行は、家族（familyId）・講師（staffId）・生徒（studentId）のどれか 1 つとだけつながる
ALTER TABLE lineContacts ADD COLUMN studentId TEXT NOT NULL DEFAULT '';
CREATE INDEX lineContacts_student ON lineContacts(studentId, status);
-- 生徒がつなぐための合言葉（授業のときに代表の画面で見せる）。合言葉そのものは残さず sha256 だけ。1 人ずつ別・1 日・1 回だけ
CREATE TABLE lineStudentCodes (
  codeHash TEXT PRIMARY KEY,
  studentId TEXT NOT NULL,
  consent TEXT NOT NULL,               -- 保護者の了解の記録（いつ・どうやって）
  expiresAt TEXT NOT NULL,
  usedAt TEXT NOT NULL DEFAULT '',
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL
);
CREATE INDEX lineStudentCodes_student ON lineStudentCodes(studentId, usedAt);
-- 生徒に LINE で伝えた授業（伝えたときの姿）。今の確定した授業との差が「まだ伝えていないこと」になる
CREATE TABLE lineStudentLessons (
  lessonId TEXT PRIMARY KEY,
  studentId TEXT NOT NULL,
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  deliveryMode TEXT NOT NULL DEFAULT '',
  toldAt TEXT NOT NULL
);
CREATE INDEX lineStudentLessons_student ON lineStudentLessons(studentId, date);
-- 前の日の夜の知らせ。同じ授業・同じ日時には二度送らない
CREATE TABLE lineStudentReminds (
  lessonId TEXT NOT NULL,
  at TEXT NOT NULL,                    -- YYYY-MM-DD HH:MM
  studentId TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  PRIMARY KEY (lessonId, at)
);
