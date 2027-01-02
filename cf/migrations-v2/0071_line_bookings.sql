-- 公式 LINE の予約送信（docs/LINE.md 17 章。cf/v2/line-booking.mjs）。2027-01-02 本人「作って本番まで出してください」
-- 予約は、必ず 1 通の下書きの行（draftId。返事は lineMessages、こちらから送る連絡は lineOutbox）を指す。予約したときの届け先・全文・版・人数を写しておき、送るときに 1 つでも違えば送らない
-- 表を足すだけ（今ある行は消さない・書き換えない）
CREATE TABLE lineBookings (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('reply', 'out')),
  draftId TEXT NOT NULL,
  slot TEXT NOT NULL,                   -- 待っている予約を 1 つにする単位。返事は相手ごと（contactId）、こちらから送る連絡は下書きごと
  draftVersion INTEGER NOT NULL,
  text TEXT NOT NULL,
  familyId TEXT NOT NULL DEFAULT '',
  contactId TEXT NOT NULL DEFAULT '',   -- 返事の相手か、グループ。保護者 1 人ずつは ''
  toIds TEXT NOT NULL,                  -- 届け先の LINE の ID（JSON）
  toLabel TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',        -- 返事の相手の、予約したときのつながり
  members INTEGER,                      -- グループの人数（読めなかったときは NULL）
  seen TEXT NOT NULL DEFAULT '[]',      -- 予約したときに、まだ済んでいなかった届いた文の ID（JSON）。これに無い文が届いたら送らない
  sendAt TEXT NOT NULL,                 -- UTC（ISO 8601）
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'sending', 'sent', 'cancelled', 'stopped')),
  reason TEXT NOT NULL DEFAULT '',
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE UNIQUE INDEX lineBookings_one ON lineBookings(slot) WHERE status IN ('waiting', 'sending');
CREATE INDEX lineBookings_due ON lineBookings(status, sendAt);
CREATE INDEX lineBookings_draft ON lineBookings(draftId);
