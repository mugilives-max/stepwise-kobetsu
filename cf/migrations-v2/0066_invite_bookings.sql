-- 入塾の招待メールの予約（cf/v2/invite-booking.mjs）。2026-12-26 本人「後は送信を予約できればそれでおっけーですね」
-- 予約したときの宛先・受講条件を写しておき、送るときに 1 つでも違えば送らない
CREATE TABLE inviteBookings (
  id TEXT PRIMARY KEY,
  offerId TEXT NOT NULL,
  studentId TEXT NOT NULL,
  email TEXT NOT NULL,
  conditionId TEXT NOT NULL,
  sendAt TEXT NOT NULL,                 -- UTC（ISO 8601）
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sending', 'sent', 'cancelled', 'stopped')),
  reason TEXT NOT NULL DEFAULT '',      -- 止めた・取り消した理由
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE UNIQUE INDEX inviteBookings_one ON inviteBookings(offerId) WHERE status IN ('waiting', 'sending');
CREATE INDEX inviteBookings_due ON inviteBookings(status, sendAt);
