-- 確定した授業の日時の変更の案（2026-11-30 本人「こちらが一方的に日時を変える形になってしまいましたね」→ 案 1）。
-- 塾が新しい日時を案として出し、保護者が承認したら授業が動く。承認されるまで授業はもとの日時で確定のまま。
-- 案は出したときの授業の版（lessonVersion）に結びつく。授業がほかの操作で変わったら、その案は使えない（画面にも出さない）
CREATE TABLE lessonMoves (
  id TEXT PRIMARY KEY,
  lessonId TEXT NOT NULL REFERENCES lessons(id),
  studentId TEXT NOT NULL,
  requestId TEXT NOT NULL DEFAULT '',
  lessonVersion INTEGER NOT NULL,
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'withdrawn')),
  answerNote TEXT NOT NULL DEFAULT '',
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  answeredAt TEXT NOT NULL DEFAULT '',
  answeredBy TEXT NOT NULL DEFAULT '',
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX lessonMoves_lesson ON lessonMoves(lessonId, status);
