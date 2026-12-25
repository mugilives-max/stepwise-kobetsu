-- 授業料の支払いの知らせ（cf/v2/pay-remind.mjs）。2026-12-25 本人「授業料支払いのリマインド機能がほしい」→ 期限の 5 日前は自動、期限を過ぎたら代表が押す
-- 送った知らせを 1 回 1 行。同じ請求に、期限前（before）は 1 回だけ、期限後（overdue）は 1 日 1 回まで
CREATE TABLE payReminds (
  invoiceId TEXT NOT NULL,
  kind TEXT NOT NULL,          -- before | overdue
  day TEXT NOT NULL,           -- before は支払期限の日、overdue は送った日（YYYY-MM-DD）
  familyId TEXT NOT NULL,
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  PRIMARY KEY (invoiceId, kind, day)
);
