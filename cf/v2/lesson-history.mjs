// 授業の履歴（2027-01-02 本人「実施済みにしちゃってるけど、間違えて取り消すみたいな時に、やっぱりそのログが残るような仕組みを整えておくといいですよね」）。
// 正本は auditLog（追記だけ）。ここは読むだけで、授業ごとに「いつ・だれが・何から何へ・なぜ」に組み直す。
// - 前からの記録（直す前の状態を残していなかったもの）は、その前の記録と今の授業から分かる範囲で埋める
// - 理由は操作のあとに選ぶ（schedule/lessons/reason → lessonReason。of = 理由を付ける記録の id。付け直すと、いちばん新しいものが効く）
import { selectIn } from './util.mjs';

const MOVES = ['lessonUpdate', 'lessonUpdateDone', 'lessonMoveAccept'];
const TO = { lessonAutoDone: 'done', lessonDone: 'done', lessonDecide: 'decided', lessonAgree: 'decided', lessonUnsend: 'held',
  lessonRest: 'rested', lessonSwap: 'rested', 'lessonRequest:rest': 'rested', lessonCancel: 'cancelled', 'lessonRequest:cancel': 'cancelled', lessonVoid: 'voided' };
const BACK = ['lessonUnrest', 'lessonUnvoid', 'lessonRequestWithdraw']; // もとに戻す操作（戻した先は detail.to）
const CHARGE = ['lessonNoCharge', 'lessonCharge'];
// ふつうに進んだだけの記録。これしか無い授業は「直した授業」ではない
const PLAIN = ['lessonAutoDone', 'lessonDone', 'lessonDecide', 'lessonAgree', 'lessonUnsend'];
// 塾が直した記録のうち、理由を選べるもの → 画面の選択肢の組
export const REASON_FOR = { lessonRest: 'rest', lessonCancel: 'rest', lessonVoid: 'void', lessonNoCharge: 'charge', lessonUpdate: 'move', lessonUpdateDone: 'move' };
const ACTIONS = [...MOVES, ...Object.keys(TO), ...BACK, ...CHARGE, 'lessonReason'].filter(a => a !== 'lessonAutoDone');
const FIELDS = ['subject', 'kind', 'deliveryMode', 'staffId'];
export const snapshot = l => ({ date: l.date, start: l.start, minutes: Number(l.minutes), subject: l.subject, kind: l.kind, deliveryMode: l.deliveryMode, staffId: l.staffId || '' });
const parse = t => { try { return JSON.parse(t || '{}') || {}; } catch { return {}; } };
const endMs = l => Date.parse(l.date + 'T' + l.start + ':00+09:00') + Number(l.minutes) * 60000;
const when = x => ({ date: x.date, start: x.start, minutes: Number(x.minutes) });

function moveChanges(d, after) {
  if (!d.before) return d.moved ? [{ k: 'when' }] : []; // 前の日時を残していなかったころの記録
  const b = { ...after, ...d.before }, out = [];
  if (b.date !== after.date || b.start !== after.start || Number(b.minutes) !== Number(after.minutes)) out.push({ k: 'when', from: when(b), to: when(after) });
  for (const k of FIELDS) if ((b[k] || '') !== (after[k] || '')) out.push({ k, from: b[k] || '', to: after[k] || '' });
  return out;
}

// lessons: lessons の行。返り値は 授業の id → { events（古い順）, edited, autoDone, undoTo, undoBlocked }
export async function historyOf(c, lessons) {
  const out = {};
  if (!lessons.length) return out;
  const ids = lessons.map(l => l.id), db = c.db, by = Object.fromEntries(ids.map(id => [id, []]));
  const rows = await selectIn(db, `select id, at, actorKind, actorId, action, target, detail from auditLog where target in {in} and action in (${ACTIONS.map(a => `'${a}'`).join(', ')})`, ids);
  // 自動の実施済みは 1 行に何件も入る（target は空、detail.ids）
  const first = lessons.reduce((m, l) => l.date < m ? l.date : m, lessons[0].date), since = new Date(Date.parse(first + 'T00:00:00Z') - 31 * 86400e3).toISOString();
  for (const r of (await db.prepare("select id, at, actorKind, actorId, action, detail from auditLog where target = '' and action = 'lessonAutoDone' and at >= ?").bind(since).all()).results)
    for (const id of parse(r.detail).ids || []) if (by[id]) by[id].push({ ...r, d: {} });
  for (const r of rows) by[r.target].push({ ...r, d: parse(r.detail) });
  const reqIds = rows.filter(r => r.action.startsWith('lessonRequest:')).map(r => parse(r.detail).request).filter(Boolean);
  const notes = Object.fromEntries((await selectIn(db, 'select id, note from lessonRequests where id in {in}', reqIds)).map(r => [r.id, r.note]));
  const subs = Object.fromEntries((await selectIn(db, 'select id, status from lessons where id in {in}', rows.filter(r => r.action === 'lessonSwap').map(r => parse(r.detail).doneId).filter(Boolean))).map(r => [r.id, r.status]));
  const names = Object.fromEntries((await db.prepare('select id, name from staff').all()).results.map(s => [s.id, s.name]));
  const whoOf = r => r.actorKind === 'staff' ? names[r.actorId] || 'スタッフ' : { service: 'AI', family: '保護者', student: '生徒' }[r.actorKind] || '自動';

  for (const l of lessons) {
    const list = by[l.id].sort((a, b) => a.id - b.id), events = [], reasons = {};
    for (const r of list) if (r.action === 'lessonReason') reasons[r.d.of] = r.d.reason || '';
    let cur = '', autoDone = false, rest = null;
    list.forEach((r, i) => {
      if (r.action === 'lessonReason') return;
      let changes = [];
      if (MOVES.includes(r.action)) {
        const next = list.slice(i + 1).find(x => MOVES.includes(x.action) && x.d.before);
        changes = moveChanges(r.d, { ...snapshot(l), ...(next ? next.d.before : {}), ...(r.d.after || {}) });
      } else if (CHARGE.includes(r.action)) changes = [{ k: 'charge', to: r.action === 'lessonCharge' }];
      else {
        const to = TO[r.action] || r.d.to;
        if (!to) return; // 状態が変わらない取り下げなど
        if (r.action === 'lessonAutoDone' && cur === 'done') return; // 同時に開いた画面が、同じ自動の実施済みを二重に残すことがある
        changes = [{ k: 'status', from: r.d.from || cur || (r.action === 'lessonAutoDone' ? 'decided' : ''), to }];
        cur = to;
        if (to === 'done') autoDone = r.action === 'lessonAutoDone'; // 人が押した・戻したものは自動と言わない
        rest = to === 'rested' ? r : null;
      }
      if (!changes.length) return;
      events.push({ id: r.id, at: r.at, action: r.action, who: whoOf(r), auto: r.action === 'lessonAutoDone', changes,
        reason: reasons[r.id] !== undefined ? reasons[r.id] : (!BACK.includes(r.action) && r.d.reason) || notes[r.d.request] || '', ...(r.action === 'lessonSwap' ? { swap: { date: r.d.date, start: r.d.start } } : {}), ...(Number(r.d.amount) ? { amount: Number(r.d.amount) } : {}) });
    });
    const edits = events.filter(e => !PLAIN.includes(e.action)), last = edits.at(-1);
    if (last && REASON_FOR[last.action]) last.ask = REASON_FOR[last.action];
    const h = { events, edited: edits.length > 0, autoDone: l.status === 'done' && autoDone };
    if (l.status === 'rested' && !l.voidedAt) {
      // お休みにする前の状態。残していなかったころの記録は、お休みにした時刻と終わりの時刻から決める
      const from = (rest && rest.d.from) || (rest && Date.parse(rest.at) >= endMs(l) ? 'done' : l.decidedAt ? 'decided' : 'proposed');
      h.restedFrom = from;
      h.undoTo = from === 'decided' && endMs(l) <= c.now ? 'done' : from; // 終わりの時刻を過ぎた確定の授業は、実施済みに戻る
      h.byFamily = !!rest && rest.action === 'lessonRequest:rest';
      h.undoBlocked = !!rest && rest.action === 'lessonSwap' && ['held', 'proposed', 'decided', 'done'].includes(subs[rest.d.doneId]);
    }
    out[l.id] = h;
  }
  return out;
}
