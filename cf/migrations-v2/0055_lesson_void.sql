-- 登録の取り消し（2026-12-05 本人「お休みというよりも、登録自体を取り消す経路を作った方がよさそう」）。
-- 生徒が休んだ記録（お休み・キャンセル）とは別に、「この登録は無かったことにする」（間違って入れた・来ないことになった）を表す。
-- 行は消さない。status は rested（請求・回数・給与に数えない。今までのお休みと同じ扱いなので、お金の計算は変えない）にして、
-- 取り消した印をここに持つ。保護者・生徒のページには出さない。管理画面で「登録に戻す」と voidedFrom の状態に戻る（cf/v2/schedule.mjs）。
ALTER TABLE lessons ADD COLUMN voidedAt TEXT NOT NULL DEFAULT '';   -- 取り消した時刻（空 = 取り消していない）
ALTER TABLE lessons ADD COLUMN voidedBy TEXT NOT NULL DEFAULT '';   -- staff:<id>
ALTER TABLE lessons ADD COLUMN voidReason TEXT NOT NULL DEFAULT ''; -- 理由（任意。塾の中だけ）
ALTER TABLE lessons ADD COLUMN voidedFrom TEXT NOT NULL DEFAULT ''; -- 取り消す前の status（proposed / decided / done）
