-- 紹介制度の 2 段目（2026-12-06 本人「はい、進めて」。cf/v2/referral.mjs）。
-- 1) referrals: 1 件の紹介（紹介した家族 → 紹介された家族）。代表が体験生の登録や生徒の画面で結ぶ。
--    - 紹介された家族は 1 つの紹介だけ（取り消したものを除く）
--    - 入会（紹介された家族の最初の有料の月の請求の確定）は台帳に書かず、請求から読む
--    - 割引（紹介した家族の請求の −4,500 円の行）を入れた請求は rewardInvoiceId。請求を取り消すと空に戻る
--    - hold = 1 は「今は入れない」（代表が請求の確定の画面で外したもの）
CREATE TABLE referrals (
  id TEXT PRIMARY KEY,
  referrerFamilyId TEXT NOT NULL REFERENCES families(id),
  referredFamilyId TEXT NOT NULL REFERENCES families(id),
  source TEXT NOT NULL DEFAULT '',               -- web:<問い合わせ> / line:<相手> / manual
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'void')),
  hold INTEGER NOT NULL DEFAULT 0,
  rewardInvoiceId TEXT NOT NULL DEFAULT '',
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE UNIQUE INDEX referrals_referred ON referrals(referredFamilyId) WHERE status <> 'void';
CREATE INDEX referrals_referrer ON referrals(referrerFamilyId);

-- 2) 請求の内訳の種類に referralReward（ご紹介のお礼。金額はマイナス、feeId に referrals.id）を足す。
--    CHECK は後から変えられないので、同じ列のまま表を作り直して全部の行を写す（行は消さない。ほかの表から invoiceItems への参照は無い）。
CREATE TABLE invoiceItems_new (
  id TEXT PRIMARY KEY,
  invoiceId TEXT NOT NULL REFERENCES invoices(id),
  studentId TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('lesson', 'cancelFee', 'legacy', 'referralReward')),
  lessonId TEXT NOT NULL DEFAULT '',
  feeId TEXT NOT NULL DEFAULT '',
  planLineId TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL DEFAULT '',
  start TEXT NOT NULL DEFAULT '',
  minutes INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL DEFAULT '',
  lessonKind TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL,
  sortOrder INTEGER NOT NULL DEFAULT 0
);
INSERT INTO invoiceItems_new (id, invoiceId, studentId, kind, lessonId, feeId, planLineId, date, start, minutes, subject, lessonKind, label, amount, sortOrder)
  SELECT id, invoiceId, studentId, kind, lessonId, feeId, planLineId, date, start, minutes, subject, lessonKind, label, amount, sortOrder FROM invoiceItems;
DROP TABLE invoiceItems;
ALTER TABLE invoiceItems_new RENAME TO invoiceItems;
CREATE INDEX invoiceItems_invoice ON invoiceItems(invoiceId);
CREATE INDEX invoiceItems_line ON invoiceItems(planLineId);
