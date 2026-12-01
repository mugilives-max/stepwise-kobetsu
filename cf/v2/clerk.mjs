// 事務員（AI）の実行記録とお願い（docs/CLERK.md 5 章、0041_clerk_notes.sql）。2026-11-27 本人「段階1を進めて」
//  mcp/clerk/notes/write … 事務員が実行記録（did）と代表の番（ask）を書く。同じ noteKey の未済は書き直す。見送られた noteKey は出し直さない
//  mcp/clerk/notes/list  … 未済の代表の番と、近い日の実行記録を読む（事務員が起きたとき、済んだものを確かめる）
//  mcp/clerk/notes/close … 事務員が、片づいた代表の番を済みにする（代表が管理画面で済ませた操作を読み戻したとき）
//  mcp/clerk/notes/answer … 会話の AI が、本人の答えを書く（書き込みの鍵だけ。事務員の鍵では通さない）。2026-11-29 本人「web からの入力は極力減らし、web 入力はあくまでも補助的に」
//                           その場で済ませたら close=true で済み。事務員に任せる分が残るなら未済のまま、次に起きた事務員が答えを読んで動く
//  clerk/notes/list … 管理画面（代表）。事務員からの画面は見るだけで、答えは会話で（Kura と同じ形）。clerk/notes/close は前の画面のために残す
// 入口は 事務員の鍵（V2_CLERK_KEY。cf/v2/service.mjs の CLERK_WRITES）か書き込みの鍵か、代表のログイン。
import { fail, audit, newId, iso, selectIn } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { monthPreview, confirmInvoice } from './billing.mjs';
import { mcpWriteRoutes } from './mcp-writes.mjs';
import { settlePastLessons } from './schedule.mjs';
import { lineRecipients } from './line-send.mjs';

const MAX = 30, KEY = /^[A-Za-z0-9._:-]{1,80}$/;
const text = (v, n) => String(v ?? '').trim().slice(0, n);
const parse = v => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const view = n => ({ id: n.id, kind: n.kind, key: n.noteKey, title: n.title, body: n.body, recommend: n.recommend, options: parse(n.options), link: n.link, studentId: n.studentId, lessonId: n.lessonId,
  answer: n.answer || '', answeredAt: n.answeredAt || '', answeredBy: n.answeredBy || '',
  status: n.status, createdAt: n.createdAt, updatedAt: n.updatedAt, closedAt: n.closedAt, closedBy: n.closedBy, closeNote: n.closeNote, version: n.version });
const since = (c, days) => iso(c.now - Math.max(1, Math.min(60, Number(days) || 14)) * 86400e3);

// 選択肢: 0 個か 2〜4 個。推すのは 1 つまで（docs/CLERK.md 5 章「押すだけで答えられる形」）
function options(v) {
  if (v === undefined || v === null) return { ok: true, list: null };
  if (!Array.isArray(v)) return { ok: false, error: 'options は配列（[{label, recommended}]）' };
  const list = v.map(o => ({ label: text(o && (o.label ?? o), 80), recommended: !!(o && o.recommended), ...(o && o.action ? { action: o.action } : {}) })).filter(o => o.label);
  if (list.length === 1 || list.length > 4) return { ok: false, error: 'options は 2〜4 個（無しなら空）' };
  if (list.filter(o => o.recommended).length > 1) return { ok: false, error: '推す選択肢は 1 つまで' };
  return { ok: true, list };
}

export async function openClerkAsks(c) {
  return (await c.db.prepare("select * from clerkNotes where kind = 'ask' and status = 'open' order by createdAt").all()).results.map(view);
}
async function listNotes(c, b) {
  const asks = await openClerkAsks(c);
  const log = (await c.db.prepare('select * from clerkNotes where createdAt >= ? or closedAt >= ? order by createdAt desc limit 200').bind(since(c, b.days), since(c, b.days)).all()).results.map(view);
  // 代表からの依頼（事務作業）。work は事務員の番（期日の早い順、期日なしは後）、workDone は近い日に閉じたもの
  const work = (await c.db.prepare("select * from clerkWork where status = 'open' order by case when dueDate = '' then 1 else 0 end, dueDate, createdAt").all()).results.map(workView);
  const workDone = (await c.db.prepare("select * from clerkWork where status <> 'open' and closedAt >= ? order by closedAt desc limit 100").bind(since(c, b.days)).all()).results.map(workView);
  return { work, asks, log, workDone };
}

// ---- 事務作業の依頼（代表 → 事務員。0051_clerk_work.sql）----
// 2026-11-30 本人「aiにやってほしい内容を基本的に入れていきたいね。その器が欲しい」「事務員（つまり単なる定期実行）が起動して何に取り組むべきかしっかりと把握できる」。
// 事務員の権限は「基本 NG で、少しずつ権限を限定された範囲で広げていく」。文だけの依頼は、事務員が自分の道具でできる範囲で進め、できなければ戻す。
// お金が動く仕事は action の決まった形だけ（今は請求の確定：家族・月・金額を代表が依頼したときに固め、事務員は金額が同じときだけ確定する）
const parseAction = v => { try { const a = JSON.parse(v || 'null'); return a && typeof a === 'object' ? a : null; } catch { return null; } };
const workView = w => ({ id: w.id, title: w.title, body: w.body, dueDate: w.dueDate, action: parseAction(w.action), status: w.status, result: w.result,
  createdBy: w.createdBy, createdAt: w.createdAt, closedAt: w.closedAt, closedBy: w.closedBy, version: w.version });
const validDay = d => { if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false; const t = new Date(d + 'T00:00:00Z'); return !isNaN(t) && t.toISOString().slice(0, 10) === d; };
async function addWork(c, by, { title, body = '', dueDate = '', action = null }) {
  title = text(title, 120); body = text(body, 2000); dueDate = text(dueDate, 10);
  if (!title) fail('needTitle', '何をしてほしいかを入れてください');
  if (dueDate && !validDay(dueDate)) fail('badDate', '日付は YYYY-MM-DD で入れてください');
  const id = newId('cw'), now = iso(c.now);
  await c.db.prepare('insert into clerkWork (id, title, body, dueDate, action, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, title, body, dueDate, action ? JSON.stringify(action) : '', by, now, now).run();
  await audit(c, 'clerkWorkAdd', id, { by, action: action ? action.type : '' });
  return workView(await c.db.prepare('select * from clerkWork where id = ?').bind(id).first());
}
async function closeWork(c, w, status, result, by) {
  const now = iso(c.now);
  const r = await c.db.prepare("update clerkWork set status = ?, result = ?, closedAt = ?, closedBy = ?, updatedAt = ?, version = version + 1 where id = ? and status = 'open'").bind(status, text(result, 1000), now, by, now, w.id).run();
  if (!r.meta?.changes) fail('closed', 'この依頼はもう閉じています', 409);
  await audit(c, 'clerkWorkClose', w.id, { by, status });
  return workView(await c.db.prepare('select * from clerkWork where id = ?').bind(w.id).first());
}
async function openWork(c, id) {
  const w = await c.db.prepare('select * from clerkWork where id = ?').bind(String(id || '')).first();
  if (!w) fail('notFound', '依頼が見つかりません', 404);
  if (w.status !== 'open') fail('closed', 'この依頼はもう閉じています（' + w.status + '）', 409);
  return w;
}
// 請求の確定の依頼（代表が請求のページで「事務員に確定を頼む」）。今の見込みの金額で固める。同じ家族・月の依頼が開いていれば足さない
async function delegateInvoice(c, me, b) {
  const familyId = String(b.familyId || ''), month = String(b.month || ''), total = Number(b.expectedTotal);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail('badMonth', '月を選んでください');
  const f = await c.db.prepare('select * from families where id = ?').bind(familyId).first();
  if (!f) fail('notFound', '家族が見つかりません', 404);
  if (await c.db.prepare("select 1 from invoices where familyId = ? and month = ? and status <> 'void'").bind(familyId, month).first()) fail('already', 'この月の請求はもう確定しています', 409);
  const p = await monthPreview(c, familyId, month);
  if (!p.canConfirm) fail('notReady', '請求するものがありません', 409);
  if (!Number.isInteger(total) || total !== p.total) fail('changed', '金額が変わりました。画面を更新して確かめてください', 409);
  const open = (await c.db.prepare("select * from clerkWork where status = 'open' and action <> ''").all()).results.find(w => { const a = parseAction(w.action); return a && a.type === 'confirmInvoice' && a.familyId === familyId && a.month === month; });
  if (open) fail('alreadyAsked', 'この月の請求は、もう事務員に頼んでいます', 409);
  const name = String(f.guardianFamilyName || f.name || '');
  // waitLine: 公式 LINE がつながってから確定する（お知らせを LINE で届けるため。2026-12-01 本人「連携が完了したら確定してお知らせをしましょう」）
  const waitLine = b.waitLine === true;
  return addWork(c, 'staff:' + me.id, { title: `${name}さんの ${Number(month.slice(5))}月分の請求を確定（${total.toLocaleString('ja-JP')}円${waitLine ? '・LINE がつながってから' : ''}）`, body: text(b.note, 2000), dueDate: text(b.dueDate, 10),
    action: { type: 'confirmInvoice', familyId, month, total, ...(waitLine ? { waitLine: true } : {}) } });
}
// ---- 代表の答えで動く授業の操作（2026-12-01 本人「その形で作って」。事務員の権限を、代表の答えがある操作から広げる）----
// 事務員がお願い（ask）の選択肢に操作（action）を付けて出す。書いたときにサーバーが中身を確かめ、授業の今の版（version）と「何が起きるか」（does）を固める。
// 代表が会話でその選択肢を選ぶと（mcp/clerk/notes/answer）、その操作が事務作業の依頼（action.type=lessonOps）になり、事務員が次の朝に mcp/clerk/work/run で実行する。
// 付けられるのはメールが届かない操作だけ：確定（合意の記録つき。カレンダーに入る）・日時の直し（下書き・調整中・請求前の実施済み）・下書きを調整中として見せる。
// 実行の前に授業が変わっていたら（版が違う）実行せず代表に戻す。保護者にお知らせが届く・受講計画の外の追加料金が付くものも実行せず戻す
const OP_TYPES = ['decideLessons', 'moveLesson', 'showLessons'], MAX_OPS = 6, MAX_OP_LESSONS = 10, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const md = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
async function checkOps(c, raw) {
  const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.ops) ? raw.ops : [raw];
  if (!list.length || list.length > MAX_OPS) fail('badAction', `操作は 1〜${MAX_OPS} 個にしてください`);
  const ops = [], does = [], after = {}; // after: 前の操作で動かした授業の日時（後の操作の説明に使う）
  for (const x of list) {
    const type = x && x.type;
    if (!OP_TYPES.includes(type)) fail('badAction', '選択肢に付けられる操作は decideLessons（確定）・moveLesson（日時の直し）・showLessons（調整中として見せる）だけです（メールが届かないもの）');
    const ids = type === 'moveLesson' ? [String(x.lessonId || '')].filter(Boolean) : Array.isArray(x.lessonIds) ? [...new Set(x.lessonIds.map(String))] : [];
    if (!ids.length || ids.length > MAX_OP_LESSONS) fail('badAction', `授業の ID を 1〜${MAX_OP_LESSONS} 件入れてください`);
    const rows = (await selectIn(c.db, 'select * from lessons where id in {in}', ids)).sort((p, q) => (p.date + p.start).localeCompare(q.date + q.start));
    const missing = ids.filter(id => !rows.some(r => r.id === id));
    if (missing.length) fail('badAction', '授業が見つかりません：' + missing.join('・'));
    const studentId = rows[0].studentId;
    if (rows.some(r => r.studentId !== studentId)) fail('badAction', '1 つの操作には 1 人の生徒の授業だけを入れてください');
    const st = await c.db.prepare('select givenName from students where id = ?').bind(studentId).first();
    const label = l0 => { const l = { ...l0, ...(after[l0.id] || {}) }; return `${st ? st.givenName + 'さん ' : ''}${md(l.date)} ${l.start} ${l.subject}`; };
    const versions = Object.fromEntries(rows.map(r => [r.id, r.version]));
    if (type === 'decideLessons') {
      if (rows.some(r => !['held', 'proposed'].includes(r.status))) fail('badAction', '確定できるのは下書き・調整中・確認待ちの授業だけです');
      const agreement = text(x.agreement, 200);
      if (!agreement) fail('badAction', '確定には合意の記録（agreement。いつ・何で・誰と合意したか）を入れてください');
      ops.push({ type, studentId, lessonIds: rows.map(r => r.id), agreement, versions });
      does.push(`${rows.map(label).join('・')} を確定（合意：${agreement}。メールなし・塾のカレンダーに入る）`);
    } else if (type === 'showLessons') {
      if (rows.some(r => r.status !== 'held')) fail('badAction', '調整中として見せられるのは下書きの授業だけです');
      ops.push({ type, studentId, lessonIds: rows.map(r => r.id), versions });
      does.push(`${rows.map(label).join('・')} を調整中として見せる（保護者・生徒のページに出る。メールなし）`);
    } else {
      const l = rows[0];
      const to = { date: text(x.date, 10) || l.date, start: text(x.start, 5) || l.start, minutes: x.minutes === undefined || x.minutes === null ? l.minutes : Number(x.minutes), subject: text(x.subject, 40) || l.subject };
      if (!validDay(to.date) || !TIME.test(to.start) || !Number.isInteger(to.minutes) || to.minutes < 15 || to.minutes > 300) fail('badAction', '日時は date（YYYY-MM-DD）・start（HH:MM）・minutes（分）で入れてください');
      const moved = to.date !== l.date || to.start !== l.start || to.minutes !== l.minutes;
      if (l.status === 'decided' && moved) fail('badAction', '確定した授業の日時を動かすと保護者にお知らせが届くので、選択肢には付けられません（会話か管理画面で）');
      if (!['held', 'proposed', 'decided', 'done'].includes(l.status) || (l.status === 'done' && (l.invoiceId || l.payrollId))) fail('badAction', 'この授業は直せません（請求・給与に入った実施済み、お休み・キャンセルなど）');
      ops.push({ type, lessonId: l.id, ...to, versions });
      does.push(`${label(l)}（${l.minutes}分）→ ${md(to.date)} ${to.start}（${to.minutes}分）${to.subject !== l.subject ? '・' + to.subject : ''} に直す（メールなし）`);
      after[l.id] = { date: to.date, start: to.start, subject: to.subject };
    }
  }
  return { action: { type: 'lessonOps', ops }, does: does.join('\n') };
}
async function runOps(c, w, a, by) {
  const back = async msg => ({ ran: false, work: await closeWork(c, w, 'returned', msg, by) });
  const first = {};
  for (const op of a.ops) for (const [id, v] of Object.entries(op.versions || {})) if (!(id in first)) first[id] = Number(v);
  const cur = await selectIn(c.db, 'select id, version from lessons where id in {in}', Object.keys(first));
  const changed = Object.keys(first).filter(id => { const r = cur.find(x => x.id === id); return !r || Number(r.version) !== first[id]; });
  if (changed.length) return back(`お願いを書いたあとに授業が変わった（${changed.length}件）ので、何も変えていません。今の中身で選び直すか、会話で操作してください。`);
  const done = [], rid = i => ('cw.' + w.id + '.' + (i + 1)).replace(/_/g, '-');
  const stopped = (i, msg) => `${i + 1}/${a.ops.length} 個目の操作で止めました：${msg}${done.length ? '。それまでにしたこと：' + done.join('、') : '。何も変えていません'}`;
  for (let i = 0; i < a.ops.length; i++) {
    const op = a.ops[i];
    try {
      if (op.type === 'decideLessons') {
        const p = await mcpWriteRoutes['mcp/lessons/decide'](c, { studentId: op.studentId, lessonIds: op.lessonIds, agreement: op.agreement, dryRun: true });
        if (p.needsForce) return back(stopped(i, `受講計画の外の追加料金が付く授業があるので確定していません（${(p.overPlan || []).join('。')}）。料金を承知なら会話か管理画面で確定してください`));
        await mcpWriteRoutes['mcp/lessons/decide'](c, { studentId: op.studentId, lessonIds: op.lessonIds, agreement: op.agreement, confirm: p.confirm, requestId: rid(i) });
        done.push(`${op.lessonIds.length}件を確定`);
      } else if (op.type === 'showLessons') {
        await mcpWriteRoutes['mcp/lessons/show'](c, { studentId: op.studentId, lessonIds: op.lessonIds, requestId: rid(i) });
        done.push(`${op.lessonIds.length}件を調整中に`);
      } else {
        const l = await c.db.prepare('select * from lessons where id = ?').bind(op.lessonId).first();
        if (!l) return back(stopped(i, '授業が見つかりません'));
        const args = { lessonId: l.id, version: l.version, date: op.date, start: op.start, minutes: op.minutes, subject: op.subject };
        const p = await mcpWriteRoutes['mcp/lessons/reschedule'](c, { ...args, dryRun: true });
        if (p.effects && p.effects.mails) return back(stopped(i, '確定した授業の日時が変わると保護者にお知らせが届くので、動かしていません'));
        await mcpWriteRoutes['mcp/lessons/reschedule'](c, { ...args, confirm: p.confirm, requestId: rid(i) });
        done.push(`${md(l.date)} ${l.start} を ${md(op.date)} ${op.start} に`);
      }
      await settlePastLessons(c); // 日付を過ぎた確定の授業は、次の操作の前に実施済みにする（管理画面の操作と同じ順）
    } catch (e) {
      if (!e || !e.code) throw e;
      return back(stopped(i, e.message));
    }
  }
  const work = await closeWork(c, w, 'done', '代表の答えのとおりにしました：' + done.join('、'), by);
  if (a.askId) await closeNotes(c, { ids: [a.askId], note: '事務員が代表の答えのとおりに操作した（' + done.join('、') + '）' }, by);
  return { ran: true, work };
}
async function closeNotes(c, b, by) {
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(String))].slice(0, MAX) : [];
  if (!ids.length) fail('needIds', 'ids を指定してください');
  const status = b.status === 'dismissed' ? 'dismissed' : 'done', note = text(b.note, 400), now = iso(c.now);
  const out = [];
  for (const id of ids) {
    const n = await c.db.prepare('select * from clerkNotes where id = ?').bind(id).first();
    if (!n) { out.push({ id, result: 'notFound' }); continue; }
    if (n.status !== 'open') { out.push({ id, result: 'alreadyClosed', status: n.status }); continue; }
    await c.db.prepare("update clerkNotes set status = ?, closedAt = ?, closedBy = ?, closeNote = ?, updatedAt = ?, version = version + 1 where id = ? and status = 'open'").bind(status, now, by, note, now, id).run();
    out.push({ id, result: status });
  }
  await audit(c, 'clerkNotesClose', '', { by, status, ids });
  return { closed: out };
}

export const clerkRoutes = {
  'mcp/clerk/notes/write': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const items = Array.isArray(b.items) ? b.items : [];
    if (!items.length || items.length > MAX) fail('badItems', `1 回に 1〜${MAX} 件にしてください`);
    const by = c.clerk ? 'clerk' : 'service', now = iso(c.now), out = [];
    for (const x of items) {
      const kind = x && x.kind === 'did' ? 'did' : x && x.kind === 'ask' ? 'ask' : '';
      const title = text(x && x.title, 120), key = text(x && x.key, 80), link = text(x && x.link, 200);
      if (!kind || !title) { out.push({ key, result: 'invalid', error: 'kind（did か ask）と title を入れてください' }); continue; }
      if (key && !KEY.test(key)) { out.push({ key, result: 'invalid', error: 'key は 1〜80 文字の英数字と ._:-' }); continue; }
      if (link && !/^#[A-Za-z0-9/=._%-]*$/.test(link)) { out.push({ key, result: 'invalid', error: 'link は管理画面の中の場所（#schedule/todo、#student=<ID> など）だけ' }); continue; }
      const opt = options(x.options);
      if (!opt.ok) { out.push({ key, result: 'invalid', error: opt.error }); continue; }
      // 選択肢の操作は、書くときに確かめて固める（何が起きるか＝does も、サーバーが書く）
      let bad = '';
      if (kind === 'ask' && opt.list) for (const o of opt.list) {
        if (!o.action) continue;
        try { const r = await checkOps(c, o.action); o.action = r.action; o.does = r.does; } catch (e) { if (!e || !e.code) throw e; bad = `選択肢「${o.label}」：${e.message}`; break; }
      }
      if (bad) { out.push({ key, result: 'invalid', error: bad }); continue; }
      if (kind === 'did' && opt.list && opt.list.some(o => o.action)) { out.push({ key, result: 'invalid', error: '操作は ask の選択肢にだけ付けられます' }); continue; }
      const row = { title, body: text(x.body, 2000), recommend: text(x.recommend, 400), options: JSON.stringify(opt.list || []), link, studentId: text(x.studentId, 60), lessonId: text(x.lessonId, 60) };
      if (kind === 'ask' && key) {
        const open = await c.db.prepare("select id from clerkNotes where noteKey = ? and kind = 'ask' and status = 'open'").bind(key).first();
        if (open) {
          await c.db.prepare('update clerkNotes set title = ?, body = ?, recommend = ?, options = ?, link = ?, studentId = ?, lessonId = ?, updatedAt = ?, version = version + 1 where id = ?')
            .bind(row.title, row.body, row.recommend, row.options, row.link, row.studentId, row.lessonId, now, open.id).run();
          out.push({ key, result: 'updated', id: open.id }); continue;
        }
        const dismissed = await c.db.prepare("select id, closedAt from clerkNotes where noteKey = ? and kind = 'ask' and status = 'dismissed' order by closedAt desc limit 1").bind(key).first();
        if (dismissed && x.reopen !== true) { out.push({ key, result: 'dismissedBefore', id: dismissed.id, note: '代表が見送った印です。事情が変わったときだけ reopen=true で出し直す' }); continue; }
      }
      const id = newId('cn');
      await c.db.prepare('insert into clerkNotes (id, kind, noteKey, title, body, recommend, options, link, studentId, lessonId, status, closedAt, closedBy, createdBy, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, kind, key, row.title, row.body, row.recommend, row.options, row.link, row.studentId, row.lessonId, kind === 'did' ? 'done' : 'open', kind === 'did' ? now : '', kind === 'did' ? by : '', by, now, now).run();
      out.push({ key, result: 'created', id });
    }
    await audit(c, 'clerkNotesWrite', '', { by, created: out.filter(o => o.result === 'created').length, updated: out.filter(o => o.result === 'updated').length });
    return { items: out };
  },
  'mcp/clerk/notes/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listNotes(c, b); },
  'mcp/clerk/notes/close': async (c, b) => { await requireStaff(c, b, 'manager'); return closeNotes(c, b, c.clerk ? 'clerk' : 'service'); },
  // 本人の答え（会話の AI が書く）。choice は選択肢の label か番号（1 から）。answer は本人の言葉。close=true でその場で済み
  'mcp/clerk/notes/answer': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (c.clerk) fail('service', '本人の答えは会話の AI（書き込みの鍵）が書く。事務員の鍵では書けません');
    const n = await c.db.prepare("select * from clerkNotes where id = ? and kind = 'ask'").bind(String(b.id || '')).first();
    if (!n) fail('notFound', 'お願いが見つかりません');
    if (n.status !== 'open') fail('alreadyClosed', 'このお願いはもう閉じています（' + n.status + '）');
    const opts = parse(n.options);
    let choice = '';
    if (b.choice !== undefined && b.choice !== null && b.choice !== '') {
      const i = typeof b.choice === 'number' ? b.choice - 1 : opts.findIndex(o => o.label === String(b.choice));
      if (!opts[i]) fail('badChoice', '選択肢は ' + (opts.map((o, k) => (k + 1) + '「' + o.label + '」').join('・') || '（このお願いには選択肢がありません）') + ' のどれか');
      choice = opts[i].label;
    }
    const words = text(b.answer, 600);
    if (!choice && !words) fail('needAnswer', 'choice か answer（本人の言葉）を入れてください');
    const answer = choice && words ? choice + '：' + words : choice || words, now = iso(c.now), close = b.close === true;
    await c.db.prepare("update clerkNotes set answer = ?, answeredAt = ?, answeredBy = 'owner', status = ?, closedAt = ?, closedBy = ?, closeNote = ?, updatedAt = ?, version = version + 1 where id = ? and status = 'open'")
      .bind(answer, now, close ? 'done' : 'open', close ? now : '', close ? 'owner' : '', close ? answer.slice(0, 400) : '', now, n.id).run();
    // 操作の付いた選択肢を選んだら、その操作を事務作業の依頼にする（代表の答え＝承認。事務員が次の朝に run_clerk_work で実行する）。その場で済ませた（close）ときは足さない
    const picked = choice ? opts.find(o => o.label === choice) : null;
    let work = null;
    if (picked && picked.action && !close) work = await addWork(c, 'owner', { title: text('答えのとおりに：' + picked.label, 120), body: text(n.title + (picked.does ? '\n' + picked.does : '') + (words ? '\n代表の言葉：' + words : ''), 2000), action: { ...picked.action, askId: n.id } });
    await audit(c, 'clerkNotesAnswer', '', { id: n.id, close, work: work ? work.id : '' });
    return { note: view(await c.db.prepare('select * from clerkNotes where id = ?').bind(n.id).first()), ...(work ? { work, next: '事務員が次の朝にこの操作をする（今すぐなら会話で操作して close=true）' } : {}) };
  },

  // 事務作業の依頼を足す（会話の AI が本人の言葉で。事務員の鍵では足せない＝事務員が自分に仕事を足して権限を広げない）
  'mcp/clerk/work/add': async (c, b) => {
    await requireStaff(c, b, 'manager');
    if (c.clerk) fail('service', '依頼は代表（管理画面か会話の AI）が入れます。事務員の鍵では入れられません');
    return { work: await addWork(c, 'owner', { title: b.title, body: b.body, dueDate: b.dueDate }) };
  },
  // 事務員が依頼を済み（done）か、できずに戻す（returned。result に理由と、代表にしてほしいこと）
  'mcp/clerk/work/finish': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const w = await openWork(c, b.id), status = b.status === 'returned' ? 'returned' : 'done', result = text(b.result, 1000);
    if (!result) fail('needResult', status === 'done' ? '何をしたかを result に書いてください' : 'できなかった理由と、代表にしてほしいことを result に書いてください');
    const a = parseAction(w.action);
    if (status === 'done' && a && a.type === 'confirmInvoice') fail('useTool', '請求の確定の依頼は confirm_invoice で進めます（済みはそこで付きます）');
    if (status === 'done' && a && a.type === 'lessonOps') fail('useTool', '授業の操作の依頼は run_clerk_work で進めます（済みはそこで付きます）');
    return { work: await closeWork(c, w, status, result, c.clerk ? 'clerk' : 'service') };
  },
  // 請求の確定（事務員に足した最初のお金の権限。2026-11-30 本人「今回のように事前に確認している場合はok…確認してないのに請求まで行うのは現時点ではNG」）。
  // 代表が請求のページで頼んだ依頼（action=confirmInvoice）だけ。月が終わっていて、期日（あれば）が来ていて、金額が依頼のときと同じときだけ確定する。ずれていたら確定せず代表に戻す
  'mcp/clerk/work/confirmInvoice': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const w = await openWork(c, b.id), a = parseAction(w.action);
    if (!a || a.type !== 'confirmInvoice') fail('notInvoice', 'この依頼は請求の確定ではありません');
    if (!String(w.createdBy).startsWith('staff:')) fail('notOwner', '代表が請求のページで頼んだ依頼だけ確定できます');
    const today = new Date(c.now + 9 * 3600e3).toISOString().slice(0, 10);
    if (a.month >= today.slice(0, 7)) fail('tooEarly', `${Number(a.month.slice(5))}月が終わってから確定します（依頼はそのまま）`, 409);
    if (w.dueDate && w.dueDate > today) fail('tooEarly', `${w.dueDate} になってから確定します（依頼はそのまま）`, 409);
    if (a.waitLine && !(await lineRecipients(c, a.familyId)).length) fail('waitLine', '公式 LINE がまだつながっていないので、確定せずに待ちます（依頼はそのまま。つながった次の朝に確定）', 409);
    const by = c.clerk ? 'clerk' : 'service';
    const p = await monthPreview(c, a.familyId, a.month);
    if (p.total !== Number(a.total)) {
      const back = await closeWork(c, w, 'returned', `金額が依頼のとき（${Number(a.total).toLocaleString('ja-JP')}円）から ${p.total.toLocaleString('ja-JP')}円 に変わったので、確定していません。請求のページで確かめて、確定するか頼み直してください。`, by);
      return { confirmed: false, work: back };
    }
    // 支払期限は通常どおり。期限までに支払える期間があるかは、代表が頼むときに確かめた（reviewed）
    const r = await confirmInvoice(c, a.familyId, a.month, 'clerk:' + w.id, Number(a.total), { reviewed: true });
    const done = await closeWork(c, w, 'done', `請求を確定しました（${Number(a.total).toLocaleString('ja-JP')}円）。保護者にお知らせしました。`, by);
    return { confirmed: true, invoice: r.invoice || null, work: done };
  },

  // 代表がお願いの選択肢で選んだ授業の操作を実行する（action.type=lessonOps。メールが届かないものだけ。cf/v2/clerk.mjs の checkOps）
  'mcp/clerk/work/run': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const w = await openWork(c, b.id), a = parseAction(w.action);
    if (!a || a.type !== 'lessonOps' || !Array.isArray(a.ops) || !a.ops.length) fail('notOps', 'この依頼は授業の操作ではありません（文の依頼は自分の道具で進めるか、finish_clerk_work で戻す）');
    if (w.createdBy === 'clerk') fail('notOwner', '代表が入れた依頼だけ実行できます');
    const today = new Date(c.now + 9 * 3600e3).toISOString().slice(0, 10);
    if (w.dueDate && w.dueDate > today) fail('tooEarly', `${w.dueDate} になってから進めます（依頼はそのまま）`, 409);
    return runOps(c, w, a, c.clerk ? 'clerk' : 'service');
  },

  // 管理画面（代表）
  'clerk/notes/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listNotes(c, b); },
  'clerk/work/add': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return { work: await addWork(c, 'staff:' + me.id, { title: b.title, body: b.body, dueDate: b.dueDate }) }; },
  'clerk/work/withdraw': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return { work: await closeWork(c, await openWork(c, b.id), 'withdrawn', text(b.note, 400) || '代表が取り下げた', 'staff:' + me.id) }; },
  'billing/confirm/delegate': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return { work: await delegateInvoice(c, me, b) }; },
  'clerk/notes/close': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return closeNotes(c, b, 'staff:' + me.id); },
};
