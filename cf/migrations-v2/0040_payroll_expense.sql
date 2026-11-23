-- 給与の立替・交通費を賃金の調整と分ける（2026-11-23 本人決定。10 月分の給与で、例外の勤務・支払いを残す道が要ると分かったため）。cf/v2/payroll.mjs
-- payrollAdjustments.kind: wage（賃金の調整。総支給額に入り、源泉徴収の元になる）/ expense（立替・交通費。賃金でない）
-- 立替・交通費は総支給額に入れず、源泉徴収のあとに足す: net = gross − withholding + expenseAmount
-- 例外の勤務（見学・研修、途中の交代、授業以外の仕事）は金額の調整でなく勤務実績（workDays。0028）の区間で入れる
ALTER TABLE payrollAdjustments ADD COLUMN kind TEXT NOT NULL DEFAULT 'wage' CHECK (kind IN ('wage', 'expense'));
ALTER TABLE payrollMonths ADD COLUMN expenseAmount INTEGER NOT NULL DEFAULT 0;

-- 明細の行に expense を足す。CHECK を変えるため表を作り直す（payrollItems を参照する表・トリガーはない。workDayId は 0028 で足した列）
CREATE TABLE payrollItems_new (
  id TEXT PRIMARY KEY,
  payrollId TEXT NOT NULL REFERENCES payrollMonths(id),
  kind TEXT NOT NULL CHECK (kind IN ('lesson', 'meeting', 'prep', 'adjust', 'expense')),
  lessonId TEXT NOT NULL DEFAULT '',
  meetingId TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL DEFAULT '',
  start TEXT NOT NULL DEFAULT '',
  minutes INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  rate INTEGER NOT NULL DEFAULT 0,
  amount INTEGER NOT NULL,
  sortOrder INTEGER NOT NULL DEFAULT 0,
  workDayId TEXT NOT NULL DEFAULT ''
);
INSERT INTO payrollItems_new (id, payrollId, kind, lessonId, meetingId, date, start, minutes, label, rate, amount, sortOrder, workDayId)
  SELECT id, payrollId, kind, lessonId, meetingId, date, start, minutes, label, rate, amount, sortOrder, workDayId FROM payrollItems;
DROP TABLE payrollItems;
ALTER TABLE payrollItems_new RENAME TO payrollItems;
CREATE INDEX payrollItems_payroll ON payrollItems(payrollId);
