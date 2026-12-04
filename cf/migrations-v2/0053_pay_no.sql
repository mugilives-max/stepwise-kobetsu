-- 振込番号（2026-12-04 本人「来月から振込名義の頭に識別のための番号とかを入力してもらうといいかもしれない」→「12月分から作る」）。cf/v2/bank-credits.mjs
-- families.payNo: 家族ごとの 4 桁の番号（1001 から順に。初めて 12 月分以降の請求を確定したときに決める）。変えない
-- invoices.payNo: 確定のときの番号の写し（請求書・お知らせ・保護者ページに「振込名義の頭に番号を」と載せる。11 月分までの請求は空）
ALTER TABLE families ADD COLUMN payNo TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX families_payNo ON families(payNo) WHERE payNo <> '';
ALTER TABLE invoices ADD COLUMN payNo TEXT NOT NULL DEFAULT '';
