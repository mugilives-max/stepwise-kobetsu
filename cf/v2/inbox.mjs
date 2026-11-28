// 名前は「提出箱」（2026-11-27 本人「受取箱じゃなくて提出箱にしましょうか」。コードの名前 inbox・表 inboxItems はそのまま）
// 提出箱（2026-11-27 本人「ファイルの取り込みとか名前を付けたりとか、そういうのも事務員さんの仕事に回したい」）。migrations-v2/0043_file_inbox.sql・docs/CLERK.md 8 章
// 決めたこと（同日 本人）:
// - 入口は管理画面の「ファイルを入れる」1 つ（提出箱）。写真か PDF を選ぶだけで、生徒も名前も選ばない
// - 名前を付けて、生徒・種類に振り分けるところまでは事務員（AI）が聞かずに進める（塾の中だけに見える）。保護者・生徒のページに出すこと・成績の登録は代表の一言のあと
// - まずは 成績票 と 学校の書類（行事予定・テスト範囲など）
// 振り分けたファイルは生徒の「資料」の「学校の書類」に並ぶ（files の category='other'。保護者・生徒は開けない。cf/v2/files.mjs canRead）
import { fail, iso, audit } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { startUpload } from './files.mjs';

export const INBOX_KINDS = { scoreSheet: '成績票', schoolDoc: '学校の書類' };
const READ_MAX = 4 * 1024 * 1024; // 事務員が読む中身の上限（写真は送る前に小さくしている。assets/v2/grades-view.js shrink）
const clean = (v, n) => String(v ?? '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, n);
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
// 付ける名前: 「/」などは使えない（置き換えると「6_12」のような名前になる。2026-11-27）。日付は「6月12日」の形、学校の書類には学校名を入れる（docs/CLERK.md 4-11・4-12）
const newName = v => { const t = String(v ?? '').trim(); if (/[\\/:*?"<>|]/.test(t)) fail('badName', '名前に / \\ : * ? " < > | は使えません。日付は「6月12日」の形にしてください'); const n = clean(t, 80); if (!n) fail('needName', '付ける名前を入れてください（例: 2026-11-08 北辰3年6回 成績票、2026年度 年間行事予定（北中））'); return n; };

async function listInbox(c, b) {
  const since = iso(c.now - 14 * 86400e3);
  const rows = (await c.db.prepare(`select i.*, f.name, f.mime, f.size, f.note, f.uploadedById, s.familyName, s.givenName, s.school from inboxItems i join files f on f.id = i.fileId
    left join students s on s.id = i.studentId where f.status = 'ready' and (i.status = 'new' or i.updatedAt >= ?) order by i.createdAt desc limit 100`).bind(since).all()).results;
  const items = rows.map(r => ({ fileId: r.fileId, status: r.status, name: r.name, originalName: r.originalName, mime: r.mime, size: r.size, note: r.note,
    kind: r.kind, kindLabel: INBOX_KINDS[r.kind] || '', studentId: r.studentId, studentName: r.studentId ? fullName(r) : '', school: r.school || '', filedBy: r.filedBy, filedAt: r.filedAt, createdAt: r.createdAt }));
  // 見分けるための生徒の一覧（名前・学年・学校。成績票や学校の書類の学校名と照らす）
  const students = (await c.db.prepare("select id, familyName, givenName, grade, school from students where status <> 'left' order by familyKana, familyName").all()).results.map(s => ({ studentId: s.id, name: fullName(s), grade: s.grade, school: s.school }));
  return { items, waiting: items.filter(x => x.status === 'new').length, kinds: INBOX_KINDS, students };
}

async function openItem(c, fileId) {
  const it = await c.db.prepare("select i.*, f.status fileStatus from inboxItems i join files f on f.id = i.fileId where i.fileId = ?").bind(String(fileId || '')).first();
  if (!it || it.fileStatus !== 'ready') fail('notFound', '提出箱にそのファイルがありません', 404);
  return it;
}

// 振り分け: どの生徒の、何か（kind）・付ける名前・一言。dryRun で起きることだけ返す
async function fileItem(c, b, by) {
  const it = await openItem(c, b.fileId);
  if (it.status !== 'new') fail('alreadyFiled', it.status === 'filed' ? 'もう振り分けてあります' : '見送ったファイルです', 409);
  const kind = String(b.kind || '');
  if (!INBOX_KINDS[kind]) fail('badKind', '種類は scoreSheet（成績票）か schoolDoc（学校の書類）にしてください');
  const s = await c.db.prepare("select * from students where id = ? and status <> 'left'").bind(String(b.studentId || '')).first();
  if (!s) fail('notFound', '生徒が見つかりません', 404);
  const name = newName(b.name);
  const note = clean(b.note, 200);
  const plan = { fileId: it.fileId, originalName: it.originalName, kind, kindLabel: INBOX_KINDS[kind], studentId: s.id, studentName: fullName(s), school: s.school || '', name, note, visibleTo: '塾の中だけ（生徒の「資料」の学校の書類）。保護者・生徒のページには出ない。メールはない' };
  if (b.dryRun) return { dryRun: true, plan };
  const now = iso(c.now);
  await c.db.batch([
    c.db.prepare("update files set studentId = ?, refType = ?, name = ?, note = ?, updatedAt = ? where id = ?").bind(s.id, kind === 'scoreSheet' ? 'scoreSheetDraft' : 'schoolDoc', name, note, now, it.fileId),
    c.db.prepare("update inboxItems set status = 'filed', kind = ?, studentId = ?, filedBy = ?, filedAt = ?, updatedAt = ? where fileId = ? and status = 'new'").bind(kind, s.id, by, now, now, it.fileId),
  ]);
  await audit(c, 'inboxFile', it.fileId, { kind, studentId: s.id, by });
  return { filed: true, plan };
}

// 中身を base64 で返す（事務員が読む。READ_MAX まで）
async function readFile(c, f) {
  if (f.size > READ_MAX) return { fileId: f.id, name: f.name, mime: f.mime, size: f.size, tooLarge: true, message: `${Math.round(READ_MAX / 1024 / 1024)}MB を超えるので読めません。代表に、管理画面で開いて中身を教えてもらう` };
  if (!c.env.FILES) fail('unavailable', 'ファイルの置き場所が使えません', 503);
  const o = await c.env.FILES.get('f/' + f.id); if (!o) fail('notFound', 'ファイルの中身が見つかりません', 404);
  const bytes = new Uint8Array(await new Response(o.body).arrayBuffer());
  let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  await audit(c, 'fileRead', f.id, { by: c.clerk ? 'clerk' : c.serviceWrite ? 'service' : 'staff' });
  return { fileId: f.id, name: f.name, mime: f.mime, size: f.size, note: f.note, base64: btoa(bin) };
}

// ---- 生徒のファイルの整理（2026-11-27 本人「今まで登録してきたファイルも命名が適当なので、適切なファイル名に整理してほしい」） ----
// 対象は生徒のファイル: 学校の書類（資料）・振り分けた成績票（塾の中だけ）・成績票（保護者・生徒が送ったもの。名前だけ直す）。
// 請求書・領収書・給与明細・契約の書面（システムが作る）と、提出箱の振り分け前は対象にしない
const TIDY_WHERE = "f.status = 'ready' and f.studentId <> '' and ((f.category = 'other' and f.refType in ('schoolDoc', 'scoreSheetDraft')) or f.category = 'scoreSheet')";
const TIDY_KIND = f => f.category === 'scoreSheet' ? '成績票（保護者・生徒も見られる）' : f.refType === 'scoreSheetDraft' ? '成績票（塾の中だけ）' : '学校の書類（塾の中だけ）';
async function tidyFile(c, id) {
  const f = await c.db.prepare(`select f.* from files f where f.id = ? and ${TIDY_WHERE}`).bind(String(id || '')).first();
  if (!f) fail('notFound', '整理できるファイルが見つかりません（生徒の資料・成績票だけ）', 404);
  return f;
}
async function listTidy(c, b) {
  const sid = String(b.studentId || '');
  const rows = (await c.db.prepare(`select f.id, f.name, f.note, f.mime, f.size, f.category, f.refType, f.uploadedByKind, f.createdAt, f.studentId, s.familyName, s.givenName, s.school, x.examId, e.series, e.name examName, e.date examDate
    from files f join students s on s.id = f.studentId left join examFiles x on x.fileId = f.id left join exams e on e.id = x.examId where ${TIDY_WHERE}${sid ? ' and f.studentId = ?' : ''} order by s.familyKana, s.familyName, f.createdAt`).bind(...(sid ? [sid] : [])).all()).results;
  return { files: rows.map(r => ({ fileId: r.id, name: r.name, note: r.note, mime: r.mime, size: r.size, kind: TIDY_KIND(r), uploadedBy: r.uploadedByKind, createdAt: r.createdAt, studentId: r.studentId, studentName: fullName(r), school: r.school || '', exam: r.examId ? { examId: r.examId, series: r.series, name: r.examName, date: r.examDate } : null })) };
}
async function renameFile(c, b, by) {
  const f = await tidyFile(c, b.fileId);
  const name = newName(b.name);
  const plan = { fileId: f.id, from: f.name, to: name, kind: TIDY_KIND(f) };
  if (b.dryRun || name === f.name) return { dryRun: !!b.dryRun, unchanged: name === f.name, plan };
  await c.db.prepare('update files set name = ?, updatedAt = ? where id = ?').bind(name, iso(c.now), f.id).run();
  await audit(c, 'fileRename', f.id, { from: f.name, to: name, by });
  return { renamed: true, plan };
}

export const inboxRoutes = {
  // 管理画面（代表）: 入れる。送るのは files/put（startUpload の鍵）
  'inbox/upload': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const original = clean(b.name, 80) || '無題';
    return startUpload(c, { category: 'other', refType: 'inbox', name: original, mime: b.mime, size: b.size, note: b.note, by: { kind: 'staff', id: me.id } },
      id => [c.db.prepare("insert into inboxItems (fileId, status, originalName, createdAt, updatedAt) values (?, 'new', ?, ?, ?)").bind(id, original, iso(c.now), iso(c.now))]);
  },
  'inbox/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listInbox(c, b); },
  // 代表が自分で振り分ける・見送る（事務員が見分けられなかったとき）
  'inbox/file': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return fileItem(c, b, 'staff:' + me.id); },
  'inbox/dismiss': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const it = await openItem(c, b.fileId);
    if (it.status !== 'new') fail('alreadyFiled', 'もう片づいています', 409);
    await c.db.prepare("update inboxItems set status = 'dismissed', filedBy = ?, filedAt = ?, updatedAt = ? where fileId = ?").bind('staff:' + me.id, iso(c.now), iso(c.now), it.fileId).run();
    await audit(c, 'inboxDismiss', it.fileId, {});
    return {};
  },

  // 事務員（MCP）: 一覧・中身を読む・振り分ける
  // ドライブなど外にあるファイルを提出箱に入れる（2026-11-28 本人「取り込む」。成績票の PDF を生徒の資料にも）。
  // 入れるのは Kura 側のエージェント（書き込みの鍵）だけ。事務員の鍵では通さない（CLERK_WRITES に無い。docs/MATERIALS.md「入口は 1 本」）。
  // 送る鍵（10分・1回）を返すだけ。中身は事務員が files/put に送る。source（ドライブのファイル ID）が同じものは 2 度入れない
  'mcp/inbox/upload': async (c, b) => {
    const me = await requireStaff(c, b, 'manager');
    const source = String(b.source || '').trim();
    if (source && !/^[A-Za-z0-9_-]{8,100}$/.test(source)) fail('badSource', 'source はドライブのファイル ID（英数字）にしてください');
    const tag = source ? 'drive:' + source : '';
    if (tag) {
      // 振り分けると files.note は書き換わるので、取り込んだ記録（監査の inboxImport）で見る。
      // like は使わない: D1 は LIKE の型の長さに上限があり、ドライブの ID の長さで「pattern too complex」の 500 になった（2026-11-28。1 件目だけ通り 2 件目から失敗）
      const had = await c.db.prepare("select f.id, f.status, i.status inboxStatus from auditLog a join files f on f.id = a.target left join inboxItems i on i.fileId = f.id where a.action = 'inboxImport' and instr(a.detail, ?) > 0 and f.status = 'ready' order by a.at desc limit 1").bind('"source":"' + tag + '"').first();
      if (had) return { already: true, fileId: had.id, inboxStatus: had.inboxStatus || '', note: 'このドライブのファイルはもう取り込んであります（何もしていません）' };
    }
    const original = clean(b.name, 80) || '無題';
    const r = await startUpload(c, { category: 'other', refType: 'inbox', name: original, mime: b.mime, size: b.size, note: tag, by: { kind: 'staff', id: me.id } }, // 送った人の欄は代表のスタッフ（事務員か会話の AI かは監査の記録に）
      id => [c.db.prepare("insert into inboxItems (fileId, status, originalName, createdAt, updatedAt) values (?, 'new', ?, ?, ?)").bind(id, original, iso(c.now), iso(c.now))]);
    await audit(c, 'inboxImport', r.fileId, { source: tag, by: c.clerk ? 'clerk' : 'service' });
    return { ...r, already: false, expiresInMinutes: 10, next: '中身を uploadUrl に POST で送る（1 回だけ）。届いたら list_inbox に出るので file_inbox_item で振り分ける' };
  },
  'mcp/inbox/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listInbox(c, b); },
  'mcp/inbox/read': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const it = await openItem(c, b.fileId);
    return { ...(await readFile(c, await c.db.prepare('select * from files where id = ?').bind(it.fileId).first())), originalName: it.originalName };
  },
  'mcp/inbox/file': async (c, b) => { await requireStaff(c, b, 'manager'); return fileItem(c, b, c.clerk ? 'clerk' : 'service'); },

  // 生徒のファイルの整理: 一覧・中身を読む・名前を直す（事務員も。名前を直すだけで、見える範囲は変えない）
  'files/rename': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return renameFile(c, b, 'staff:' + me.id); },
  'mcp/files/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listTidy(c, b); },
  'mcp/files/read': async (c, b) => { await requireStaff(c, b, 'manager'); return readFile(c, await tidyFile(c, b.fileId)); },
  'mcp/files/rename': async (c, b) => { await requireStaff(c, b, 'manager'); return renameFile(c, b, c.clerk ? 'clerk' : 'service'); },
};

// ホームの件数（home/today）
export async function inboxWaiting(c) {
  return (await c.db.prepare("select count(*) n from inboxItems i join files f on f.id = i.fileId where i.status = 'new' and f.status = 'ready'").first()).n;
}
