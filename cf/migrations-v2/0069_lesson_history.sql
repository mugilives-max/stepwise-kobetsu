-- 授業の履歴（cf/v2/lesson-history.mjs。2027-01-02 本人「実施済みにしちゃってるけど、間違えて取り消すみたいな時に、やっぱりそのログが残るような仕組みを」）。
-- 履歴の正本は今までどおり auditLog（追記だけ）。授業ごとに引けるように索引を足すだけで、表の中身は変えない
CREATE INDEX auditLog_target ON auditLog(target, id);
