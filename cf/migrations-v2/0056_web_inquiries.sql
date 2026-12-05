-- ホームページの問い合わせフォームから届いた相談（cf/v2/site-inquiry.mjs。docs/LINE.md 13 章）。2026-12-05 本人「お問い合わせの経路も…考え直してよい」
-- 主の経路は公式 LINE の友だち追加。これは LINE を使わない方のための短いフォームで、代表の画面の「LINE の連絡」（#line）に同じ並びで出る。
-- 送った方には何も自動で返さない（メール・LINE を出さない）。代表が連絡先へ自分で返し、「済み」にする。
-- ipHash は迷惑投稿の回数を数えるためだけの印（IP そのものは残さない。日ごとに変わる）
CREATE TABLE webInquiries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  grade TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  receivedAt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'done')),
  doneAt TEXT NOT NULL DEFAULT '',
  doneBy TEXT NOT NULL DEFAULT '',
  ipHash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX webInquiries_status ON webInquiries(status, receivedAt);
CREATE INDEX webInquiries_ip ON webInquiries(ipHash, receivedAt);
