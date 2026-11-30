'use strict';
// 事務員（AI）の鍵・実行記録・お願い（docs/CLERK.md、cf/v2/clerk.mjs、0041_clerk_notes.sql）。生徒・宛先はすべて架空（example.invalid）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const RKEY = 'r'.repeat(40), WKEY = 'w'.repeat(40), CKEY = 'c'.repeat(40);
async function world() {
  const h = await createV2(); const auth = await h.owner();
  h.env.V2_SERVICE_KEY = RKEY; h.env.V2_SERVICE_WRITE_KEY = WKEY; h.env.V2_CLERK_KEY = CKEY;
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】青木さん', email: 'aoki@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】青木', givenName: '一郎', grade: '中3', baseRate30: 1500 })).student;
  const clerk = (route, body = {}) => h.call(route, { ...body, clerkKey: CKEY });
  const cok = async (route, body = {}) => { const r = await clerk(route, body); assert.equal(r.ok, true, route + ' ' + JSON.stringify(r)); return r; };
  return { h, auth, kid, clerk, cok };
}
const item = (key, studentId, date, start) => ({ key, studentId, date, start, minutes: 90, subject: '英語', deliveryMode: 'in_person' });

test('clerk key: drafts, fixes, previews and notes pass; mail and parent-visible routes and general APIs are refused', async () => {
  const { h, auth, kid, clerk, cok } = await world();
  const saved = await cok('mcp/lessons/save', { requestId: 'clerk-save-0001', items: [item('k1', kid.id, '2026-10-20', '17:00')] });
  const id = saved.items[0].lessonId;
  assert.equal(h.rows(`select status from lessons where id = '${id}'`)[0].status, 'held', '下書きで保存');
  await cok('mcp/lessons/fix', { lessonId: id, version: 1, start: '18:00' });
  await cok('mcp/notices/preview', { lessonIds: [id], studentIds: [kid.id] });
  for (const route of ['mcp/notices/send', 'mcp/lessons/show', 'mcp/lessons/reschedule', 'mcp/lessons/rest', 'mcp/contacts/resolve', 'mcp/trials/create', 'schedule/lessons/decide', 'home/today'])
    assert.equal((await clerk(route, { lessonIds: [id] })).error.code, 'service', route + ' は事務員の鍵では通さない');
  assert.equal((await h.call('mcp/lessons/get', { clerkKey: 'x'.repeat(40), lessonIds: [id] })).error.code, 'badKey');
  h.env.V2_CLERK_KEY = WKEY;
  assert.equal((await h.call('mcp/lessons/get', { clerkKey: WKEY, lessonIds: [id] })).error.code, 'badKey', '書き込みの鍵と同じ値は事務員の鍵にならない');
  h.env.V2_CLERK_KEY = RKEY;
  assert.equal((await h.call('mcp/lessons/get', { clerkKey: RKEY, lessonIds: [id] })).error.code, 'badKey', '読み取りの鍵と同じ値も');
  delete h.env.V2_CLERK_KEY;
  assert.equal((await h.call('mcp/lessons/get', { clerkKey: CKEY, lessonIds: [id] })).error.code, 'badKey', '鍵が無ければ誰も入れない');
  assert.equal(h.mails().filter(m => m.to === 'aoki@example.invalid' && /日程/.test(m.subject)).length, 0, '保護者にメールは届かない');
  void auth;
});

test('notes: asks show on the owner home without a cap, same key rewrites, dismissed keys stay quiet, did goes to the log', async () => {
  const { h, auth, kid, cok } = await world();
  const asks = Array.from({ length: 7 }, (_, i) => ({ kind: 'ask', key: 'unconfirmed:l' + i, title: '確定していない授業 ' + i, body: '明日の授業', recommend: '確定する', link: '#schedule/todo', studentId: kid.id }));
  const w = await cok('mcp/clerk/notes/write', { items: [...asks, { kind: 'did', title: '下書きの時刻を直した' }] });
  assert.deepEqual([...new Set(w.items.map(x => x.result))], ['created']);
  let home = await h.ok('home/today', { auth });
  assert.equal(home.clerk.length, 7, '上限なし（2026-11-27 本人）');
  const again = await cok('mcp/clerk/notes/write', { items: [{ ...asks[0], body: '今日の授業になった' }] });
  assert.equal(again.items[0].result, 'updated');
  home = await h.ok('home/today', { auth });
  assert.equal(home.clerk.length, 7);
  assert.equal(home.clerk.find(x => x.key === 'unconfirmed:l0').body, '今日の授業になった');
  // 代表が済み・見送り
  await h.ok('clerk/notes/close', { auth, ids: [home.clerk[0].id], status: 'done' });
  await h.ok('clerk/notes/close', { auth, ids: [home.clerk.find(x => x.key === 'unconfirmed:l1').id], status: 'dismissed' });
  home = await h.ok('home/today', { auth });
  assert.equal(home.clerk.length, 5);
  const back = await cok('mcp/clerk/notes/write', { items: [asks[0], asks[1]] });
  assert.deepEqual(back.items.map(x => x.result), ['created', 'dismissedBefore'], '済みは事情が戻れば出し直せる。見送りは出し直さない');
  // 事務員が片づいたものを済みにする
  const list = await cok('mcp/clerk/notes/list', {});
  assert.equal(list.asks.length, 6);
  assert.ok(list.log.some(x => x.kind === 'did' && x.status === 'done'));
  await cok('mcp/clerk/notes/close', { ids: [list.asks[0].id] });
  assert.equal((await h.ok('clerk/notes/list', { auth })).asks.length, 5);
  // 外の場所へのリンクは書けない
  const bad = await cok('mcp/clerk/notes/write', { items: [{ kind: 'ask', title: 'x', link: 'https://example.invalid' }] });
  assert.equal(bad.items[0].result, 'invalid');
  // 講師には出ない
  const tAuth = await h.staffWith(auth, ['teacher'], 't@example.invalid');
  assert.deepEqual((await h.ok('home/today', { auth: tAuth })).clerk, []);
  assert.equal((await h.call('clerk/notes/list', { auth: tAuth })).ok, false);
});

test('answers: asks carry 2-4 options, the conversation AI writes the owner answer with the write key, the clerk key cannot', async () => {
  const { h, auth, cok, clerk } = await world();
  const opts = [{ label: '確定する', recommended: true }, { label: '別の日に動かす' }];
  const w = await cok('mcp/clerk/notes/write', { items: [
    { kind: 'ask', key: 'unconfirmed:a', title: '明日 17:00 の英語を確定しますか？', recommend: '確定する', options: opts },
    { kind: 'ask', key: 'unconfirmed:b', title: '選択肢 1 つは書けない', options: [{ label: 'はい' }] },
    { kind: 'ask', key: 'unconfirmed:c', title: '推すのは 1 つまで', options: [{ label: 'A', recommended: true }, { label: 'B', recommended: true }] },
    { kind: 'ask', key: 'unconfirmed:d', title: '自由に答える問い' },
  ] });
  assert.deepEqual(w.items.map(x => x.result), ['created', 'invalid', 'invalid', 'created']);
  const [a, d] = (await h.ok('clerk/notes/list', { auth })).asks;
  assert.deepEqual(a.options, opts.map(o => ({ label: o.label, recommended: !!o.recommended })));
  assert.deepEqual(d.options, []);
  const answer = body => h.call('mcp/clerk/notes/answer', { serviceWriteKey: WKEY, ...body });
  // 事務員の鍵では答えを書けない（本人の答えは会話の AI）
  assert.equal((await clerk('mcp/clerk/notes/answer', { id: a.id, choice: 1 })).error.code, 'service');
  assert.equal((await answer({ id: a.id, choice: 3 })).error.code, 'badChoice');
  assert.equal((await answer({ id: a.id })).error.code, 'needAnswer');
  // 選んだけれど、操作は事務員に任せる → 未済のまま答えが残る
  let r = await answer({ id: a.id, choice: '別の日に動かす', answer: '来週の同じ時間に' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual([r.note.status, r.note.answer, r.note.answeredBy], ['open', '別の日に動かす：来週の同じ時間に', 'owner']);
  assert.equal((await cok('mcp/clerk/notes/list', {})).asks.find(x => x.id === a.id).answer, '別の日に動かす：来週の同じ時間に', '事務員が次に起きたとき読める');
  // その場で済ませた
  r = await answer({ id: d.id, answer: 'もう LINE で伝えた', close: true });
  assert.deepEqual([r.note.status, r.note.closedBy], ['done', 'owner']);
  assert.equal((await answer({ id: d.id, answer: 'もう一度' })).error.code, 'alreadyClosed');
  // 書き直しでも選択肢は直せる
  await cok('mcp/clerk/notes/write', { items: [{ kind: 'ask', key: 'unconfirmed:a', title: '明日 17:00 の英語を確定しますか？', options: [{ label: 'はい' }, { label: 'いいえ', recommended: true }] }] });
  assert.equal((await h.ok('clerk/notes/list', { auth })).asks.find(x => x.id === a.id).options[1].recommended, true);
});

test('the write key can also write notes (the owner calls the clerk in a conversation)', async () => {
  const { h } = await world();
  const r = await h.call('mcp/clerk/notes/write', { serviceWriteKey: WKEY, items: [{ kind: 'did', title: '会話で頼まれて下書きを保存' }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(h.rows("select createdBy from clerkNotes")[0].createdBy, 'service');
});

test('exam results: the clerk records a waiting test only when the student, the date and the sum all agree; no fixes, no mail', async () => {
  const { h, auth, kid, clerk, cok } = await world();
  await h.ok('schedule/events/add', { auth, studentId: kid.id, kind: 'test', date: '2026-10-11', title: '北辰テスト（3年5回）' });
  const ev = h.rows("select id from sharedEvents where kind = 'test'")[0].id;
  h.clock = Date.parse('2026-11-28T09:00:00+09:00');
  const scores = [{ subject: '国語', score: 37 }, { subject: '数学', score: 41 }, { subject: '社会', score: 28 }, { subject: '理科', score: 14 }, { subject: '英語', score: 27 }];
  const base = { studentId: kid.id, series: '北辰テスト', name: '3年5回', date: '2026-10-11', eventId: ev, totalScore: 147, totalMax: 500, totalDeviation: 39.6, scores };
  assert.equal((await clerk('mcp/exams/save', { ...base, eventId: '' , dryRun: true })).error.code, 'clerkNeedEvent', '結果待ちのテストに結びつかないものは登録しない');
  assert.equal((await clerk('mcp/exams/save', { ...base, date: '2026-10-18', dryRun: true })).error.code, 'clerkBadDate', '実施日がテストの予定と違う');
  assert.equal((await clerk('mcp/exams/save', { ...base, totalScore: 150, dryRun: true })).error.code, 'clerkSumMismatch', '科目の和と合計が合わない');
  assert.equal((await clerk('mcp/exams/save', { ...base, scores: [...scores.slice(0, 4), { subject: '英語' }], dryRun: true })).error.code, 'clerkNeedScores');
  assert.equal((await clerk('mcp/exams/save', { ...base, dryRun: true })).dryRun, true);
  const saved = await cok('mcp/exams/save', { ...base, requestId: 'clerk-exam-0001' });
  assert.ok(saved.exam.examId);
  assert.equal(h.rows(`select count(*) n from exams where eventId = '${ev}'`)[0].n, 1);
  assert.ok(['clerkAlready', 'duplicate'].includes((await clerk('mcp/exams/save', { ...base, requestId: 'clerk-exam-0002' })).error.code), '二度は入れない');
  const ex = h.rows(`select id, version from exams where eventId = '${ev}'`)[0];
  assert.equal((await clerk('mcp/exams/save', { studentId: kid.id, examId: ex.id, version: ex.version, scores: [{ subject: '英語', score: 30 }], requestId: 'clerk-exam-0003' })).error.code, 'clerkNoUpdate', '直すのは会話の AI');
  assert.equal(h.mails().filter(m => m.to === 'aoki@example.invalid').length, 0, 'メールは届かない');
});

test('exam results: a past round with no test event is recorded by the clerk only with a score sheet in that student\'s files', async () => {
  const { h, auth, kid, clerk, cok } = await world();
  const fam2 = (await h.ok('admin/families/create', { auth, name: '【テスト】井上さん', email: 'inoue@example.invalid' })).family;
  const other = (await h.ok('admin/students/create', { auth, familyId: fam2.id, familyName: '【テスト】井上', givenName: '二郎', grade: '中3', baseRate30: 1500 })).student;
  const now = '2026-11-28T00:00:00.000Z';
  const put = (id, studentId, category, refType) => h.rows(`insert into files (id, category, familyId, studentId, refType, name, mime, size, uploadedByKind, status, createdAt, updatedAt) values ('${id}', '${category}', '', '${studentId}', '${refType}', 'sheet', 'application/pdf', 1, 'staff', 'ready', '${now}', '${now}') returning id`);
  put('fl_sheet_mine', kid.id, 'other', 'scoreSheetDraft');
  put('fl_doc_mine', kid.id, 'other', 'schoolDoc');
  put('fl_sheet_other', other.id, 'other', 'scoreSheetDraft');
  await h.ok('schedule/events/add', { auth, studentId: kid.id, kind: 'test', date: '2026-10-11', title: '北辰テスト（3年5回）' });
  const ev = h.rows("select id from sharedEvents where kind = 'test'")[0].id;
  h.clock = Date.parse('2026-11-28T09:00:00+09:00');
  const scores = [{ subject: '国語', score: 41 }, { subject: '数学', score: 57 }, { subject: '社会', score: 30 }, { subject: '理科', score: 20 }, { subject: '英語', score: 38 }];
  const base = { studentId: kid.id, series: '北辰テスト', name: '3年2回', date: '2026-06-21', totalScore: 186, totalMax: 500, totalDeviation: 45.7, scores };
  assert.equal((await clerk('mcp/exams/save', { ...base, dryRun: true })).error.code, 'clerkNeedEvent', '成績票も予定も無ければ登録しない');
  assert.equal((await clerk('mcp/exams/save', { ...base, fileId: 'fl_doc_mine', dryRun: true })).error.code, 'clerkNeedEvent', '学校の書類は成績票ではない');
  assert.equal((await clerk('mcp/exams/save', { ...base, fileId: 'fl_sheet_other', dryRun: true })).error.code, 'clerkNeedEvent', 'ほかの生徒の成績票では登録しない');
  assert.equal((await clerk('mcp/exams/save', { ...base, fileId: 'fl_sheet_mine', totalScore: 190, dryRun: true })).error.code, 'clerkSumMismatch');
  assert.equal((await clerk('mcp/exams/save', { ...base, name: '3年5回', date: '2026-10-11', fileId: 'fl_sheet_mine', dryRun: true })).error.code, 'clerkUseEvent', '結果待ちのテストの日なら eventId で結びつける');
  const saved = await cok('mcp/exams/save', { ...base, fileId: 'fl_sheet_mine', requestId: 'clerk-past-0001' });
  assert.ok(saved.exam.examId);
  assert.equal(h.rows(`select eventId from exams where id = '${saved.exam.examId}'`)[0].eventId, '', '予定には結びつかない');
  assert.equal((await clerk('mcp/exams/save', { ...base, fileId: 'fl_sheet_mine', requestId: 'clerk-past-0002' })).error.code, 'duplicate', '二度は入れない');
  assert.equal(h.mails().filter(m => m.to === 'aoki@example.invalid').length, 0, 'メールは届かない');
});

test('import: only the write key (the Kura side) puts a Drive file into the inbox, once; the clerk files it; the clerk key cannot import', async () => {
  const { h, cok, clerk } = await world();
  const WK = 'w'.repeat(40); h.env.V2_SERVICE_WRITE_KEY = WK;
  const wok = async (route, body = {}) => { const r = await h.call(route, { ...body, serviceWriteKey: WK }); assert.equal(r.ok, true, route + ' ' + JSON.stringify(r)); return r; };
  assert.equal((await clerk('mcp/inbox/upload', { name: 'x.pdf', mime: 'application/pdf', size: 10 })).error.code, 'service', '事務員の鍵では入れられない（入口は Kura 側だけ）');
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4' + String.fromCharCode(10)), Buffer.alloc(500, 7)]);
  const start = await wok('mcp/inbox/upload', { name: '北辰_3年5回_佐藤花子.pdf', mime: 'application/pdf', size: pdf.length, source: 'drive-file-id-example' });
  assert.match(start.uploadUrl, /^files\/put\?t=/);
  assert.equal(start.already, false);
  const put = await (await h.raw('POST', start.uploadUrl, pdf)).json();
  assert.equal(put.ok, true, JSON.stringify(put));
  const box = await cok('mcp/inbox/list', {});
  assert.equal(box.items.find(x => x.fileId === start.fileId).status, 'new', '提出箱に振り分け待ちで入る');
  await cok('mcp/inbox/file', { fileId: start.fileId, studentId: h.rows('select id from students')[0].id, kind: 'scoreSheet', name: '2026-10-11 北辰3年5回 成績票', note: '5教科147点' });
  const again = await wok('mcp/inbox/upload', { name: '北辰_3年5回_佐藤花子.pdf', mime: 'application/pdf', size: pdf.length, source: 'drive-file-id-example' });
  assert.deepEqual([again.already, again.fileId], [true, start.fileId], '同じドライブのファイルは 2 度入れない');
  assert.equal((await h.call('mcp/inbox/upload', { name: 'x.pdf', mime: 'application/pdf', size: 10, source: '../etc', serviceWriteKey: WK })).error.code, 'badSource');
  assert.equal((await h.call('mcp/inbox/upload', { name: 'x.exe', mime: 'application/x-msdownload', size: 10, serviceWriteKey: WK })).error.code, 'badType');
});
