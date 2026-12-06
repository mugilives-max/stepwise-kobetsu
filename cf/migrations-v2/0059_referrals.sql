-- 紹介制度の 1 段目（cf/v2/referral.mjs。2026-11-24 本人が中身を決め、12/6「紹介制度の整備をやりたい」）。足すだけ。お金の計算は変えない。
-- referralCodes：家族ごとの紹介の印（でたらめな 8 文字。印から家族の名前・生徒は分からない）。保護者か生徒が紹介のページを開いたときに作る
-- webInquiries.refFamilyId / refCode：紹介のリンクから届いた問い合わせに、どの家族の紹介かを残す（代表の画面の「LINE の連絡」に出す）
CREATE TABLE referralCodes (
  familyId TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  createdAt TEXT NOT NULL
);
ALTER TABLE webInquiries ADD COLUMN refFamilyId TEXT NOT NULL DEFAULT '';
ALTER TABLE webInquiries ADD COLUMN refCode TEXT NOT NULL DEFAULT '';
