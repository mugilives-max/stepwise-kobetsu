-- チケット（cf/v2/tickets.mjs。2026-12-09 本人「ステップワイズのシステムにチケットという概念を導入したい」「チケットを作り始めて」）。足すだけ。
-- 生徒に渡す、回数と期限のある低い授業料。共通規約 第5条6項（個別受講条件書の授業料を上限に、より低い授業料を定める）の範囲で、規約は変えない。
-- tickets：1 枚＝ある生徒の、教科ごと何回・1 回いくら・いつまで。subjects は JSON の配列（空なら各教科）。perSubject は教科ごとの回数。
--          minutes は 1 回の長さの上限（この長さまでの授業に使える）。fee は 1 回の授業料（長さで割り戻さない）。
--          期限のあと・使い切ったあとは、今の個別受講条件書の授業料のまま（新しい条件書は作らない）。
-- lessons.ticketId：その授業に使うチケット。'' は今までどおり。チケットを使う授業は受講計画書の回数に数えず、請求はチケットの 1 回の授業料。
CREATE TABLE tickets (
  id TEXT PRIMARY KEY,
  studentId TEXT NOT NULL,
  title TEXT NOT NULL,
  subjects TEXT NOT NULL DEFAULT '[]',
  perSubject INTEGER NOT NULL,
  fee INTEGER NOT NULL,
  minutes INTEGER NOT NULL DEFAULT 90,
  validFrom TEXT NOT NULL,
  validUntil TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'void')),
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX tickets_student ON tickets(studentId, status);
ALTER TABLE lessons ADD COLUMN ticketId TEXT NOT NULL DEFAULT '';
