'use strict';
// 生徒の概要の「今週の授業」: 7 日分のカレンダーと、合計・科目ごとのコマ数
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const load = () => import('data:text/javascript,' + encodeURIComponent(fs.readFileSync('staff/student-week.js', 'utf8').replace(/'\/assets\/v2\/holidays\.js\?v=[\w-]+'/, JSON.stringify('data:text/javascript,' + encodeURIComponent(fs.readFileSync('assets/v2/holidays.js', 'utf8'))))));
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const l = (id, date, start, subject, status, kind = '通常') => ({ id, date, start, subject, status, kind });
const world = (past, upcoming) => ({ today: '2026-11-05', student: { id: 's1' }, past, upcoming });

test('the week runs Sunday to Saturday like the month calendar, across a month end', async () => {
  const { weekDates } = await load();
  assert.deepEqual(weekDates('2026-11-05'), ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07']);
  assert.equal(weekDates('2026-11-01')[0], '2026-11-01');
  assert.equal(weekDates('2026-11-07')[6], '2026-11-07');
  assert.deepEqual([weekDates('2026-12-31')[0], weekDates('2026-12-31')[6]], ['2026-12-27', '2027-01-02']);
});

test('finished and coming lessons of this week are counted by subject; rests, cancellations and other weeks are not', async () => {
  const { weekBox } = await load();
  const h = weekBox(esc, world(
    [l('a', '2026-11-02', '17:00', '数学', 'done'), l('b', '2026-11-03', '17:00', '英語', 'rested'), l('c', '2026-11-04', '17:00', '英語', 'cancelled'), l('d', '2026-10-31', '17:00', '英語', 'done')],
    [l('e', '2026-11-05', '16:20', '英語', 'decided'), l('f', '2026-11-06', '19:30', '数学', 'proposed', '演習'), l('g', '2026-11-08', '10:00', '数学', 'decided')],
  ));
  assert.match(h, /<strong>3<\/strong>コマ/);
  assert.match(h, /数学 <b>2<\/b>/);
  assert.match(h, /英語 <b>1<\/b>/);
  assert.match(h, /調整中 1/);
  assert.match(h, /wk-d today/);
  assert.match(h, /wk-l tent"[^>]*><b>19:30<\/b>数学<small>演習<\/small>/);
  assert.match(h, /wk-l done"/);
  assert.match(h, /次の授業<\/span><b>11\/5（木）16:20<\/b>/, '次の授業はいつも出す（2026-11-27 本人「目立つように」）');
});

test('a lesson in both lists counts once, and an empty week points to the next lesson', async () => {
  const { weekBox, weekLessons } = await load();
  const same = l('a', '2026-11-05', '16:20', '英語', 'decided');
  assert.equal(weekLessons(world([same], [same])).length, 1);
  const h = weekBox(esc, world([], [l('g', '2026-11-12', '10:00', '数学', 'decided')]));
  assert.match(h, /<strong>0<\/strong>コマ/);
  assert.match(h, /次の授業<\/span><b>11\/12（木）10:00<\/b><span>数学/);
});

test('moving by a week shifts the dates across a month end, and today stays this week', async () => {
  const { weekDates } = await load();
  assert.equal(weekDates('2026-11-05', 1)[0], '2026-11-08');
  assert.equal(weekDates('2026-11-05', -1)[6], '2026-10-31');
  assert.deepEqual(weekDates('2026-11-05', 0), weekDates('2026-11-05'));
});

test('another week shows its own lessons and name, and offers the way back to this week', async () => {
  const { weekBox } = await load();
  const x = world([], [l('e', '2026-11-05', '16:20', '英語', 'decided')]);
  const next = weekBox(esc, x, { off: 1, lessons: [l('g', '2026-11-08', '10:00', '数学', 'decided'), l('h', '2026-11-09', '10:00', '英語', 'cancelled')] });
  assert.match(next, /<h2>来週の授業<\/h2>/);
  assert.match(next, /<strong>1<\/strong>コマ/);
  assert.match(next, /数学 <b>1<\/b>/);
  assert.doesNotMatch(next, /wk-d today/);
  assert.match(next, /data-action="wk-move" data-n="0">今週</);
  assert.match(weekBox(esc, x, { off: -1, lessons: [] }), /<h2>先週の授業<\/h2>/);
  const far = weekBox(esc, x, { off: 3, lessons: [] });
  assert.match(far, /<h2>3週間後の授業<\/h2>/);
  assert.match(far, /<b>11\/22〜11\/28<\/b>/);
  assert.match(weekBox(esc, x, { off: -2, lessons: [] }), /<h2>2週間前の授業<\/h2>/);
  const now = weekBox(esc, x);
  assert.match(now, /<h2>今週の授業<\/h2>/);
  assert.match(now, /data-n="-1" aria-label="1週間前"/);
  assert.match(now, /data-n="1" aria-label="1週間後"/);
  assert.match(now, /<div class="wk-cal"><div class="wk-bar"><button[^>]*data-n="-1"[^>]*>‹<\/button><div class="wk-range"><b>11\/1〜11\/7<\/b><\/div><button[^>]*data-n="1"[^>]*>›<\/button><\/div><div class="wk-days">/, '‹ › は予定表の頭で週の日付を挟む');
  assert.doesNotMatch(now, /data-n="0"/);
});

test('a week still loading does not claim zero lessons, and a failed read says so', async () => {
  const { weekBox } = await load();
  const x = world([], []);
  const loading = weekBox(esc, x, { off: 2 });
  assert.match(loading, /読み込んでいます/);
  assert.doesNotMatch(loading, /コマ/);
  assert.match(weekBox(esc, x, { off: 2, error: '読めませんでした' }), /notice error">読めませんでした/);
});
