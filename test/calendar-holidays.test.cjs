'use strict';
// 祝日の表（assets/v2/holidays.js）と、代表・講師／保護者・生徒の予定表での出し方
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const url = code => 'data:text/javascript,' + encodeURIComponent(code);
const read = f => fs.readFileSync(f, 'utf8');
const table = url(read('assets/v2/holidays.js'));
const withTable = f => import(url(read(f).replace(/'\/assets\/v2\/holidays\.js\?v=[\w-]+'/, JSON.stringify(table))));
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

test('official holidays include substitute, citizen holiday, and historical moved dates', async () => {
  const { holidayName } = await import(table);
  for (const [date, name] of [['2026-09-21', '敬老の日'], ['2026-09-22', '国民の休日'], ['2026-09-23', '秋分の日'], ['2026-05-06', '振替休日'], ['2027-01-11', '成人の日'], ['2027-03-21', '春分の日'], ['2027-03-22', '振替休日'], ['2021-07-23', 'スポーツの日'], ['2026-09-24', '']]) assert.equal(holidayName(date), name, date);
});

test('the payday calendar on the API side agrees with the same official dates', async () => {
  const { HOLIDAYS } = await import(table), { bankClosed, calendarKnown } = await import('../cf/v2/bank-calendar.mjs');
  for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2029, 0, 1); t += 864e5) {
    const d = new Date(t).toISOString().slice(0, 10), wd = new Date(t).getUTCDay();
    if (!calendarKnown(Number(d.slice(0, 4))) || wd === 0 || wd === 6 || ['01-02', '01-03', '12-31'].includes(d.slice(5))) continue;
    assert.equal(bankClosed(d), !!HOLIDAYS[d], d);
  }
});

for (const wide of [false, true]) test(`family and student month: the name sits beside the date and takes no lesson row (${wide ? 'PC' : 'phone'})`, async () => {
  globalThis.matchMedia = () => ({ matches: !wide });
  const { monthCalendar } = await withTable('assets/v2/calendar.js');
  const cal = monthCalendar({ today: '2027-01-02' }), n = wide ? 6 : 3;
  const html = cal.html(esc, { cell: d => ({ lines: ['2027-01-11', '2027-01-12'].includes(d) ? Array.from({ length: n }, (_, i) => `<i>${i}</i>`) : [], count: n }), day: (d, first) => cal.dayHead(d, first) });
  const cell = d => html.match(new RegExp(`<button[^>]*data-date="${d}"[^]*?</button>`))[0];
  assert.match(cell('2027-01-11'), /num hol">11<\/span><span class="hol-name">成人の日</);
  assert.match(cell('2027-01-11'), /aria-label="1\/11\(月\) 成人の日 予定/);
  for (const d of ['2027-01-11', '2027-01-12']) { assert.equal(cell(d).match(/<i>/g).length, n, d); assert.doesNotMatch(cell(d), /class="more"/); }
  assert.doesNotMatch(cell('2027-01-12'), /hol/);
  assert.match(cal.dayHead('2027-03-21', true), /3\/21\(日\)<\/strong><span class="hol-name">春分の日/);
  assert.match(cal.dayHead('2027-03-22', false), /3\/22\(月\)<span class="hol-name">振替休日/);
  assert.doesNotMatch(html, /祝日はまだ/);
  cal.month = '2099-01'; assert.match(cal.html(esc, { cell: () => null, day: () => '' }), /この年の祝日はまだ入っていません/);
});

test('week views of the students, families and staff show the holiday name', async () => {
  const { portalWeekBox } = await withTable('assets/v2/week-view.js'), { classWeekBox, weekBox } = await withTable('staff/student-week.js');
  const boxes = [portalWeekBox(esc, '2027-01-11', { lessons: [] }), classWeekBox(esc, '2027-01-11', { lessons: [] }), weekBox(esc, { today: '2027-01-11', student: { id: 's' }, past: [], upcoming: [] })];
  for (const h of boxes) { assert.match(h, /wk-d today hol"[^]*?1\/11<\/div><span class="hol-name">成人の日/); assert.equal(h.match(/hol-name/g).length, 1); }
});

test('the staff month uses the same table, and no screen keeps its own', () => {
  const staff = read('staff/schedule.js');
  assert.match(staff, /\$\{dayNum\(d\)\}\$\{shown/); assert.match(staff, /<strong>\$\{mdw\(d\)\}<\/strong>\$\{holidayTag\(d\)\}/);
  for (const f of ['assets/calendar.js', 'assets/v2/calendar.js', 'assets/v2/week-view.js', 'staff/schedule.js', 'staff/student-week.js']) assert.doesNotMatch(read(f), /成人の日/, f);
});
