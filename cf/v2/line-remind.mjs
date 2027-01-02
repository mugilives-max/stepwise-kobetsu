// 授業の前日の知らせ（docs/LINE.md 段 3。0047_line_reminds.sql）。2026-11-29 本人「段 3 に進む」
// - 明日の確定した授業を家族ごとにまとめ、公式 LINE で知らせる。代表が「授業のお知らせも送る」にしたグループ LINE があればグループへ、なければ保護者 1 人ずつ
// - 押して送る段（段 4 で自動にするまでは代表が押す）。ホームの「明日の知らせ」→ #remind で、家族ごとに届け先と本文を見てから「送る」
// - メールでは送らない（今までも前日の知らせはメールで送っていない）。LINE のつながっていない家族は「LINE なし」と出すだけ
// - 同じ授業・同じ日時には二度送らない（lineReminds）。送る直前に、授業がまだ確定で同じ版か・つながりが外れていないかを確かめる（notice-policy.mjs）
//  line/remind/list … 明日（date）の家族ごとの届け先・本文・送ったか
//  line/remind/send … 1 家族に送る（list の confirm が今と合うときだけ）
// - 面談も入れる（2026-11-29 本人「面談の日のリマインドとか…事務側に回していきたい」→「両方足して」）。家族の登録がある予定の面談だけ。面談の名前は塾の中のメモを含むので出さず「面談」とだけ書く
//   lineReminds の lessonId には面談の ID（mt_）も入る
// - 当日の朝の自動の知らせ（2026-12-02 本人「授業がある日のリマインド」→ 当日の朝・毎朝自動で送る）。「授業のお知らせも送る」にしたグループ LINE がある家族にだけ、
//   Worker の朝の定時（8:10）にその日の分を送る（autoRemindToday）。保護者 1 人ずつの家族は今までどおり代表が押す。送る決まり（確定・同じ版・二度送らない）は押すときと同じ
import { fail, audit, iso, sha256Hex, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { todayJst, addDays, lessonLine } from './schedule.mjs';
import { isLive } from './accounts.mjs';
import { recordEffects } from './effects.mjs';
import { remindRecipients, remindLabel, lineReady } from './line-send.mjs';
import { groupInfo } from './line-group.mjs';

const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const md = d => Number(d.slice(5, 7)) + '/' + Number(d.slice(8)) + '(' + WD[new Date(d + 'T00:00:00Z').getUTCDay()] + ')';
const endAt = (start, minutes) => { const m = Number(start.slice(0, 2)) * 60 + Number(start.slice(3, 5)) + Number(minutes); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const meetingLine = m => `・${md(m.date)} ${m.start}〜${endAt(m.start, m.minutes)}` + (m.deliveryMode === 'online' ? '（オンライン）' + (m.meetUrl ? '\n' + m.meetUrl : '') : '');

export function remindText(day, date, lessons, meetings = []) {
  const by = {};
  for (const l of lessons) (by[l.studentName] ||= []).push(l);
  const parts = Object.entries(by).map(([name, ls]) => `${name}さん\n` + ls.map(l => lessonLine(l) + (l.deliveryMode === 'online' ? '（オンライン）' + (l.meetUrl ? '\n' + l.meetUrl : '') : '')).join('\n'));
  if (meetings.length) parts.push('面談\n' + meetings.map(meetingLine).join('\n'));
  const what = lessons.length && meetings.length ? '授業と面談' : meetings.length ? '面談' : '授業';
  const tail = lessons.length ? 'お休み・遅れるときは、このトークでお知らせください。' : 'ご都合が悪くなったときは、このトークでお知らせください。';
  return `【ステップワイズ】${day}（${md(date)}）の${what}のお知らせです。\n\n${parts.join('\n\n')}\n\n${tail}`;
}

export async function remindPlan(c, date) {
  const today = todayJst(c.now), day = date === today ? '今日' : date === addDays(today, 1) ? '明日' : md(date);
  const rows = (await c.db.prepare(`select l.*, s.familyId, s.familyName, s.givenName, ${CONTRACTOR('f')} familyLabel, f.status familyStatus from lessons l join students s on s.id = l.studentId join families f on f.id = s.familyId
    where l.date = ? and l.status = 'decided' order by l.start, s.familyName`).bind(date).all()).results;
  const sent = new Set((await c.db.prepare("select lessonId, at from lineReminds where at like ?").bind(date + ' %').all()).results.map(r => r.lessonId + '|' + r.at));
  const meets = (await c.db.prepare(`select m.*, ${CONTRACTOR('f')} familyLabel, f.status familyStatus from meetings m join families f on f.id = m.familyId
    where m.date = ? and m.status = 'scheduled' order by m.start`).bind(date).all()).results;
  const fams = {}, fam = r => (fams[r.familyId] ||= { familyId: r.familyId, familyLabel: r.familyLabel, active: r.familyStatus === 'active', lessons: [], meetings: [] });
  for (const l of rows) fam(l).lessons.push({ ...l, studentName: fullName(l) });
  for (const m of meets) fam(m).meetings.push(m);
  const out = [];
  for (const f of Object.values(fams)) {
    const r = f.active ? await remindRecipients(c, f.familyId) : { kind: '', list: [] };
    const text = remindText(day, date, f.lessons, f.meetings);
    const items = [...f.lessons.map(l => ({ id: l.id, version: l.version, date: l.date, start: l.start })), ...f.meetings.map(m => ({ id: m.id, version: m.version, date: m.date, start: m.start, meeting: true }))];
    const left = items.filter(l => !sent.has(l.id + '|' + l.date + ' ' + l.start));
    out.push({ familyId: f.familyId, familyLabel: f.familyLabel, students: [...new Set(f.lessons.map(l => l.studentName))], lessonCount: f.lessons.length, meetingCount: f.meetings.length,
      via: r.list.length ? r.kind : '', to: remindLabel(r), ids: r.list.map(x => x.lineId), names: r.list.map(x => x.displayName), text, sent: !left.length,
      lessons: items,
      confirm: sha256Hex(JSON.stringify([date, f.familyId, r.list.map(x => x.lineId), text, items.map(l => [l.id, l.version])])).slice(0, 32) });
  }
  return { date, day, families: out };
}

// ホームの「明日の知らせ」の数：LINE で届く家族のうち、まだ送っていない家族
export async function remindWaiting(c) {
  if (!lineReady(c.env || {})) return 0;
  const p = await remindPlan(c, addDays(todayJst(c.now), 1));
  return p.families.filter(f => f.via && !f.sent).length;
}

const pickDate = (c, b) => { const today = todayJst(c.now), d = String(b.date || addDays(today, 1)); if (![today, addDays(today, 1)].includes(d)) fail('badDate', '送れるのは今日か明日の知らせだけです'); return d; };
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
    if (!f) fail('notFound', 'その家族の授業・面談がありません。画面を読み直してください', 404);
    if (!f.via) fail('noLine', 'この家族は LINE がつながっていません（何も送っていません）');
    if (f.sent) fail('already', 'もう送りました（二度は送りません）', 409);
    if (String(b.confirm || '') !== f.confirm) fail('stale', '届け先か授業・面談が変わりました。画面を読み直してください（何も送っていません）', 409);
    return await sendRemind(c, f, date, 'staff:' + c.actor.id);
  },
};

// 当日の朝の自動の知らせ（Worker の朝の定時。cf/v2/index.mjs の runV2Scheduled）。グループ LINE がつながった家族のうち、まだ送っていない家族だけ
export async function autoRemindToday(c) {
  const date = todayJst(c.now), p = await remindPlan(c, date), out = [];
  for (const f of p.families.filter(x => x.via === 'group' && !x.sent && x.lessonCount > 0)) {
    try { const r = await sendRemind(c, f, date, 'system:auto'); out.push({ familyId: f.familyId, sent: r.queued }); }
    catch (e) { out.push({ familyId: f.familyId, error: e.code || 'error' }); }
  }
  return out;
}

async function sendRemind(c, f, date, by) {
    const now = iso(c.now), members = f.via === 'group' ? (await groupInfo(c.env, f.ids[0])).members : null; // グループは人数分で数える
    const ins = await c.db.batch(f.lessons.map(l => c.db.prepare('insert or ignore into lineReminds (lessonId, at, familyId, createdBy, createdAt) values (?, ?, ?, ?, ?)').bind(l.id, l.date + ' ' + l.start, f.familyId, by, now)));
    if (ins.some(r => !r.meta || !r.meta.changes)) fail('already', 'ほかの操作で送られました（二度は送りません）', 409);
    const item = { kind: 'line', to: f.ids, names: f.names, ...(f.via === 'group' ? { group: true, ...(members ? { members } : {}) } : {}), familyId: f.familyId, text: f.text, notice: { type: 'remind', targets: f.lessons.map(l => ({ id: l.id, version: l.version, ...(l.meeting ? { meeting: true } : {}) })) }, audience: 'family', held: !(await isLive(c)) };
    const queued = await recordEffects(c.db, [item], c.now);
    c.queued = (c.queued || []).concat(queued);
    const effectId = queued[0] ? queued[0].id : null;
    if (!effectId) { await c.db.batch(f.lessons.map(l => c.db.prepare('delete from lineReminds where lessonId = ? and at = ? and effectId is null').bind(l.id, l.date + ' ' + l.start))); fail('notLive', '切り替え前のため送りません（何も送っていません）', 409); }
    if (effectId) await c.db.batch(f.lessons.map(l => c.db.prepare('update lineReminds set effectId = ? where lessonId = ? and at = ?').bind(effectId, l.id, l.date + ' ' + l.start)));
    await audit(c, 'lineRemind', f.familyId, { date, lessons: f.lessons.filter(l => !l.meeting).map(l => l.id), meetings: f.lessons.filter(l => l.meeting).map(l => l.id), via: f.via, by });
    return { sent: true, to: f.to, effectId, queued: !!effectId };
}
