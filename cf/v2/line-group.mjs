// 家族のグループ LINE（docs/LINE.md 16 章。0070_line_group_send.sql）。2027-01-02 本人「その機能を作っといてくれますか？」
// - 公式アカウントを招いたグループを、代表が契約者の画面で家族とつなぐ・外す。つなぐだけではグループに何も届かない
// - 送るのは line-inbox.mjs の admin/line/outbox/send（代表が届け先・人数・本文を見て押したときだけ）
// - 間違えた家族につながないよう、つなぐ前・送る前に、今のグループ名・人数と、つながっている保護者がそのグループにいるかを LINE に聞く。グループの会話は読まない・残さない
//  admin/line/group         … 代表：グループの今の姿（名前・人数・だれがいるか）。何も送らない・つながない
//  admin/line/group/notice  … 代表：授業のお知らせ（前日・当日の朝）をこのグループに送るかを切り替える。はじめは送らない
import { fail, audit, iso, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { lineReady } from './line-send.mjs';

async function get(env, path, fetcher) {
  try {
    const r = await fetcher('https://api.line.me/v2/bot/group/' + path, { headers: { Authorization: 'Bearer ' + env.LINE_CHANNEL_ACCESS_TOKEN }, signal: AbortSignal.timeout(8000) });
    return { status: r.status, body: r.ok ? await r.json() : null };
  } catch { return { status: 0, body: null }; }
}
// 今のグループ名と人数。gone は公式アカウントがもういない。読めなかったときは name ''・members null（人数は公式アカウントを除く。通数もこの人数分）
export async function groupInfo(env, groupId, fetcher = fetch) {
  const id = encodeURIComponent(groupId), [s, n] = await Promise.all([get(env, id + '/summary', fetcher), get(env, id + '/members/count', fetcher)]);
  return { gone: s.status === 404 || n.status === 404, name: s.body ? String(s.body.groupName || '').slice(0, 80) : '', members: n.body && Number.isInteger(n.body.count) ? n.body.count : null };
}
export const groupLabel = (name, members = null) => `グループ LINE（${name || '名前なし'}${members === null ? '' : `・${members}人`}）`;
export const GONE = '公式アカウントがこのグループに入っていません。グループに招き直してください（何も送っていません）';

// つながっている保護者・生徒の LINE のうち、このグループにいる人。mine はこの家族、others は別の家族（テスト用の家族には代表の LINE がつながっていることがあるので見ない）
const CHECK_MAX = 30; // 1 回に LINE に聞く人数（この家族の人から先に聞く）
async function whoIsIn(c, groupId, familyId, fetcher) {
  const rows = (await c.db.prepare(`select l.lineId, l.displayName, f.id familyId, f.testOnly, ${CONTRACTOR('f')} familyName from lineContacts l left join students s on s.id = l.studentId and l.studentId <> ''
    join families f on f.id = case when l.studentId <> '' then s.familyId else l.familyId end where l.kind = 'user' and l.status = 'linked'`).all()).results
    .filter(r => r.familyId === familyId || !r.testOnly).sort((a, b) => (b.familyId === familyId) - (a.familyId === familyId));
  const asked = rows.slice(0, CHECK_MAX), at = await Promise.all(asked.map(r => get(c.env, encodeURIComponent(groupId) + '/member/' + encodeURIComponent(r.lineId), fetcher)));
  const here = asked.filter((r, i) => at[i].body && at[i].body.userId === r.lineId);
  return { known: rows.filter(r => r.familyId === familyId).length, mine: here.filter(r => r.familyId === familyId).map(r => r.displayName || '名前なし'),
    others: [...new Set(here.filter(r => r.familyId !== familyId).map(r => r.familyName || '名前なし'))] };
}

async function groupRow(c, id) {
  const row = await c.db.prepare("select * from lineContacts where id = ? and kind = 'group'").bind(String(id || '')).first();
  if (!row || !['linked', 'pending'].includes(row.status)) fail('notFound', 'そのグループが見つかりません。画面を読み直してください', 404);
  return row;
}

export const lineGroupRoutes = {
  'admin/line/group': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const row = await groupRow(c, b.contactId), familyId = row.status === 'linked' ? row.familyId : String(b.familyId || '');
    if (!lineReady(c.env || {})) fail('notReady', '公式 LINE の設定がまだです', 409);
    const info = await groupInfo(c.env, row.lineId);
    if (info.gone) fail('groupGone', GONE, 409);
    if (info.name && info.name !== row.displayName) await c.db.prepare('update lineContacts set displayName = ?, updatedAt = ? where id = ?').bind(info.name, iso(c.now), row.id).run();
    const name = info.name || row.displayName;
    return { contactId: row.id, name, members: info.members, to: groupLabel(name, info.members), ...(b.check ? await whoIsIn(c, row.lineId, familyId, fetch) : {}) };
  },
  'admin/line/group/notice': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const row = await groupRow(c, b.contactId), on = b.on === true ? 1 : 0;
    const r = await c.db.prepare("update lineContacts set lessonNotice = ?, updatedAt = ? where id = ? and status = 'linked'").bind(on, iso(c.now), row.id).run();
    if (!r.meta || !r.meta.changes) fail('conflict', 'このグループはまだ家族とつながっていません', 409);
    await audit(c, 'lineGroupNotice', row.familyId, { contact: row.id, on: !!on });
    return { on: !!on };
  },
};
