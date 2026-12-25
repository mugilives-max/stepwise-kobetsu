// 外の AI（MCP の閲覧の道具）が読むための、読むだけの道（2026-12-06 本人「事実ごとに正を 1 つに決める」）。
// 同意・条件書と送信の記録は塾が正。Kura 側の AI が毎朝照らすのに、台帳を直接読むしか道が無かった。
// - admin/consents/list: 家族ごとの共通規約の同意（termsConsents・termsRequests）と、生徒ごとの個別受講条件書（conditions）が 無い・お願い中・同意済み のどれか
// - admin/notices/sent: 送信の控え（effects 表）のメールと LINE を、いつ・誰に・何の種類・成否まで。宛先のアドレスと本文は返さない
// どちらも何も書かない（片付けも送り直しもしない）。
import { fail, CONTRACTOR } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { currentTerms } from './terms.mjs';

const fullName = s => `${s.familyName} ${s.givenName}`.trim();
const validDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(Date.parse(v + 'T00:00:00+09:00'));
const jstDate = ms => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
const parse = s => { try { return JSON.parse(s) || {}; } catch { return {}; } };

// お知らせの種類（effects の payload.notice.type。cf/v2/notice-policy.mjs の表と同じ名前）
const TYPE_LABEL = { payroll: '給与明細の知らせ', lineStaffCode: '公式 LINE の連携の案内', plan: '受講計画書', condition: '個別受講条件書', special: '特別単価合意書', invoice: '請求', payRemind: '支払いの知らせ', invoiceVoid: '請求の取り消し', fee: 'キャンセル料', receipt: '入金の確認', reportAck: '振込の連絡の受け付け',
  schedule: '授業の日程の確認のお願い', lesson: '授業のお知らせ', moveOffer: '授業の日時の変更の案', requestAck: '連絡の受け付け', remind: '授業の前のリマインド',
  challenge: 'ログイン・登録の案内', lineReply: 'LINE の返事', lineMessage: 'LINE の連絡', terms: '共通規約の同意のお願い', renewal: '契約の更新の案内', consentCopy: '承諾の控え', lineLinked: 'LINE の結びつけの知らせ', other: 'そのほか' };
// notice が無い送信は、件名（LINE は 1 行目）から見分ける。見分けられないものは other で、件名をそのまま返す
function typeOf(kind, p, subject) {
  const t = p.notice && p.notice.type;
  if (t) return TYPE_LABEL[t] ? t : 'other';
  if (/控え/.test(subject)) return 'consentCopy';
  if (/契約更新|共通規約と個別受講条件書/.test(subject)) return 'renewal';
  if (/規約/.test(subject)) return 'terms';
  if (kind === 'line' && /受け取れ/.test(String(p.text || '').slice(0, 120))) return 'lineLinked';
  return 'other';
}
const result = r => r.status === 'sent' ? 'sent' : r.status === 'dismissed' ? 'notSent' : r.status === 'failed' ? (r.deliveryState === 'unknown' ? 'unknown' : 'failed') : 'pending';

export const serviceReadRoutes = {
  // 家族ごとの同意と条件書の状態。studentId か familyId で 1 家族に絞れる。指定なしは止めた家族を除く全家族
  'admin/consents/list': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const terms = await currentTerms(c.db);
    let familyId = String(b.familyId || '');
    if (b.studentId) {
      const s = await c.db.prepare('select familyId from students where id = ?').bind(String(b.studentId)).first();
      if (!s) fail('notFound', '生徒が見つかりません', 404);
      familyId = s.familyId;
    }
    const fams = familyId
      ? (await c.db.prepare(`select f.*, ${CONTRACTOR('f')} contractor from families f where f.id = ?`).bind(familyId).all()).results
      : (await c.db.prepare(`select f.*, ${CONTRACTOR('f')} contractor from families f where f.status <> 'stopped' order by f.testOnly, contractor`).all()).results;
    if (familyId && !fams.length) fail('notFound', '家族が見つかりません', 404);
    const where = familyId ? ' where familyId = ?' : '', bind = st => familyId ? st.bind(familyId) : st;
    const studs = (await bind(c.db.prepare('select id, familyId, familyName, givenName, grade, status from students' + where + ' order by createdAt')).all()).results;
    const consents = (await bind(c.db.prepare('select familyId, version, acceptedAt, via, actorKind from termsConsents' + where + ' order by id desc')).all()).results;
    const requests = (await bind(c.db.prepare("select familyId, version, requestedAt, mailed from termsRequests where status = 'open'" + (familyId ? ' and familyId = ?' : '') + ' order by requestedAt desc')).all()).results;
    const conds = (await bind(c.db.prepare("select c.id, c.studentId, c.no, c.status, c.fromMonth, c.termsVersion, c.proposedAt, c.agreedAt, c.agreedVia from conditions c join students s on s.id = c.studentId where c.status <> 'replaced'" + (familyId ? ' and s.familyId = ?' : '') + ' order by c.no desc')).all()).results;
    const offers = (await bind(c.db.prepare("select familyId, studentId, kind, offeredAt from enrollmentOffers where status = 'offered'" + (familyId ? ' and familyId = ?' : '') + ' order by offeredAt desc')).all()).results;
    const families = fams.map(f => {
      const last = consents.find(x => x.familyId === f.id) || null; // いちばん新しい同意の記録
      const agreedVersion = f.termsVersion || (last ? last.version : '');
      const req = terms.version && agreedVersion !== terms.version ? requests.find(x => x.familyId === f.id && x.version === terms.version) || null : null;
      const students = studs.filter(s => s.familyId === f.id).map(s => {
        const mine = conds.filter(x => x.studentId === s.id), latest = mine[0] || null, agreed = mine.find(x => x.status === 'agreed') || null;
        const offer = offers.find(o => o.studentId === s.id) || null;
        return { studentId: s.id, name: fullName(s), grade: s.grade || '', status: s.status,
          condition: { state: !latest ? 'none' : latest.status === 'proposed' ? 'requested' : 'agreed',
            ...(latest ? { no: latest.no, fromMonth: latest.fromMonth, termsVersion: latest.termsVersion, proposedAt: latest.proposedAt, agreedAt: latest.agreedAt, agreedVia: latest.agreedVia } : {}),
            // お願い中の新しい版があるとき、いま効いている前の合意
            ...(latest && latest.status === 'proposed' && agreed ? { inForce: { no: agreed.no, fromMonth: agreed.fromMonth, agreedAt: agreed.agreedAt } } : {}) },
          ...(offer ? { offer: { kind: offer.kind || 'enrollment', offeredAt: offer.offeredAt } } : {}) };
      });
      return { familyId: f.id, name: f.contractor || '', status: f.status, testOnly: !!f.testOnly,
        terms: { state: req ? 'requested' : agreedVersion ? 'agreed' : 'none', current: !!terms.version && agreedVersion === terms.version,
          version: agreedVersion, agreedAt: agreedVersion ? (f.termsAcceptedAt || (last ? last.acceptedAt : '')) : '', via: agreedVersion && last && last.version === agreedVersion ? last.via : '',
          request: req ? { version: req.version, requestedAt: req.requestedAt, mailed: !!req.mailed } : null },
        students };
    });
    return { terms: { version: terms.version, title: terms.title, from: terms.from }, families };
  },

  // 送ったメールと LINE（送信の控え）。期間は日本時間の日付で、既定は今日までの 14 日、長くて 92 日。studentId か familyId でその家族あてだけ
  'admin/notices/sent': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const to = b.to ? String(b.to) : jstDate(c.now), from = b.from ? String(b.from) : jstDate(Date.parse(to + 'T00:00:00+09:00') - 13 * 86400e3);
    if (!validDate(from) || !validDate(to)) fail('badDate', '期間は YYYY-MM-DD で指定してください');
    if (from > to) fail('badRange', '期間の始まりが終わりより後です');
    const start = Date.parse(from + 'T00:00:00+09:00'), end = Date.parse(to + 'T00:00:00+09:00') + 86400e3;
    if (end - start > 92 * 86400e3) fail('tooLong', '期間は 92 日までにしてください');
    let familyId = String(b.familyId || '');
    if (b.studentId) {
      const s = await c.db.prepare('select familyId from students where id = ?').bind(String(b.studentId)).first();
      if (!s) fail('notFound', '生徒が見つかりません', 404);
      familyId = s.familyId;
    }
    const includeStaff = b.includeStaff === true && !familyId;
    const fams = (await c.db.prepare(`select f.id, f.email, ${CONTRACTOR('f')} contractor from families f`).all()).results;
    const byId = Object.fromEntries(fams.map(f => [f.id, f])), byMail = Object.fromEntries(fams.filter(f => f.email).map(f => [String(f.email).toLowerCase(), f]));
    const staffByMail = includeStaff ? Object.fromEntries((await c.db.prepare("select name, email from staff where email <> ''").all()).results.map(s => [String(s.email).toLowerCase(), s.name])) : {};
    const staffById = includeStaff ? Object.fromEntries((await c.db.prepare('select id, name from staff').all()).results.map(s => [s.id, s.name])) : {};
    const LIMIT = 500;
    const rows = (await c.db.prepare("select id, createdAt, kind, payload, status, attempts, error, sentAt, deliveryState from effects where kind in ('mail', 'line') and createdAt >= ? and createdAt < ? order by id desc limit 2000")
      .bind(new Date(start).toISOString(), new Date(end).toISOString()).all()).results;
    const notices = [];
    for (const r of rows) {
      const p = parse(r.payload);
      const fam = r.kind === 'line' ? byId[p.familyId] : byMail[String(p.to || '').toLowerCase()];
      const audience = fam ? 'family' : p.to === 'TEACHER' ? 'owner' : p.audience === 'staff' || staffByMail[String(p.to || '').toLowerCase()] ? 'staff' : p.audience === 'family' || p.audience === 'line' ? 'family' : 'other';
      if (familyId ? !fam || fam.id !== familyId : audience !== 'family' && !includeStaff) continue;
      // LINE は本文しか無いので、件名の形（【ステップワイズ】…）で始まる 1 行目だけを件名として返す。自由な文（返事・連絡）は返さない
      const head = String(p.text || '').split(/\r?\n/)[0];
      const subject = (r.kind === 'line' ? (head.startsWith('【ステップワイズ】') ? head : '') : String(p.subject || '')).slice(0, 120);
      const type = typeOf(r.kind, p, subject);
      notices.push({ id: r.id, createdAt: r.createdAt, sentAt: r.sentAt || '', channel: r.kind, type, typeLabel: TYPE_LABEL[type], subject, audience,
        familyId: fam ? fam.id : '', toName: fam ? fam.contractor || '' : audience === 'owner' ? '代表' : staffById[p.staffId] || staffByMail[String(p.to || '').toLowerCase()] || '',
        result: result(r), attempts: r.attempts, ...(r.status !== 'sent' && r.error ? { error: String(r.error).slice(0, 200) } : {}), ...(p.testOnly ? { testOnly: true } : {}), ...(p.held ? { held: true } : {}) });
    }
    const count = k => notices.filter(n => n.result === k).length;
    return { from, to, count: notices.length, sent: count('sent'), failed: count('failed') + count('unknown'), pending: count('pending'), notSent: count('notSent'), truncated: notices.length > LIMIT || rows.length >= 2000, notices: notices.slice(0, LIMIT) };
  },
};
