'use strict';
// 設計の大原則「人にメールが届く操作は、押す前に必ず確かめる」（AGENTS.md、2026-11-04 本人）。
// スタッフの画面で、メール（と公式 LINE）が届く道を呼ぶ前に confirm があることを見張る。メールが届く道を足したら、ここにも足す。
// 確認が別の形のもの: employment/invite（宛先を書いた必須のチェック）、admin/effects/test（代表あて）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROUTES = {
  'staff/schedule.js': ['schedule/lessons/ask', 'schedule/lessons/create', 'schedule/lessons/update', 'schedule/lessons/swap', 'schedule/lessons/cancel', 'schedule/lessons/tardy', 'schedule/lessons/renotify'],
  'staff/students.js': ['schedule/lessons/ask', 'admin/enrollment/offer', 'admin/enrollment/resend', 'admin/enrollment/book', 'admin/withdrawal/save'],
  'staff/billing.js': ['billing/plans/send', 'billing/plans/remind', 'billing/plans/consent', 'billing/confirm', 'billing/confirmMany', 'billing/void', 'billing/fees/decide', 'billing/fees/relief'],
  'staff/families.js': ['admin/families/invite', 'admin/renewal/offer', 'admin/enrollment/resend', 'admin/conditions/propose', 'admin/conditions/record', 'admin/specials/propose', 'admin/specials/record', 'admin/line/link', 'admin/line/group/notice'],
  'staff/app.js': ['admin/staff/invite', 'admin/staff/reinvite', 'admin/line/staff/link', 'admin/line/staff/invite'],
  'staff/extras.js': ['admin/terms/request', 'admin/effects/retry'],
  'staff/payroll.js': ['payroll/confirm'],
  'staff/home.js': ['admin/line/outbox/send', 'admin/line/messages/reply', 'admin/line/book', 'line/remind/send', 'line/students/send', 'billing/reminds/send'], // 公式 LINE で保護者に届く道（メールと同じ扱い。docs/LINE.md）
};
const WINDOW = 1500; // 呼び出しの前のこの文字数の中に確認があること（確定の前の計算が長い画面がある）

for (const [file, routes] of Object.entries(ROUTES)) {
  const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  for (const route of routes) {
    test(`${file}: ${route} asks before sending mail`, () => {
      const calls = [...src.matchAll(new RegExp(`call\\('${route}'`, 'g'))];
      assert.ok(calls.length, '呼び出しが見つかりません（道の名前が変わったら一覧を直す）');
      for (const m of calls) {
        const before = src.slice(Math.max(0, m.index - WINDOW), m.index);
        assert.match(before, /confirm\(/, `${route} の前に confirm がありません`);
      }
    });
  }
}

test('staff/schedule.js: the plain cancel button says mail goes out', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'staff/schedule.js'), 'utf8');
  assert.match(src, /a === 'sch-cancel' && !confirm\('[^']*メール/);
});

test('staff/employment.js: issuing an electronic contract says mail goes out', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'staff/employment.js'), 'utf8');
  assert.match(src, /kind==='em-issue'\)\{if\(.*confirm\('[^']*メール/);
});

// まとめて日時を直す（2026-12-09）: 確認はブラウザの confirm ではなく、届け先と届く文を見せる確かめの画面。
// 本当に保存して送る呼び出しは、その画面の「保存してメールを送る」を押したときの 1 か所だけ。ほかの呼び出しは下見（dryRun）
test('staff/schedule.js: schedule/lessons/moveMany saves only from the screen that shows who gets what', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'staff/schedule.js'), 'utf8');
  const calls = [...src.matchAll(/call\('schedule\/lessons\/moveMany', \{([^}]*)\}/g)];
  assert.ok(calls.length >= 2, '呼び出しが見つかりません');
  const real = calls.filter(m => !/dryRun: true/.test(m[1]));
  assert.equal(real.length, 1, '下見でない呼び出しは 1 か所だけ');
  assert.match(src.slice(real[0].index - 200, real[0].index), /a === 'sch-many-go' && sheet && sheet\.kind === 'moveMany'/);
  assert.match(src, /保護者に届く\$\{via\} 1 通/, '確かめの画面に、届くものと数を書く');
  assert.match(src, /esc\(p\.mail\.to\)[\s\S]{0,200}esc\(p\.mail\.subject\)[\s\S]{0,60}esc\(p\.mail\.body\)/, '届け先・件名・本文を見せる');
  assert.match(src, /data-action="sch-many-go"[^>]*>\$\{p\.mail \? `保存して\$\{via\}を送る` : '保存する'\}/, '届くときは、ボタンに送ると書く');
});
