// 事務員（AI）の実行記録とお願い（docs/CLERK.md 5 章、0041_clerk_notes.sql）。2026-11-27 本人「段階1を進めて」
//  mcp/clerk/notes/write … 事務員が実行記録（did）と代表の番（ask）を書く。同じ noteKey の未済は書き直す。見送られた noteKey は出し直さない
//  mcp/clerk/notes/list  … 未済の代表の番と、近い日の実行記録を読む（事務員が起きたとき、済んだものを確かめる）
//  mcp/clerk/notes/close … 事務員が、片づいた代表の番を済みにする（代表が管理画面で済ませた操作を読み戻したとき）
//  mcp/clerk/notes/answer … 会話の AI が、本人の答えを書く（書き込みの鍵だけ。事務員の鍵では通さない）。2026-11-29 本人「web からの入力は極力減らし、web 入力はあくまでも補助的に」
//                           その場で済ませたら close=true で済み。事務員に任せる分が残るなら未済のまま、次に起きた事務員が答えを読んで動く
//  clerk/notes/list … 管理画面（代表）。事務員からの画面は見るだけで、答えは会話で（Kura と同じ形）。clerk/notes/close は前の画面のために残す
// 入口は 事務員の鍵（V2_CLERK_KEY。cf/v2/service.mjs の CLERK_WRITES）か書き込みの鍵か、代表のログイン。
import { fail, audit, newId, iso } from './util.mjs';
import { requireStaff } from './staff.mjs';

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
  const list = v.map(o => ({ label: text(o && (o.label ?? o), 80), recommended: !!(o && o.recommended) })).filter(o => o.label);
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
  return { asks, log };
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
    await audit(c, 'clerkNotesAnswer', '', { id: n.id, close });
    return { note: view(await c.db.prepare('select * from clerkNotes where id = ?').bind(n.id).first()) };
  },

  // 管理画面（代表）
  'clerk/notes/list': async (c, b) => { await requireStaff(c, b, 'manager'); return listNotes(c, b); },
  'clerk/notes/close': async (c, b) => { const me = await requireStaff(c, b, 'manager'); return closeNotes(c, b, 'staff:' + me.id); },
};
