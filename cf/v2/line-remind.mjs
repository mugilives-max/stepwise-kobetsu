// 授業の前日の知らせ（docs/LINE.md 段 3。0047_line_reminds.sql）。2026-11-29 本人「段 3 に進む」
// - 明日の確定した授業を家族ごとにまとめ、公式 LINE で知らせる。グループ LINE がつながっていればグループへ（保護者に見えることに意味がある。11/28 の決まり）、なければ保護者 1 人ずつ
// - 押して送る段（段 4 で自動にするまでは代表が押す）。ホームの「明日の知らせ」→ #remind で、家族ごとに届け先と本文を見てから「送る」
// - メールでは送らない（今までも前日の知らせはメールで送っていない）。LINE のつながっていない家族は「LINE なし」と出すだけ
// - 同じ授業・同じ日時には二度送らない（lineReminds）。送る直前に、授業がまだ確定で同じ版か・つながりが外れていないかを確かめる（notice-policy.mjs）
//  line/remind/list … 明日（date）の家族ごとの届け先・本文・送ったか
//  line/remind/send … 1 家族に送る（list の confirm が今と合うときだけ）
import { fail, audit, iso, sha256Hex, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { todayJst, addDays, lessonLine } from './schedule.mjs';
import { isLive } from './accounts.mjs';
import { recordEffects } from './effects.mjs';
import { remindRecipients, remindLabel, lineReady } from './line-send.mjs';

const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8)) + '(' + WD[new Date(d + 'T00:00:00Z').getUTCDay()] + ')';

export function remindText(day, date, lessons) {
  const by = {};
  for (const l of lessons) (by[l.studentName] ||= []).push(l);
  const parts = Object.entries(by).map(([name, ls]) => `${name}さん\n` + ls.map(l => lessonLine(l) + (l.deliveryMode === 'online' ? '（オンライン）' + (l.meetUrl ? '\n' + l.meetUrl : '') : '')).join('\n'));
  return `【ステップワイズ】${day}（${md(date)}）の授業のお知らせです。\n\n${parts.join('\n\n')}\n\nお休み・遅れるときは、このトークでお知らせください。`;
}

export async function remindPlan(c, date) {
  const today = todayJst(c.now), day = date === today ? '今日' : date === addDays(today, 1) ? '明日' : md(date);
  const rows = (await c.db.prepare(`select l.*, s.familyId, s.familyName, s.givenName, ${CONTRACTOR('f')} familyLabel, f.status familyStatus from lessons l join students s on s.id = l.studentId join families f on f.id = s.familyId
    where l.date = ? and l.status = 'decided' order by l.start, s.familyName`).bind(date).all()).results;
  const sent = new Set((await c.db.prepare("select lessonId, at from lineReminds where at like ?").bind(date + ' %').all()).results.map(r => r.lessonId + '|' + r.at));
  const fams = {};
  for (const l of rows) (fams[l.familyId] ||= { familyId: l.familyId, familyLabel: l.familyLabel, active: l.familyStatus === 'active', lessons: [] }).lessons.push({ ...l, studentName: fullName(l) });
  const out = [];
  for (const f of Object.values(fams)) {
    const r = f.active ? await remindRecipients(c, f.familyId) : { kind: '', list: [] };
    const text = remindText(day, date, f.lessons);
    const left = f.lessons.filter(l => !sent.has(l.id + '|' + l.date + ' ' + l.start));
    out.push({ familyId: f.familyId, familyLabel: f.familyLabel, students: [...new Set(f.lessons.map(l => l.studentName))], lessonCount: f.lessons.length,
      via: r.list.length ? r.kind : '', to: remindLabel(r), ids: r.list.map(x => x.lineId), names: r.list.map(x => x.displayName), text, sent: !left.length,
      lessons: f.lessons.map(l => ({ id: l.id, version: l.version, date: l.date, start: l.start })),
      confirm: sha256Hex(JSON.stringify([date, f.familyId, r.list.map(x => x.lineId), text, f.lessons.map(l => [l.id, l.version])])).slice(0, 32) });
  }
  return { date, day, families: out };
}

// ホームの「明日の知らせ」の数：LINE で届く家族のうち、まだ送っていない家族
export async function remindWaiting(c) {
  if (!lineReady(c.env || {})) return 0;
  const p = await remindPlan(c, addDays(todayJst(c.now), 1));
  return p.families.filter(f => f.via && !f.sent).length;
}

const pickDate = (c, b) => { const today = todayJst(c.now), d = String(b.date || addDays(today, 1)); if (![today, addDays(today, 1)].includes(d)) fail('badDate', '送れるのは今日か明日の授業の知らせだけです'); return d; };
const view = f => { const { ids, names, lessons, ...v } = f; return v; };

export const lineRemindRoutes = {
  'line/remind/list': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const p = await remindPlan(c, pickDate(c, b));
    return { date: p.date, day: p.day, ready: lineReady(c.env || {}), families: p.families.map(view) };
  },
  'line/remind/send': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const date = pickDate(c, b), p = await remindPlan(c, date);
    const f = p.families.find(x => x.familyId === String(b.familyId || ''));
    if (!f) fail('notFound', 'その家族の授業がありません。画面を読み直してください', 404);
    if (!f.via) fail('noLine', 'この家族は LINE がつながっていません（何も送っていません）');
    if (f.sent) fail('already', 'もう送りました（二度は送りません）', 409);
    if (String(b.confirm || '') !== f.confirm) fail('stale', '届け先か授業が変わりました。画面を読み直してください（何も送っていません）', 409);
    const now = iso(c.now);
    const ins = await c.db.batch(f.lessons.map(l => c.db.prepare('insert or ignore into lineReminds (lessonId, at, familyId, createdBy, createdAt) values (?, ?, ?, ?, ?)').bind(l.id, l.date + ' ' + l.start, f.familyId, 'staff:' + c.actor.id, now)));
    if (ins.some(r => !r.meta || !r.meta.changes)) fail('already', 'ほかの操作で送られました（二度は送りません）', 409);
    const item = { kind: 'line', to: f.ids, names: f.names, familyId: f.familyId, text: f.text, notice: { type: 'remind', targets: f.lessons.map(l => ({ id: l.id, version: l.version })) }, audience: 'family', held: !(await isLive(c)) };
    const queued = await recordEffects(c.db, [item], c.now);
    c.queued = (c.queued || []).concat(queued);
    const effectId = queued[0] ? queued[0].id : null;
    if (!effectId) { await c.db.batch(f.lessons.map(l => c.db.prepare('delete from lineReminds where lessonId = ? and at = ? and effectId is null').bind(l.id, l.date + ' ' + l.start))); fail('notLive', '切り替え前のため送りません（何も送っていません）', 409); }
    if (effectId) await c.db.batch(f.lessons.map(l => c.db.prepare('update lineReminds set effectId = ? where lessonId = ? and at = ?').bind(effectId, l.id, l.date + ' ' + l.start)));
    await audit(c, 'lineRemind', f.familyId, { date, lessons: f.lessons.map(l => l.id), via: f.via });
    return { sent: true, to: f.to, effectId, queued: !!effectId };
  },
};
