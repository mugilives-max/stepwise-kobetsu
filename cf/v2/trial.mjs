// 入塾前の生徒（入塾の手続きが済んでいない人）の登録と、書面などで手続きしたときの入塾（2026-10-12 本人、手順書 #48）。
// - 生徒に trial = 1 の印を付ける。印の意味は「入塾前」。体験を受けたかどうかではない（2026-12-26 本人「そもそも体験生という区分がおかしいのかもね…体験を受けることが前提みたいになってる」。
//   それまでは「体験生」と呼び、授業をすべて無料の「体験」にしていた）。列の名前は変えていない。
// - 授業の種類は授業ごとに選ぶ。「体験」は無料（請求にも取消料にも入らない。講師の給与には入る）で、お知らせなしでそのまま確定できる。
//   ほかの種類は下書き・調整中までで、確定は入塾のあと。受講計画も下書きまで（util.mjs の assertFirm・assertPlanReady）。
// - 入塾は、生徒の画面の「入塾の案内を送る」→ 保護者の申込みで、そのまま trial = 0（enrollment.mjs）。同じ生徒の行のまま、記録・成績・授業も残る。
//   admin/trials/enroll（印を外すだけ）は、書面などで手続きしたときのために残す。入塾しなかった人は「入塾見送り」（trial-decline.mjs）。
import { fail, audit, newId, iso } from './util.mjs';
import { requireStaff } from './staff.mjs';
import { validGrade, GRADE_HINT } from '../../assets/v2/grade-options.js';

export const TRIAL_KIND = '体験';
export const isTrialLesson = l => !!l && String(l.kind || '') === TRIAL_KIND;
const todayJst = now => new Date(now + 9 * 3600e3).toISOString().slice(0, 10);
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(d + 'T00:00:00Z'));
const newLinkCode = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const text = (v, max, name) => { const s = String(v ?? '').trim(); if (s.length > max) fail('tooLong', `${name}は${max}文字以内で入れてください`); return s; };

export const trialRoutes = {
  // 入塾前の生徒を登録: 名字・名前（名前は空でもよい）・学年・学校・メモ。家族は「◯◯さん」で作る
  'admin/trials/create': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const familyName = text(b.familyName, 40, '名字'), givenName = text(b.givenName, 40, '名前');
    if (!familyName) fail('needName', '名字を入れてください');
    const grade = text(b.grade, 20, '学年'), school = text(b.school, 60, '学校'), note = text(b.note, 1000, 'メモ');
    if (!validGrade(grade)) fail('badGrade', GRADE_HINT);
    const now = iso(c.now), fid = newId('fa'), sid = newId('su');
    const link = newLinkCode();
    await c.db.batch([
      c.db.prepare("insert into families (id, guardianName, email, phone, note, status, testOnly, createdAt, updatedAt) values (?, '', '', '', ?, 'invited', 0, ?, ?)")
        .bind(fid, '入塾前の登録', now, now),
      c.db.prepare("insert into students (id, familyId, familyName, givenName, grade, school, note, status, linkCode, trial, createdAt, updatedAt) values (?, ?, ?, ?, ?, ?, ?, 'enrolled', ?, 1, ?, ?)")
        .bind(sid, fid, familyName, givenName, grade, school, note, link, now, now),
    ]);
    await audit(c, 'trialCreate', sid, { familyId: fid });
    return { studentId: sid, familyId: fid };
  },
  // 入塾にする: trial = 0、入塾日（既定は今日）。体験の授業はそのまま「体験」（無料）で残る
  'admin/trials/enroll': async (c, b) => {
    await requireStaff(c, b, 'manager');
    const s = await c.db.prepare('select * from students where id = ?').bind(String(b.studentId || '')).first();
    if (!s) fail('notFound', '生徒が見つかりません', 404);
    if (!s.trial) fail('notTrial', 'この生徒はもう入塾しています');
    if (s.declinedOn) fail('declined', '入塾見送りになっています。先に「入塾前に戻す」を押してください', 409);
    const on = String(b.enrolledOn || todayJst(c.now));
    if (!validDate(on)) fail('badDate', '入塾日を確かめてください');
    await c.db.prepare('update students set trial = 0, enrolledOn = ?, updatedAt = ?, version = version + 1 where id = ?').bind(on, iso(c.now), s.id).run();
    await audit(c, 'trialEnroll', s.id, { enrolledOn: on });
    return { studentId: s.id, enrolledOn: on };
  },
};
