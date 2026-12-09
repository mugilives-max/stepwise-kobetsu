'use strict';
// 作り直し（v2）: 台帳の控え（cf/v2/backup.mjs）。毎日の定期実行で全表を R2 の backup/<日付>.json に置き、90 日より古いものを消す。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createV2 } = require('./helpers/v2-harness.cjs');

const at = s => Date.parse(s + '+09:00');
const stored = (h, key) => JSON.parse(Buffer.from(h.env.FILES._m.get(key).b).toString('utf8'));
const KEY = 's'.repeat(32);

test('backup: the Drive copy leaves out what could impersonate someone and the bank number, and needs the key', async () => {
  const { forDrive } = await import('../cf/v2/backup.mjs');
  const out = forDrive({
    sessions: [{ tokenHash: 'x' }], authChallenges: [{ tokenHash: 'x' }], fileTokens: [{ tokenHash: 'x' }], previewSessions: [{ tokenHash: 'x' }],
    staff: [{ id: 'st', name: '先生', passHash: 'h', passSalt: 's' }], families: [{ id: 'f', passHash: 'h', passSalt: 's' }],
    students: [{ id: 'su', linkCode: 'secret-link' }], effects: [{ id: 1, kind: 'mail', payload: '{"body":"?k=secret"}', status: 'sent' }],
    staffBankRequests: [{ id: 'b', contentHash: 'c', account: JSON.stringify({ bankName: '架空銀行', accountNumber: '1234567' }) }, { id: 'b2', account: 'broken' }],
    lessons: [{ id: 'l', subject: '英語' }],
  });
  assert.deepEqual(Object.keys(out).sort(), ['effects', 'families', 'lessons', 'staff', 'staffBankRequests', 'students']);
  const text = JSON.stringify(out);
  for (const secret of ['secret-link', '?k=secret', '1234567', 'passHash":"h', 'passSalt":"s', 'contentHash":"c', 'broken']) assert.ok(!text.includes(secret), secret);
  assert.match(text, /架空銀行/); assert.equal(out.lessons[0].subject, '英語');

  const h = await createV2(); const auth = await h.owner(); h.env.SYNC_KEY = KEY;
  for (const route of ['backup/drive', 'backup/drive/file', 'backup/drive/done']) {
    assert.equal((await h.call(route, { key: 'wrong' })).error.code, 'badKey', route);
    assert.equal((await h.call(route, { auth })).error.code, 'badKey', 'ログインでは取れない');
  }
  const got = await h.ok('backup/drive', { key: KEY });
  assert.equal(got.tables.sessions, undefined);
  assert.ok(got.tables.staff[0].id); assert.equal(got.tables.staff[0].passHash, '');
  assert.ok(Array.isArray(got.files));
});

test('backup: each file is told which folder it belongs in on the drive', async () => {
  const { driveFolders } = await import('../cf/v2/backup.mjs');
  const of = driveFolders({
    students: [{ id: 's1', familyId: 'f1', familyName: '架空', givenName: '一郎' }, { id: 's2', familyId: 'f1', familyName: '架空', givenName: '二郎' }, { id: 's3', familyId: 'f2', familyName: '仮/名', givenName: '花子' }],
    families: [{ id: 'f1', name: '架空家' }, { id: 'f2', name: '仮名家' }, { id: 'f3', name: '' }],
  });
  assert.equal(of({ studentId: 's2', familyId: 'f1' }), '架空 二郎', '生徒のものはその生徒');
  assert.equal(of({ studentId: '', familyId: 'f2' }), '仮 名 花子', '生徒が 1 人の家の請求書はその生徒。フォルダに使えない字は外す');
  assert.equal(of({ studentId: '', familyId: 'f1' }), '架空家（家族）', 'きょうだいがいる家は家族');
  assert.equal(of({ studentId: 'gone', familyId: '' }), 'その他');
  assert.equal(of({ studentId: '', familyId: 'f3' }), 'その他');

  const h = await createV2(); const auth = await h.owner(); h.env.SYNC_KEY = KEY;
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  const st = (await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 })).student;
  const at = new Date(h.clock).toISOString();
  await h.env.DB2.prepare("insert into files (id, category, familyId, studentId, name, mime, size, uploadedByKind, status, createdAt, updatedAt) values ('fl_s', 'scoreSheet', ?, ?, '成績票', 'application/pdf', 1, 'system', 'ready', ?, ?), ('fl_i', 'invoice', ?, '', '請求書', 'text/html', 1, 'system', 'ready', ?, ?)").bind(fam.id, st.id, at, at, fam.id, at, at).run();
  const got = await h.ok('backup/drive', { key: KEY });
  assert.deepEqual(got.files.map(f => [f.id, f.folder]).sort(), [['fl_i', '架空 一郎'], ['fl_s', '架空 一郎']]);
  assert.equal('studentId' in got.files[0], false);
});

test('backup: a file comes back whole, and finishing is shown on the settings page', async () => {
  const h = await createV2(); const auth = await h.owner(); h.env.SYNC_KEY = KEY;
  const bytes = Buffer.alloc(70000, 0).map((_, i) => i % 251);
  await h.env.FILES.put('f/fl_1', bytes, {});
  assert.equal(Buffer.from((await h.ok('backup/drive/file', { key: KEY, id: 'fl_1' })).base64, 'base64').equals(bytes), true);
  assert.equal((await h.call('backup/drive/file', { key: KEY, id: 'none' })).error.code, 'notFound');
  assert.deepEqual((await h.ok('admin/backup/list', { auth })).drive, { date: '', stale: true });
  await h.ok('backup/drive/done', { key: KEY, files: 3, left: 0 });
  const d = (await h.ok('admin/backup/list', { auth })).drive;
  assert.ok(d.date); assert.equal(d.stale, false);
});

test('backup: the owner hears when a backup stops, and only then', async () => {
  const { backupAlerts } = await import('../cf/v2/backup.mjs');
  const h = await createV2(); await h.owner(); h.env.SYNC_KEY = KEY;
  const run = async (backup, now = h.clock) => { const c = { db: h.env.DB2, now, effects: [] }; await backupAlerts(c, backup); return c.effects; };
  assert.equal((await run({ key: 'k' })).length, 0, '動いていれば知らせない。ドライブがまだ一度も無いときも');
  const bad = await run({ error: 'R2 down' });
  assert.equal(bad.length, 1); assert.equal(bad[0].to, 'TEACHER'); assert.match(bad[0].body, /毎日の台帳の控え/);
  await h.ok('backup/drive/done', { key: KEY });
  const day = 86400e3;
  assert.equal((await run({ key: 'k' }, h.clock + 8 * day)).length, 0);
  assert.match((await run({ key: 'k' }, h.clock + 9 * day))[0].body, /9 日止まって/);
  assert.equal((await run({ key: 'k' }, h.clock + 10 * day)).length, 0, '毎日は送らない');
  assert.equal((await run({ key: 'k' }, h.clock + 12 * day)).length, 1);
});

test('backup: the manager takes a snapshot of every table into R2, lists it, and old ones are pruned', async () => {
  const h = await createV2(); const auth = await h.owner();
  const fam = (await h.ok('admin/families/create', { auth, name: '架空家', email: 'parent@example.invalid' })).family;
  await h.ok('admin/students/create', { auth, familyId: fam.id, familyName: '架空', givenName: '一郎', baseRate30: 1500 });
  // 古い控え（消える）と、残る控え
  await h.env.FILES.put('backup/2026-01-01.json', '{}', { customMetadata: { rows: '1' } });
  await h.env.FILES.put('backup/2026-09-01.json', '{}', { customMetadata: { rows: '2' } });

  const r = await h.ok('admin/backup/run', { auth });
  assert.equal(r.key, 'backup/' + new Date(h.clock + 9 * 3600e3).toISOString().slice(0, 10) + '.json');
  assert.ok(r.tables >= 30, '全表（' + r.tables + '）');
  assert.ok(r.rows > 0 && r.bytes > 100);
  assert.equal(r.removed, 1, '90 日より古いものだけ消す');

  const json = stored(h, r.key);
  assert.equal(json.tables.students.length, 1);
  assert.equal(json.tables.students[0].givenName, '一郎');
  assert.equal(json.counts.families, 1);
  assert.ok(json.tables.staff[0].passwordHash === undefined || typeof json.tables.staff[0].passwordHash === 'string', '表はそのまま（控えは R2 の中でだけ読める）');

  const list = await h.ok('admin/backup/list', { auth });
  assert.equal(list.latest.rows, r.rows, '行数は一覧でも見える');
  assert.equal(list.latest.size, r.bytes, '大きさはバイト数');
  assert.deepEqual(list.recent.map(x => x.key), [r.key, 'backup/2026-09-01.json']);
  assert.equal(list.latest.key, r.key);
  assert.equal(list.stale, false);
  assert.equal(list.count, 2);
  assert.equal(h.rows("select action from auditLog where action = 'backupRun'").length, 1);
});

test('backup: the nightly job takes the snapshot before anything else and does not stop the rest when it fails', async () => {
  const h = await createV2(); await h.owner();
  const { runV2Scheduled } = await import('../cf/v2/index.mjs');
  const r1 = await runV2Scheduled(h.env, at('2026-10-11T00:10:00'));
  assert.equal(r1.backup.key, 'backup/2026-10-11.json');
  assert.ok(h.env.FILES._m.has('backup/2026-10-11.json'));
  // 同じ日に 2 回走っても 1 つ（上書き）
  await runV2Scheduled(h.env, at('2026-10-11T00:20:00'));
  assert.equal([...h.env.FILES._m.keys()].filter(k => k.startsWith('backup/')).length, 1);
  // R2 が壊れていても、ほかの処理は走る
  const broken = h.env.FILES.put; h.env.FILES.put = async () => { throw new Error('R2 down'); };
  const r2 = await runV2Scheduled(h.env, at('2026-10-12T00:10:00'));
  h.env.FILES.put = broken;
  assert.equal(r2.backup.error, 'R2 down');
  assert.ok('settled' in r2 && r2.tests, 'ほかの処理の結果はある'); assert.equal(r2.invoices, undefined, '請求は自動で確定しない');
});

test('backup: teachers cannot take or see it, the service key can only look, and a stale state is flagged', async () => {
  const h = await createV2(); const auth = await h.owner();
  const teacher = await h.staffWith(auth, ['teacher'], 'teacher@example.invalid');
  assert.equal((await h.call('admin/backup/run', { auth: teacher })).error.code, 'forbidden');
  assert.equal((await h.call('admin/backup/list', { auth: teacher })).error.code, 'forbidden');
  const KEY = 'k'.repeat(40); h.env.V2_SERVICE_KEY = KEY;
  const seen = await h.ok('admin/backup/list', { serviceKey: KEY });
  assert.equal(seen.latest, null);
  assert.equal(seen.stale, true, '控えが無ければ「古い」');
  assert.equal((await h.call('admin/backup/run', { serviceKey: KEY })).error.code, 'service', '外からは取れない');
  delete h.env.V2_SERVICE_KEY;
  // 3 日前の控えしか無ければ古い
  await h.env.FILES.put('backup/' + new Date(h.clock - 3 * 86400e3 + 9 * 3600e3).toISOString().slice(0, 10) + '.json', '{}', {});
  assert.equal((await h.ok('admin/backup/list', { auth })).stale, true);
  await h.ok('admin/backup/run', { auth });
  assert.equal((await h.ok('admin/backup/list', { auth })).stale, false);
});
