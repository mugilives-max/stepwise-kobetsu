'use strict';
// 紹介制度の 1 段目：見せる・たどる（cf/v2/referral.mjs、0059_referrals.sql、assets/v2/referral.js）。名前・連絡先はすべて架空。
// お金の計算は変えない（請求の行は 2 段目）。保護者にメール・LINE は送らない。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const GOOD = { name: '【テスト】佐藤 紹介', grade: '中学1年', contact: 'sato@example.invalid', message: '紹介で知りました。体験はできますか。', website: '', elapsed: 9000 };
async function world() {
  const { seed } = await import('../scripts/demo-seed.mjs');
  const { h, k } = await seed({ live: true });
  const parent = (await h.ok('family/login', { email: 'parent@example.invalid', password: 'family password 1' })).auth;
  const staff = (await h.ok('staff/login', { email: 'owner@example.invalid', password: 'correct horse battery' })).auth;
  return { h, k, parent, staff };
}

test('referral: hidden until it is opened; opens on a date', async () => {
  const { h, k, parent } = await world();
  assert.deepEqual(await h.ok('family/referral', { auth: parent }), { status: 200, ok: true, open: false, code: '' });
  assert.equal((await h.ok('student/referral', { k })).open, false);
  assert.equal(h.rows('select count(*) n from referralCodes')[0].n, 0);
  const { referralOpen } = await import('../cf/v2/referral.mjs');
  const at = s => Date.parse(s);
  assert.equal(referralOpen({ REFERRAL_OPEN: '2027-01-05' }, at('2027-01-04T14:59:00Z')), false); // 日本時間 1/4 23:59
  assert.equal(referralOpen({ REFERRAL_OPEN: '2027-01-05' }, at('2027-01-04T15:00:00Z')), true);  // 日本時間 1/5 0:00
  assert.equal(referralOpen({ REFERRAL_OPEN: '1' }, 0), true);
  assert.equal(referralOpen({ REFERRAL_OPEN: 'yes' }, at('2030-01-01T00:00:00Z')), false);
  assert.equal(referralOpen({}, 0), false);
  assert.equal((await h.call('family/referral', {})).status, 401);
});

test('referral: one code per family, the same for the parent and the student; the code says nothing about the family', async () => {
  const { h, k, parent } = await world(); h.env.REFERRAL_OPEN = '1';
  const a = await h.ok('family/referral', { auth: parent }), b = await h.ok('family/referral', { auth: parent }), s = await h.ok('student/referral', { k });
  assert.match(a.code, /^[A-HJKMNP-Z2-9]{8}$/);
  assert.equal(a.code, b.code); assert.equal(a.code, s.code);
  assert.equal(h.rows('select count(*) n from referralCodes')[0].n, 1);
  // だれでも確かめられるのは「使えるか」だけ
  assert.deepEqual(await h.ok('site/referral', { code: a.code.toLowerCase() }), { status: 200, ok: true, valid: true });
  assert.deepEqual(await h.ok('site/referral', { code: 'AAAAAAAA' }), { status: 200, ok: true, valid: false });
  assert.deepEqual(await h.ok('site/referral', {}), { status: 200, ok: true, valid: false });
  const fam = h.rows('select * from families where id = (select familyId from referralCodes)')[0];
  for (const v of [fam.id, fam.guardianName, fam.email]) assert.ok(!v || !a.code.toLowerCase().includes(String(v).toLowerCase()));
});

test('referral: an inquiry from the link keeps who referred; the manager sees it; nothing goes to any family', async () => {
  const { h, parent, staff } = await world(); h.env.REFERRAL_OPEN = '1';
  const { code } = await h.ok('family/referral', { auth: parent });
  const mails = h.mails().length, lines = h.rows("select count(*) n from effects where kind = 'line'")[0].n, invoices = JSON.stringify(h.rows('select * from invoices order by id'));
  await h.ok('site/inquiry', { ...GOOD, ref: code });
  await h.ok('site/inquiry', { ...GOOD, contact: 'other@example.invalid', ref: 'AAAAAAAA' }); // 使えない印は黙って捨てる
  await h.ok('site/inquiry', { ...GOOD, contact: 'none@example.invalid' });
  const rows = h.rows('select contact, refFamilyId, refCode from webInquiries order by receivedAt, contact');
  const famId = h.rows('select familyId from referralCodes')[0].familyId;
  assert.deepEqual({ ...rows.find(r => r.contact === GOOD.contact) }, { contact: GOOD.contact, refFamilyId: famId, refCode: code });
  assert.ok(rows.filter(r => r.contact !== GOOD.contact).every(r => r.refFamilyId === '' && r.refCode === ''));
  // 届くのは代表あての知らせだけ。紹介元は代表あての知らせにだけ書く
  const sent = h.mails().slice(mails);
  assert.equal(sent.length, 3); assert.ok(sent.every(m => m.audience === 'staff'));
  assert.match(sent[0].body, /紹介：架空 花子（/); assert.ok(!/紹介：/.test(sent[1].body + sent[2].body));
  assert.equal(h.rows("select count(*) n from effects where kind = 'line'")[0].n, lines);
  assert.equal(JSON.stringify(h.rows('select * from invoices order by id')), invoices); // お金には触れない
  // 代表の画面：LINE の連絡の並びに紹介元
  const list = await h.ok('admin/line/messages', { auth: staff });
  const web = list.threads.filter(t => t.who === 'web');
  assert.equal(web.length, 3);
  const hit = web.find(t => t.to === GOOD.contact);
  assert.equal(hit.ref.familyId, famId); assert.equal(hit.ref.name, '架空 花子'); assert.ok(hit.ref.students.length >= 1);
  assert.ok(web.filter(t => t !== hit).every(t => !t.ref));
  assert.ok(list.threads.every(t => !('refFamilyId' in t)));
  assert.equal(list.web.find(x => x.contact === GOOD.contact).referredBy.familyId, famId); // 会話の AI・事務員が読む形にも
});

test('referral: a code told in the official LINE talk is matched for people who are not linked yet', async () => {
  const { h, parent, staff } = await world(); h.env.REFERRAL_OPEN = '1';
  const { code } = await h.ok('family/referral', { auth: parent });
  const t = new Date(h.clock).toISOString();
  const add = (id, text) => {
    h.db2._sqlite.prepare("insert into lineContacts (id, kind, lineId, displayName, status, createdAt, updatedAt) values (?, 'user', ?, ?, 'pending', ?, ?)").run(id, 'U' + id, '架空 ' + id, t, t);
    h.db2._sqlite.prepare('insert into lineMessages (id, contactId, lineId, messageId, text, receivedAt) values (?, ?, ?, ?, ?, ?)').run('lm_' + id, id, 'U' + id, 'm' + id, text, t);
  };
  add('lc_ref', `はじめまして。紹介コードは ${code.toLowerCase()} です`);
  add('lc_none', 'はじめまして。体験を希望します。ABCDEFGH');
  const list = await h.ok('admin/line/messages', { auth: staff });
  assert.equal(list.threads.find(x => x.id === 'lc_ref').ref.name, '架空 花子');
  assert.equal(list.threads.find(x => x.id === 'lc_none').ref, undefined);
  const { codesIn } = await import('../cf/v2/referral.mjs');
  assert.deepEqual(codesIn('コードはＫ７Ｍ４Ｐ２ＸＱです'), ['K7M4P2XQ']);
  assert.deepEqual(codesIn('123456 と K7M4P2XQ9 と HELLO'), []); // 結びつけの番号（数字 6 桁）・長さの違うものは拾わない
});

test('referral screens: the two promises only, closable banner, words on every button, the lesson fee calculation is untouched', () => {
  const ui = read('assets/v2/referral.js');
  for (const s of ['体験授業 4回無料', '（通常2回まで）', 'オーダーメイドの授業をしています', '体験授業は通常2回までですが、ご紹介の方は4回、無料でじっくりお試しいただけます', '面談や体験授業だけでも、お気軽にお問い合わせください', '1回分', '（4,500円）', '入会が決まった翌月の授業料から', 'data-action="ref-close"', '>閉じる<', 'LINE で送る', '紹介文をコピー', 'line.me/R/share']) assert.ok(ui.includes(s), s);
  for (const bad of ['先生', '成績が上が', '1:2', '１：２']) assert.ok(!ui.includes(bad), bad); // 塾を先生と呼ばない・断定しない・友達どうしの 1:2 を約束しない
  // 条件（2026-12-06 本人）：無料の 4 回は体験として出す（入会はそのあと）・入会は最初の有料の月の請求の確定・何人でも 1 家庭につき 1 回分・きょうだいは無料だけ
  for (const s of ['通常2回までのところ4回です。初回から6週間以内にお受けください', 'ご入会は、体験授業のあとに決められます', '最初の有料の月のご請求が確定した、翌月の授業料から', '何人ご紹介いただいても、ご入会の1家庭につき1回分', 'ごきょうだいのご入会は、体験授業4回無料のみ']) assert.ok(ui.includes(s), s);
  for (const f of ['family/app.js', 'student/app.js']) { const s = read(f); assert.match(s, /referralBanner\(/); assert.match(s, /referralPage\(/); assert.match(s, /referralClick\(/); }
  const v = s => (/referral\.js\?v=([0-9a-z-]+)/.exec(s) || [])[1];
  assert.ok(v(read('family/app.js'))); assert.equal(v(read('family/app.js')), v(read('student/app.js')));
  // トップページ：印は問い合わせに付けて送るだけ。ブラウザに残さない
  const html = read('index.html');
  assert.match(html, /site\/referral/); assert.match(html, /ref: rcode/); assert.match(html, /id="refNote" hidden/); assert.match(html, /id="refLine" hidden/);
  const part = html.slice(html.indexOf('/* ---- referral link'), html.indexOf("var form = document.getElementById('inquiry')"));
  assert.ok(part.length > 200 && !/localStorage|sessionStorage|cookie/.test(part));
  // 代表の画面
  assert.match(read('staff/home.js'), /紹介：\$\{esc\(t\.ref\.name\)\}/);
  // 始める印は、本番では 2027-01-01（2026-12-06 本人。準備が整えば早める）
  assert.match(read('cf/wrangler.jsonc'), /"REFERRAL_OPEN": "2027-01-01"/);
  // 授業料の計算（plan-calc）には手を入れていない。請求に足すのは「ご紹介のお礼」の行だけ（2 段目。test/v2-referral-rewards.test.cjs）
  for (const f of ['cf/v2/monthly.mjs', 'cf/v2/plan-calc.mjs']) assert.ok(!/referral|紹介/.test(read(f)), f);
});
