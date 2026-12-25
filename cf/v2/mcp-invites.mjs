// 案内のメールを会話から送る（2026-12-25 本人「基本的にmcpは会話で使うツールなので」→「2つとも作って」）。
//  mcp/staff/line-invite   … 登録済みの講師に、公式 LINE の友だち追加のリンクと合言葉を送る（line-staff-code.mjs。代表だけ）
//  mcp/enrollment/invite   … 作ってある入塾の案内を、保護者のメールアドレスへ送る（受講条件はそのまま。リンクは作り直す）
// 決まりは画面と同じ（ここは入口だけ）。dryRun の confirm が合うときだけ送る。事務員の鍵では通らない。
// 合言葉と招待のリンクは会話に返さない（ログイン・給与の知らせの鍵になるため）。控えの文では伏せる。
import { fail, sha256Hex, normEmail } from './util.mjs';
import { requireStaff, requireOwner } from './staff.mjs';
import { beginRequest, finishRequest, repeatedRequest, studentWithFamily, checkScope, maskEmail } from './mcp-writes.mjs';
import { canGuideStaff, guideText, hideStaffCode } from './line-staff-code.mjs';
import { STAFF_LINE_SUBJECT, staffLineMailBody, lineRoutes } from './line.mjs';
import { bookInvite, bookingTime, bookingText, bookingOf } from './invite-booking.mjs';
import { enrollmentRoutes, enrollInviteMail, checkFamilyEmail, saveFamilyEmail } from './enrollment.mjs';

export const INVITE_WRITES = ['mcp/staff/line-invite', 'mcp/enrollment/invite', 'mcp/families/email', 'mcp/enrollment/unbook'];
const fullName = s => [s.familyName, s.givenName].filter(Boolean).join(' ');
const hash = v => sha256Hex(JSON.stringify(v)).slice(0, 32);
const notClerk = c => { if (c.clerk) fail('clerk', 'この操作は代表との会話からだけできます', 403); };
const needConfirm = (b, confirm) => { if (b.confirm !== confirm) fail('needConfirm', '内容が見せたときと違うか、確認値がありません。dryRun で見せ直してから confirm を付けてください（何も送っていません）', 409); };

export const mcpInviteRoutes = {
  // 保護者のメールアドレスの登録だけ。メールは出ない（保護者ページに登録する前の家族だけ。登録後のアドレスはログインに使うので管理画面で）
  'mcp/families/email': async (c, b) => {
    notClerk(c); await requireStaff(c, b, 'manager');
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const again = await repeatedRequest(c, b, 'familyEmail'); if (again) return again;
    const f = await c.db.prepare('select * from families where id = ?').bind(s.familyId).first(), email = await checkFamilyEmail(c, f, b.email);
    if (email === f.email) fail('already', 'このアドレスはもう登録されています', 409);
    const input = { familyId: f.id, email }, confirm = hash(['familyEmail', input, f.version]);
    const shown = { student: fullName(s), email, replaces: maskEmail(f.email), mails: 0 };
    if (b.dryRun === true) return { dryRun: true, ...shown, confirm, note: 'アドレスを登録するだけで、メールは届きません。' + (f.email ? '前のアドレスへ送った招待のリンクは使えなくなります。' : '前に渡した QR・リンクはそのまま使えます。') + '招待を送るのは send_enrollment_invite です' };
    needConfirm(b, confirm);
    await beginRequest(c, b.requestId, 'familyEmail', input);
    await saveFamilyEmail(c, f, email);
    const result = { requestId: b.requestId, ...shown, email: maskEmail(email) };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  'mcp/staff/line-invite': async (c, b) => {
    notClerk(c); await requireOwner(c, b);
    const who = await c.db.prepare("select * from staff where id = ? and contractType = 'employee'").bind(String(b.staffId || '')).first();
    if (!who || who.status !== 'active') fail('notFound', '利用中の講師だけに送れます（招待中の講師には、招待のメールに同じ案内が入ります）', 404);
    if (String(c.env.V2_SERVICE_WRITE_SCOPE || '') !== 'all' && !/^【テスト】/.test(who.familyName || who.name)) fail('outOfScope', 'いまはテスト用の講師（名字が【テスト】）だけ扱えます（V2_SERVICE_WRITE_SCOPE）', 403);
    const again = await repeatedRequest(c, b, 'staffLineInvite'); if (again) return again;
    if (!await canGuideStaff(c, who)) fail('already', 'この講師はもう LINE とつながっているか、公式 LINE がまだ使えません', 409);
    const input = { staffId: who.id, email: who.email }, confirm = hash(['staffLineInvite', input]);
    const shown = { name: who.name, mail: { to: maskEmail(who.email), subject: STAFF_LINE_SUBJECT, body: hideStaffCode(staffLineMailBody(guideText(c.env, 'XXXXXXXX'))) }, mails: 1 };
    if (b.dryRun === true) return { dryRun: true, ...shown, confirm, note: '講師にこのメールが 1 通届きます（取り消せません）。合言葉は 7 日・1 回だけ有効で、前に送った合言葉は使えなくなります。講師が合言葉を公式 LINE に送ると、給与のお知らせが LINE にも届きます' };
    needConfirm(b, confirm);
    await beginRequest(c, b.requestId, 'staffLineInvite', input);
    await lineRoutes['admin/line/staff/invite'](c, { staffId: who.id, email: who.email });
    const result = { requestId: b.requestId, ...shown };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },

  // 招待の予約の取り消し。何も送らない
  'mcp/enrollment/unbook': async (c, b) => {
    notClerk(c); await requireStaff(c, b, 'manager');
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const o = await c.db.prepare("select o.id from enrollmentOffers o join inviteBookings k on k.offerId = o.id and k.status = 'waiting' where o.studentId = ? limit 1").bind(s.id).first();
    if (!o) fail('noBooking', '取り消せる予約がありません（もう送ったか、取り消し済みです）', 409);
    const k = await bookingOf(c.db, o.id);
    if (b.dryRun === true) return { dryRun: true, student: fullName(s), sendAt: k.when, note: 'この予約を取り消します。メールは届きません' };
    await enrollmentRoutes['admin/enrollment/unbook'](c, { offerId: o.id });
    return { student: fullName(s), cancelled: k.when };
  },

  'mcp/enrollment/invite': async (c, b) => {
    notClerk(c); await requireStaff(c, b, 'manager');
    const s = await studentWithFamily(c, b.studentId); checkScope(c, s);
    const again = await repeatedRequest(c, b, 'enrollInvite'); if (again) return again;
    const offer = await c.db.prepare("select * from enrollmentOffers where studentId = ? and kind = 'enroll' and status = 'offered' order by offeredAt desc limit 1").bind(s.id).first();
    if (!offer) fail('noOffer', '申込み待ちの入塾の案内がありません。先に管理画面の「入塾に招待」か、生徒の画面の「入塾の手続き」で受講条件を決めて案内を作ってください', 409);
    const f = await c.db.prepare('select * from families where id = ?').bind(s.familyId).first();
    if (f.status === 'stopped') fail('stopped', '停止中の家族には案内できません', 409);
    if (f.passHash) fail('registered', 'この家族は保護者ページに登録済みです。申込みは保護者ページの「入塾のお申込み」からできます', 409);
    // 送るのは登録済みのアドレスだけ。登録は mcp/families/email（送信とは別の操作）。b.email は宛先の照合用で、登録と違えば止める
    const email = f.email;
    if (!email) fail('needEmail', '保護者のメールアドレスがまだ登録されていません。先に登録してください（登録だけではメールは届きません）', 409);
    if (b.email && normEmail(b.email) !== email) fail('emailMismatch', '登録済みのアドレスと違います。直すときは、先にアドレスを登録し直してください（何も送っていません）', 409);
    const cond = await c.db.prepare('select * from conditions where id = ?').bind(offer.conditionId).first();
    if (!cond || cond.status !== 'proposed') fail('staleCondition', '個別受講条件書が変わっています。管理画面で案内し直してください', 409);
    const sendAt = b.sendAt ? bookingTime(b.sendAt, c.now) : '', booked = await bookingOf(c.db, offer.id);
    const input = { offerId: offer.id, email, ...(sendAt ? { sendAt } : {}) }, confirm = hash(['enrollInvite', input, offer.version, cond.id, ...(sendAt ? [sendAt] : [])]);
    const mail = enrollInviteMail(s, cond);
    const shown = { student: fullName(s), mail: { to: maskEmail(email), subject: mail.subject, body: mail.body('（招待のリンク）') }, mails: 1,
      condition: { fromMonth: cond.fromMonth, minutes: cond.minutes, fee: cond.fee, deliveryMode: cond.deliveryMode, groupSize: cond.groupSize, subjects: cond.subjects, note: cond.note } };
    if (booked && booked.status === 'waiting') shown.replacesBooking = booked.when;
    if (sendAt) shown.sendAt = bookingText(sendAt);
    if (b.dryRun === true) return { dryRun: true, ...shown, confirm, note: (sendAt ? `${bookingText(sendAt)} に送る予約です（送る前なら取り消せます。アドレスか受講条件が変わったら送らず、代表に知らせます）。` : '') + '保護者にこのメールが 1 通届きます（届いたあとは取り消せません）。リンクは 7 日有効で、前に作った QR・リンクは使えなくなります。受講条件（condition）は作ってある案内のまま。変えるときは管理画面の「条件を変えて案内し直す」' };
    needConfirm(b, confirm);
    await beginRequest(c, b.requestId, 'enrollInvite', input);
    const sent = sendAt ? await bookInvite(c, offer.id, b.sendAt, email) : await enrollmentRoutes['admin/enrollment/resend'](c, { offerId: offer.id });
    const result = sendAt ? { requestId: b.requestId, ...shown, mails: 0, booked: true, mailed: false } : { requestId: b.requestId, ...shown, mailed: sent.mailed };
    await finishRequest(c, b.requestId, 'done', result);
    return result;
  },
};
