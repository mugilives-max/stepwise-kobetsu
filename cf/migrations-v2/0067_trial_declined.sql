-- 入塾見送り（cf/v2/trial-decline.mjs）。2026-12-26 本人「退会とは違うんじゃないかな。だって入塾すらしてないわけで」
-- 入塾の手続きをせずに終わった生徒。在籍の記号は退会と同じ 'left'（一覧・予定・知らせから外す決まりをそのまま使う）で、declinedOn があれば「入塾見送り」と読む
ALTER TABLE students ADD COLUMN declinedOn TEXT NOT NULL DEFAULT '';
ALTER TABLE students ADD COLUMN declineReason TEXT NOT NULL DEFAULT '';
