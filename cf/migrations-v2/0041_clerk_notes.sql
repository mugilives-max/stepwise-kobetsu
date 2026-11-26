-- 事務員（AI）の日誌と、代表に決めてほしいこと（docs/CLERK.md 5 章。2026-11-27 本人「段階1を進めて」）。cf/v2/clerk.mjs
-- kind: did（やったこと。書いたときに済み）/ ask（代表の番。ホームに出し、代表か事務員が済みにする）
-- noteKey: 事務員が付ける印（例 unconfirmed:<授業ID>）。同じ印の未済があれば足さずに書き直す。見送られた印は出し直さない
CREATE TABLE clerkNotes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('did', 'ask')),
  noteKey TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  recommend TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  studentId TEXT NOT NULL DEFAULT '',
  lessonId TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  closedAt TEXT NOT NULL DEFAULT '',
  closedBy TEXT NOT NULL DEFAULT '',
  closeNote TEXT NOT NULL DEFAULT '',
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX clerkNotes_status ON clerkNotes(status, createdAt);
CREATE INDEX clerkNotes_key ON clerkNotes(noteKey, status);
CREATE INDEX clerkNotes_created ON clerkNotes(createdAt);
