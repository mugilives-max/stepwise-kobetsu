'use strict';
// 生徒のこと（志望校・部活など）と面談の記録（2026-11-27 本人）。cf/v2/profile.mjs・mcp-writes.mjs の 19〜21
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

async function world() {
  const h = await createV2(); const auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】架空', givenName: '一郎', grade: '中3', baseRate30: 1500 })).student;
  const sib = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】架空', givenName: '花子', grade: '中1', baseRate30: 1500 })).student;
  const tAuth = await h.staffWith(auth, ['teacher'], 't@example.invalid'), t = (await h.ok('staff/me', { auth: tAuth })).me;
  await h.ok('schedule/lessons/create', { auth, studentId: kid.id, date: '2026-10-02', start: '17:00', minutes: 60, subject: '数学', deliveryMode: 'in_person', staffId: t.id, force: true });
  return { h, auth, fam, kid, sib, tAuth };
}

test('school goals keep the old choice as a past goal; the profile is shown to managers and the assigned teacher, written by managers only', async () => {
  const { h, auth, kid, sib, tAuth } = await world();
  let p = (await h.ok('students/goals/save', { auth, studentId: kid.id, rank: 1, school: '越谷北高校', note: '学校の面談で難しいかも', since: '2026-09-01' })).profile;
  assert.deepEqual(p.goals.map(g => [g.rankLabel, g.school]), [['第1志望', '越谷北高校']]);
  await h.ok('students/goals/save', { auth, studentId: kid.id, rank: 9, school: '私立A高校' });
  p = (await h.ok('students/goals/save', { auth, studentId: kid.id, rank: 1, school: '春日部東高校', note: '見学で好印象', since: '2026-11-20' })).profile;
  assert.deepEqual(p.goals.map(g => [g.rankLabel, g.school]), [['第1志望', '春日部東高校'], ['併願', '私立A高校']], '併願は残る');
  assert.deepEqual(p.past.map(g => [g.school, g.since, g.endedOn]), [['越谷北高校', '2026-09-01', '2026-11-20']], '前の第1志望は前の志望として残る');
  const a = p.goals.find(g => g.rank === 9);
  p = (await h.ok('students/goals/save', { auth, studentId: kid.id, id: a.id, school: '私立A高校（単願）', note: 'x' })).profile;
  assert.equal(p.goals[1].school, '私立A高校（単願）');
  p = (await h.ok('students/goals/end', { auth, id: a.id, endedOn: '2026-11-25' })).profile;
  assert.deepEqual([p.goals.length, p.past[0].school], [1, '私立A高校（単願）']);
  assert.equal((await h.call('students/goals/end', { auth, id: a.id })).error.code, 'alreadyPast');
  assert.equal((await h.call('students/goals/save', { auth, studentId: kid.id, rank: 4, school: 'x' })).error.code, 'badRank');
  assert.equal((await h.call('students/goals/save', { auth, studentId: kid.id, rank: 1, school: '' })).error.code, 'needSchool');
  p = (await h.ok('students/goals/delete', { auth, id: a.id })).profile;
  assert.equal(p.past.length, 1);
  assert.equal((await h.ok('students/profile/save', { auth, studentId: kid.id, note: ' 部活: 吹奏楽部（引退は7月）\n看護師になりたい ' })).profile.note, '部活: 吹奏楽部（引退は7月）\n看護師になりたい');

  const hub = await h.ok('students/hub', { auth, studentId: kid.id });
  assert.deepEqual([hub.profile.goals[0].school, hub.profile.note.slice(0, 3)], ['春日部東高校', '部活:']);
  const th = await h.ok('students/hub', { auth: tAuth, studentId: kid.id });
  assert.deepEqual([th.profile.goals[0].school, th.profile.past[0].school], ['春日部東高校', '越谷北高校'], '担当の講師も見られる');
  assert.equal(th.meetingLog, undefined, '面談の記録は講師に出さない');
  assert.equal((await h.call('students/hub', { auth: tAuth, studentId: sib.id })).error.code, 'forbidden', '担当でない生徒は見られない');
  for (const [route, body] of [['students/goals/save', { studentId: kid.id, rank: 2, school: 'x' }], ['students/profile/save', { studentId: kid.id, note: 'x' }], ['meetings/records/save', { studentId: kid.id, date: '2026-11-01', body: 'x' }]])
    assert.equal((await h.call(route, { auth: tAuth, ...body })).error.code, 'forbidden', route + ' は教室管理者だけ');
  assert.deepEqual((await h.ok('students/hub', { auth, studentId: sib.id })).profile, { note: '', goals: [], past: [] }, '兄弟には混ざらない');
});

test('meeting records attach to a scheduled meeting or are added directly, and list per family newest first for managers only', async () => {
  const { h, auth, fam, kid, sib } = await world();
  const m = (await h.ok('schedule/meetings/create', { auth, familyId: fam.id, studentId: kid.id, date: '2026-11-29', start: '17:50', minutes: 60, title: '保護者面談' })).id;
  let hub = await h.ok('students/hub', { auth, studentId: kid.id });
  assert.deepEqual(hub.meetingLog.map(x => [x.kind, x.date, x.title, x.body]), [['meeting', '2026-11-29', '保護者面談', '']], '記録の無い予定の面談も出す');
  let log = (await h.ok('meetings/records/save', { auth, meetingId: m, body: '春日部東を第1志望に' })).log;
  assert.equal(log[0].body, '春日部東を第1志望に');
  const rid = log[0].id;
  log = (await h.ok('meetings/records/save', { auth, meetingId: m, body: '春日部東を第1志望に。福地先生が同席' })).log;
  assert.deepEqual([log.length, log[0].id, log[0].version], [1, rid, 2], '1 つの面談に 1 つの記録を書き直す');
  log = (await h.ok('meetings/records/save', { auth, studentId: sib.id, date: '2026-11-10', title: '電話', body: '母から。北辰の申し込み' })).log;
  log = (await h.ok('meetings/records/save', { auth, familyId: fam.id, date: '2026-12-01', title: '立ち話', body: '送迎のとき' })).log;
  assert.deepEqual(log.map(x => [x.date, x.title]), [['2026-12-01', '立ち話'], ['2026-11-29', '保護者面談'], ['2026-11-10', '電話']], '家族の記録を新しい順に');
  hub = await h.ok('students/hub', { auth, studentId: sib.id });
  assert.equal(hub.meetingLog.length, 3, '兄弟の画面にも家族の記録が出る');
  const direct = log.find(x => x.title === '電話');
  log = (await h.ok('meetings/records/save', { auth, id: direct.id, date: '2026-11-11', title: '電話', body: '母から。北辰の申し込み済み', version: direct.version })).log;
  assert.equal(log.find(x => x.id === direct.id).date, '2026-11-11');
  assert.equal((await h.call('meetings/records/save', { auth, id: direct.id, body: 'x', version: 1 })).error.code, 'conflict');
  assert.equal((await h.call('meetings/records/save', { auth, familyId: fam.id, date: '2026-12-01', body: ' ' })).error.code, 'needBody');
  assert.equal((await h.call('meetings/records/save', { auth, familyId: fam.id, body: 'x' })).error.code, 'badDate');
  // 予定の画面の面談に記録がつく
  const range = await h.ok('schedule/staff/range', { auth, from: '2026-11-29', to: '2026-11-29' });
  assert.equal(range.meetings[0].record.body, '春日部東を第1志望に。福地先生が同席');
  log = (await h.ok('meetings/records/delete', { auth, id: direct.id })).log;
  assert.equal(log.length, 2);
  // 取りやめた面談は出さない
  await h.ok('schedule/meetings/cancel', { auth, id: m });
  assert.deepEqual((await h.ok('students/hub', { auth, studentId: kid.id })).meetingLog.map(x => x.title), ['立ち話']);
});

test('MCP: the conversation AI writes the profile, goals and meeting records with a dry run; the clerk key only reads', async () => {
  const { h, auth, kid, fam } = await world();
  const WKEY = 'w'.repeat(40), RKEY = 'r'.repeat(40), CKEY = 'k'.repeat(40);
  h.env.V2_SERVICE_WRITE_KEY = WKEY; h.env.V2_SERVICE_KEY = RKEY; h.env.V2_CLERK_KEY = CKEY;
  const w = (route, body = {}) => h.call(route, { ...body, serviceWriteKey: WKEY });
  const wok = async (route, body = {}) => { const r = await w(route, body); assert.equal(r.ok, true, route + ' ' + JSON.stringify(r)); return r; };

  const pd = await wok('mcp/students/profile', { studentId: kid.id, note: '吹奏楽部', dryRun: true });
  assert.deepEqual([pd.before, pd.after, pd.mails], ['', '吹奏楽部', 0]);
  assert.equal(h.rows(`select profileNote from students where id = '${kid.id}'`)[0].profileNote, '');
  assert.equal((await wok('mcp/students/profile', { studentId: kid.id, note: '吹奏楽部', requestId: 'req-prof-0001' })).after, '吹奏楽部');
  assert.equal((await w('mcp/students/profile', { studentId: kid.id, dryRun: true })).error.code, 'needNote');

  await wok('mcp/students/goals', { studentId: kid.id, action: 'add', rank: 1, school: '越谷北高校', since: '2026-09-01', requestId: 'req-goal-0001' });
  const gd = await wok('mcp/students/goals', { studentId: kid.id, action: 'add', rank: 1, school: '春日部東高校', note: '見学で好印象', since: '2026-11-20', dryRun: true });
  assert.deepEqual([gd.added.school, gd.becomesPast.map(g => g.school), gd.current.map(g => g.school)], ['春日部東高校', ['越谷北高校'], ['越谷北高校']], 'dry run で前の志望になるものを見せる');
  const g = await wok('mcp/students/goals', { studentId: kid.id, action: 'add', rank: 1, school: '春日部東高校', note: '見学で好印象', since: '2026-11-20', requestId: 'req-goal-0002' });
  assert.deepEqual([g.goals.map(x => x.school), g.past.map(x => x.school)], [['春日部東高校'], ['越谷北高校']]);
  assert.equal((await wok('mcp/students/goals', { studentId: kid.id, action: 'add', rank: 1, school: '春日部東高校', note: '見学で好印象', since: '2026-11-20', requestId: 'req-goal-0002' })).repeated, true);
  const up = await wok('mcp/students/goals', { studentId: kid.id, action: 'update', goalId: g.goals[0].id, note: '見学で好印象。福地先生の出身校', requestId: 'req-goal-0003' });
  assert.equal(up.goals[0].note, '見学で好印象。福地先生の出身校');
  assert.equal((await w('mcp/students/goals', { studentId: kid.id, action: 'drop', dryRun: true })).error.code, 'badAction');

  const m = (await h.ok('schedule/meetings/create', { auth, familyId: fam.id, studentId: kid.id, date: '2026-11-29', start: '17:50', minutes: 60, title: '保護者面談' })).id;
  const md = await wok('mcp/meetings/record', { meetingId: m, body: '第1志望は春日部東', dryRun: true });
  assert.deepEqual([md.target.meetingId, md.before, md.after, md.mails], [m, '', '第1志望は春日部東', 0]);
  assert.equal(h.rows('select count(*) n from meetingRecords')[0].n, 0, 'dry run は書かない');
  await wok('mcp/meetings/record', { meetingId: m, body: '第1志望は春日部東', requestId: 'req-mrec-0001' });
  const direct = await wok('mcp/meetings/record', { studentId: kid.id, date: '2026-11-27', title: '電話', body: '母から面談の確認', requestId: 'req-mrec-0002' });
  assert.deepEqual(direct.log.map(x => x.title), ['保護者面談', '電話']);
  assert.equal((await w('mcp/meetings/record', { studentId: kid.id, title: '電話', body: 'x', dryRun: true })).error.code, 'badDate');

  // 事務員の鍵: 書けない。読む鍵の get_student（students/hub）には出る
  for (const route of ['mcp/students/profile', 'mcp/students/goals', 'mcp/meetings/record'])
    assert.equal((await h.call(route, { clerkKey: CKEY, studentId: kid.id, note: 'x', dryRun: true })).ok, false, route);
  const read = await h.ok('students/hub', { serviceKey: RKEY, studentId: kid.id });
  assert.deepEqual([read.profile.goals[0].school, read.profile.note, read.meetingLog.length], ['春日部東高校', '吹奏楽部', 2]);
});
