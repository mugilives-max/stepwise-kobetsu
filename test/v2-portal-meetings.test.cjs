'use strict';
// 面談を保護者ページ・生徒ページの予定に出す（2026-12-04 本人「保護者から見れるように」「加えて生徒からも見える必要がありますね」）。
// 出すのは日時・長さ・形式・Meet のリンクだけ。題名と面談の記録は塾の中のメモなので出さない。ほかの家族・登録していない相手・取りやめた面談は出ない。
// 時計は 2026-10-02 12:00（日本時間）から始まる。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createV2 } = require('./helpers/v2-harness.cjs');

async function world() {
  const h = await createV2(); const auth = await h.owner();
  const family = async (name, email) => {
    const fam = (await h.ok('admin/families/create', { auth, name, email })).family;
    const parent = (await h.ok('family/invite/accept', { token: h.linkFrom((await h.ok('admin/families/invite', { auth, id: fam.id }), h.mails().at(-1))), password: 'family password 1' })).auth;
    return { fam, parent };
  };
  const student = async (fam, givenName) => {
    const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName, baseRate30: 1500, deliveryMode: 'in_person' })).student;
    return { kid, k: new URL(kid.link).searchParams.get('k') };
  };
  const a = await family('架空家', 'parent@example.invalid'), b = await family('別の家', 'other@example.invalid');
  const ichiro = await student(a.fam, '一郎'), hana = await student(a.fam, '花'), other = await student(b.fam, '次郎');
  return { h, auth, a, b, ichiro, hana, other };
}
const RANGE = { from: '2026-10-01', to: '2026-10-31' };
const SHOWN = ['date', 'deliveryMode', 'id', 'meetUrl', 'minutes', 'start', 'studentId'];

test('a family sees its own meetings on the schedule: date, time, form and Meet link only — never the title or the record', async () => {
  const { h, auth, a, b, ichiro } = await world();
  const id = (await h.ok('schedule/meetings/create', { auth, familyId: a.fam.id, studentId: ichiro.kid.id, date: '2026-10-06', start: '17:30', minutes: 60, deliveryMode: 'online', title: '保護者面談（塾の中のメモ）' })).id;
  await h.ok('meetings/records/save', { auth, meetingId: id, body: '塾の中だけの記録' });
  h.rows("update meetings set meetUrl = 'https://meet.example.invalid/abc' where id = ?", id);
  const mine = (await h.ok('family/schedule', { auth: a.parent, ...RANGE })).meetings;
  assert.deepEqual(mine, [{ id, studentId: ichiro.kid.id, date: '2026-10-06', start: '17:30', minutes: 60, deliveryMode: 'online', meetUrl: 'https://meet.example.invalid/abc' }]);
  assert.deepEqual(Object.keys(mine[0]).sort(), SHOWN, '題名・記録・担当は出さない');
  const whole = JSON.stringify(await h.ok('family/schedule', { auth: a.parent, ...RANGE }));
  assert.ok(!whole.includes('塾の中'), '題名も記録も、答えのどこにも入らない');
  assert.deepEqual((await h.ok('family/schedule', { auth: b.parent, ...RANGE })).meetings, [], 'ほかの家族には出ない');
  assert.equal(h.mails().filter(m => /面談/.test(m.subject + m.body)).length, 0, '面談でメールは増えない');
});

test('a student sees meetings tied to them and family meetings with no student; not a sibling\'s, not another family\'s', async () => {
  const { h, auth, a, b, ichiro, hana, other } = await world();
  const forIchiro = (await h.ok('schedule/meetings/create', { auth, familyId: a.fam.id, studentId: ichiro.kid.id, date: '2026-10-06', start: '17:30', minutes: 60 })).id;
  const forFamily = (await h.ok('schedule/meetings/create', { auth, familyId: a.fam.id, date: '2026-10-08', start: '19:00', minutes: 30 })).id;
  const forOther = (await h.ok('schedule/meetings/create', { auth, familyId: b.fam.id, studentId: other.kid.id, date: '2026-10-07', start: '18:00', minutes: 30 })).id;
  const seen = async k => (await h.ok('student/schedule', { k, ...RANGE })).meetings.map(m => m.id);
  assert.deepEqual(await seen(ichiro.k), [forIchiro, forFamily]);
  assert.deepEqual(await seen(hana.k), [forFamily], 'きょうだいの面談は出ない。生徒を決めていない家族の面談は出る');
  assert.deepEqual(await seen(other.k), [forOther]);
  const one = (await h.ok('student/schedule', { k: ichiro.k, ...RANGE })).meetings[0];
  assert.deepEqual(Object.keys(one).sort(), SHOWN);
  assert.deepEqual((await h.ok('family/schedule', { auth: a.parent, ...RANGE })).meetings.map(m => m.id), [forIchiro, forFamily], '保護者には家族の面談がみな出る');
  // 家族は合っていても、ほかの家族の生徒に結びつけた面談は、その生徒に出ない
  h.rows('update meetings set studentId = ? where id = ?', other.kid.id, forIchiro);
  assert.deepEqual(await seen(other.k), [forOther]);
});

test('a meeting can only be tied to a student of the same family', async () => {
  const { h, auth, a, hana, other } = await world();
  assert.equal((await h.call('schedule/meetings/create', { auth, familyId: a.fam.id, studentId: other.kid.id, date: '2026-10-06', start: '17:30', minutes: 60 })).error.code, 'notFound');
  assert.equal(h.rows('select count(*) n from meetings')[0].n, 0);
  await h.ok('schedule/meetings/create', { auth, familyId: a.fam.id, studentId: hana.kid.id, date: '2026-10-06', start: '17:30', minutes: 60 });
  const src = fs.readFileSync(path.join(__dirname, '..', 'staff/schedule.js'), 'utf8');
  assert.match(src, /name="studentId">\$\{meetingKidOptions/, '代表の面談の登録に生徒の欄がある');
});

test('cancelled meetings, meetings with unregistered people and meetings outside the range do not show', async () => {
  const { h, auth, a, ichiro } = await world();
  const gone = (await h.ok('schedule/meetings/create', { auth, familyId: a.fam.id, studentId: ichiro.kid.id, date: '2026-10-06', start: '17:30', minutes: 60 })).id;
  await h.ok('schedule/meetings/create', { auth, withName: '田中さん（体験前）', date: '2026-10-06', start: '16:00', minutes: 60 });
  await h.ok('schedule/meetings/create', { auth, familyId: a.fam.id, date: '2026-12-06', start: '17:30', minutes: 60 });
  assert.equal((await h.ok('family/schedule', { auth: a.parent, ...RANGE })).meetings.length, 1);
  await h.ok('schedule/meetings/cancel', { auth, id: gone });
  assert.deepEqual((await h.ok('family/schedule', { auth: a.parent, ...RANGE })).meetings, []);
  assert.deepEqual((await h.ok('student/schedule', { k: ichiro.k, ...RANGE })).meetings, []);
  assert.equal((await h.ok('family/schedule', { auth: a.parent, from: '2026-12-01', to: '2026-12-31' })).meetings.length, 1);
});

test('the family and student pages draw meetings from the shared parts, with no button that changes anything', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const ui = read('assets/v2/portal-ui.js');
  assert.match(ui, /export function meetingSheet/);
  const from = ui.indexOf('export function meetingRow'), part = ui.slice(from, ui.indexOf('// 次の授業', from));
  assert.deepEqual([...part.matchAll(/data-action="([^"]+)"/g)].map(x => x[1]), ['meeting'], '面談にあるのは、開いて見る操作だけ');
  assert.ok(!/title|record/.test(part), '題名・記録を描かない');
  for (const f of ['family/app.js', 'student/app.js']) { const s = read(f); assert.match(s, /meetingSheet/); assert.match(s, /meetings/); }
  const v = s => (/portal-ui\.js\?v=([0-9a-z-]+)/.exec(s) || [])[1];
  assert.equal(v(read('family/app.js')), v(read('student/app.js')), '共通の部品は同じ版で読む');
});
