'use strict';
// 受け取り箱（2026-11-27 本人）。cf/v2/inbox.mjs・0043_file_inbox.sql。生徒・宛先はすべて架空（example.invalid）
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const CKEY = 'c'.repeat(40), WKEY = 'w'.repeat(40), RKEY = 'r'.repeat(40);
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6];
const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34];

async function world() {
  const h = await createV2(); const auth = await h.owner();
  h.env.V2_SERVICE_KEY = RKEY; h.env.V2_SERVICE_WRITE_KEY = WKEY; h.env.V2_CLERK_KEY = CKEY;
  const fam = (await h.ok('admin/families/create', { auth, name: '【テスト】架空家', email: 'parent@example.invalid' })).family;
  const kid = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '【テスト】架空', givenName: '一郎', grade: '中3', baseRate30: 1500 })).student;
  const clerk = async (route, body = {}) => { const r = await h.call(route, { ...body, clerkKey: CKEY }); return r; };
  const put = async (name, bytes) => {
    const r = await h.ok('inbox/upload', { auth, name, mime: bytes === PDF ? 'application/pdf' : 'image/jpeg', size: bytes.length });
    const res = await h.raw('POST', r.uploadUrl, bytes); assert.equal(res.status, 200);
    return r.fileId;
  };
  return { h, auth, fam, kid, clerk, put };
}

test('inbox: the owner drops files in; the clerk reads them and files them under a student as staff-only documents', async () => {
  const { h, auth, kid, clerk, put } = await world();
  const a = await put('IMG_0001.jpg', JPEG), b = await put('scan.pdf', PDF);
  let list = await h.ok('inbox/list', { auth });
  assert.deepEqual([list.waiting, list.items.map(x => x.originalName).sort()], [2, ['IMG_0001.jpg', 'scan.pdf']]);
  assert.equal((await h.ok('home/today', { auth })).inbox, 2, 'ホームに振り分け待ちの数');

  // 事務員: 一覧・中身・振り分け（dryRun で起きることだけ）
  const cl = await clerk('mcp/inbox/list'); assert.equal(cl.ok, true); assert.equal(cl.waiting, 2);
  const rd = await clerk('mcp/inbox/read', { fileId: a });
  assert.deepEqual([rd.mime, Buffer.from(rd.base64, 'base64').length], ['image/jpeg', JPEG.length]);
  const dry = await clerk('mcp/inbox/file', { fileId: a, studentId: kid.id, kind: 'scoreSheet', name: '2026-11-08 北辰3年6回 成績票', dryRun: true });
  assert.equal(dry.dryRun, true); assert.match(dry.plan.visibleTo, /塾の中だけ/);
  assert.equal(h.rows(`select status from inboxItems where fileId = '${a}'`)[0].status, 'new', 'dryRun は書かない');
  const done = await clerk('mcp/inbox/file', { fileId: a, studentId: kid.id, kind: 'scoreSheet', name: '2026-11-08 北辰3年6回 成績票', note: '5教科' });
  assert.equal(done.filed, true);
  assert.equal((await clerk('mcp/inbox/file', { fileId: a, studentId: kid.id, kind: 'schoolDoc', name: 'x' })).error.code, 'alreadyFiled');
  assert.equal((await clerk('mcp/inbox/file', { fileId: b, studentId: kid.id, kind: 'other', name: 'x' })).error.code, 'badKind');
  assert.equal((await clerk('mcp/inbox/file', { fileId: b, studentId: 'nope', kind: 'schoolDoc', name: 'x' })).error.code, 'notFound');
  assert.equal((await clerk('mcp/inbox/file', { fileId: b, studentId: kid.id, kind: 'schoolDoc', name: ' ' })).error.code, 'needName');
  await clerk('mcp/inbox/file', { fileId: b, studentId: kid.id, kind: 'schoolDoc', name: '2026年度 2学期 行事予定' });

  // 生徒の「資料」に並ぶ。保護者は開けない（塾の中だけ）
  const hub = await h.ok('students/hub', { auth, studentId: kid.id });
  assert.deepEqual(hub.docs.map(d => [d.name, d.refType]).sort(), [['2026-11-08 北辰3年6回 成績票', 'scoreSheetDraft'], ['2026年度 2学期 行事予定', 'schoolDoc']]);
  assert.equal(h.rows(`select category from files where id = '${a}'`)[0].category, 'other', '成績票も公開の種類にはしない（公開は代表の一言のあと）');
  list = await h.ok('inbox/list', { auth });
  assert.deepEqual([list.waiting, list.items.filter(x => x.status === 'filed').map(x => x.filedBy)], [0, ['clerk', 'clerk']]);
  assert.equal((await h.ok('home/today', { auth })).inbox, 0);
});

test('inbox: the owner can dismiss; the clerk key cannot upload or dismiss; teachers cannot see the inbox', async () => {
  const { h, auth, clerk, put } = await world();
  const a = await put('memo.jpg', JPEG);
  for (const route of ['inbox/upload', 'inbox/dismiss', 'inbox/list'])
    assert.equal((await clerk(route, { fileId: a })).error.code, 'service', route + ' は事務員の鍵では通さない');
  const tAuth = await h.staffWith(auth, ['teacher'], 't@example.invalid');
  assert.equal((await h.call('inbox/list', { auth: tAuth })).error.code, 'forbidden');
  await h.ok('inbox/dismiss', { auth, fileId: a });
  assert.equal((await h.call('inbox/dismiss', { auth, fileId: a })).error.code, 'alreadyFiled');
  assert.equal((await h.ok('inbox/list', { auth })).waiting, 0);
});

test('tidy: the clerk lists a student files, reads one and renames it; system documents and unfiled inbox items are out of reach', async () => {
  const { h, auth, kid, clerk, put } = await world();
  const up = await h.ok('students/docs/upload', { auth, studentId: kid.id, name: 'IMG_2231.jpg', mime: 'image/jpeg', size: JPEG.length });
  assert.equal((await h.raw('POST', up.uploadUrl, JPEG)).status, 200);
  const sheet = await h.ok('grades/files/upload', { auth, studentId: kid.id, name: 'scan.pdf', mime: 'application/pdf', size: PDF.length });
  assert.equal((await h.raw('POST', sheet.uploadUrl, PDF)).status, 200);
  const loose = await put('inbox.jpg', JPEG);
  const list = await clerk('mcp/files/list', { studentId: kid.id });
  assert.deepEqual(list.files.map(f => [f.name, f.kind]).sort(), [['IMG_2231.jpg', '学校の書類（塾の中だけ）'], ['scan.pdf', '成績票（保護者・生徒も見られる）']]);
  const doc = list.files.find(f => f.name === 'IMG_2231.jpg');
  assert.equal(Buffer.from((await clerk('mcp/files/read', { fileId: doc.fileId })).base64, 'base64').length, JPEG.length);
  const dry = await clerk('mcp/files/rename', { fileId: doc.fileId, name: '2026年度2学期 行事予定', dryRun: true });
  assert.deepEqual([dry.dryRun, dry.plan.from, dry.plan.to], [true, 'IMG_2231.jpg', '2026年度2学期 行事予定']);
  assert.equal(h.rows(`select name from files where id = '${doc.fileId}'`)[0].name, 'IMG_2231.jpg', 'dryRun は書かない');
  assert.equal((await clerk('mcp/files/rename', { fileId: doc.fileId, name: '2026年度2学期 行事予定' })).renamed, true);
  assert.equal(h.rows(`select name from files where id = '${doc.fileId}'`)[0].name, '2026年度2学期 行事予定');
  assert.equal((await clerk('mcp/files/rename', { fileId: loose, name: 'x' })).error.code, 'notFound', '振り分け前は対象外（振り分けで名前を付ける）');
  assert.equal((await clerk('mcp/files/rename', { fileId: doc.fileId, name: ' ' })).error.code, 'needName');
  assert.equal((await h.ok('files/rename', { auth, fileId: sheet.fileId, name: '2026-11-08 北辰3年6回 成績票' })).renamed, true, '代表も直せる');
});

test('names: a slash is refused with a hint instead of turning into an underscore; lists carry the school', async () => {
  const { h, auth, kid, clerk, put } = await world();
  await h.ok('admin/students/update', { auth, id: kid.id, version: h.rows(`select version from students where id = '${kid.id}'`)[0].version, school: '架空市立北中学校' });
  const a = await put('IMG.jpg', JPEG);
  const list = await clerk('mcp/inbox/list');
  assert.deepEqual(list.students.find(s => s.studentId === kid.id).school, '架空市立北中学校', '見分けるための生徒と学校の一覧');
  assert.equal((await clerk('mcp/inbox/file', { fileId: a, studentId: kid.id, kind: 'schoolDoc', name: '年間行事計画（6/12 版）' })).error.code, 'badName');
  const ok = await clerk('mcp/inbox/file', { fileId: a, studentId: kid.id, kind: 'schoolDoc', name: '2026年度 年間行事計画（北中・6月12日版）' });
  assert.equal(ok.plan.school, '架空市立北中学校');
  const files = await clerk('mcp/files/list', { studentId: kid.id });
  assert.equal(files.files[0].school, '架空市立北中学校');
  assert.equal((await clerk('mcp/files/rename', { fileId: a, name: 'a/b' })).error.code, 'badName');
});
