-- こちらから送る LINE の下書きを、家族ごとに何通も持てるようにする（docs/LINE.md 12 章。cf/v2/line-inbox.mjs）
-- 2027-01-02 本人「下書きを一つしか持っておけない状態を改めた方がいい」（別の用件の下書きを置くと、前の下書きが黙って入れ替わっていた）
-- 置いてある下書きはそのまま残る（行は消さない・書き換えない）。二度押しの 1 通は、行の ID を画面の confirm から作ることで守る
DROP INDEX IF EXISTS lineOutbox_open;
ALTER TABLE lineOutbox ADD COLUMN subject TEXT NOT NULL DEFAULT ''; -- 用件の短い名前（面談のお願い など。代表の画面で下書きを見分ける。家族には届かない）
