// 外のサービス（MCP など）からの読み取り用の鍵。本文の serviceKey が Worker の Secret `V2_SERVICE_KEY` と一致したとき、
// 代表（owner）のスタッフとして「読むだけ」の操作を通す（SERVICE_READS）。書き込みは断る。
// 鍵は Cloudflare の Secret にだけ置く（文書・Git・チャットに書かない）。
import { sha256Hex } from './util.mjs';

export const SERVICE_READS = new Set([
  'students/list', 'students/hub', 'schedule/staff/range', 'home/today', 'monthly/overview',
  'billing/month', 'billing/family', 'billing/plans/list', 'billing/fees/list', 'plans/usage', 'students/plan',
  'records/pending', 'homework/reported', 'grades/overview', 'grades/student',
  'admin/families/list', 'admin/families/get', 'admin/effects/list', 'admin/terms/get','admin/backup/list','admin/conditions/get','admin/specials/get','admin/docs/sample',
  'admin/consents/list', 'admin/notices/sent', // 同意・条件書の状態と送信の記録（cf/v2/service-reads.mjs。2026-12-06）
]);
const same = (a, b) => a.length === b.length && sha256Hex(a) === sha256Hex(b); // 長さの違いで落ちる以外は時間が一定
// 鍵が合えば代表のスタッフの行、合わなければ null。鍵が設定されていなければ null
export async function serviceActor(c, key) {
  const expected = String(c.env.V2_SERVICE_KEY || '');
  if (expected.length < 32 || typeof key !== 'string' || !same(key, expected)) return null;
  const who = await c.db.prepare("select * from staff where status = 'active' and (contractType = 'owner' or roles like '%manager%') order by contractType = 'owner' desc, createdAt limit 1").first();
  return who || null;
}

// 書き込み用の鍵（V2_SERVICE_WRITE_KEY。読み取りの鍵とは別）。mcp/ の道（cf/v2/mcp-writes.mjs の SERVICE_WRITES）だけを、代表のスタッフとして通す。
// 鍵が設定されていなければ書き込みは誰にもできない。対象は V2_SERVICE_WRITE_SCOPE が 'all' でなければテスト用の生徒だけ。
export async function serviceWriteActor(c, key) {
  const expected = String(c.env.V2_SERVICE_WRITE_KEY || '');
  if (expected.length < 32 || typeof key !== 'string' || !same(key, expected)) return null;
  if (expected === String(c.env.V2_SERVICE_KEY || '')) return null; // 読み取りの鍵と同じ値なら通さない（読み取りの鍵を書き込みに上げない）
  const who = await c.db.prepare("select * from staff where status = 'active' and (contractType = 'owner' or roles like '%manager%') order by contractType = 'owner' desc, createdAt limit 1").first();
  return who || null;
}

// 事務員（AI）の鍵（V2_CLERK_KEY。読み取り・書き込みの鍵とは別。docs/CLERK.md 6 章、2026-11-27）。
// 通すのは CLERK_WRITES だけ（基本 NG で、限定した範囲から少しずつ広げる。2026-11-30 本人）: 代表の依頼の済み・戻し（mcp/clerk/work/finish）と、代表が請求のページで頼んだ請求の確定（mcp/clerk/work/confirmInvoice。保護者にお知らせが届く唯一の道。cf/v2/clerk.mjs）と、代表がお願いの選択肢で選んだ授業の操作（mcp/clerk/work/run。確定・日時の直し・調整中として見せる。メールが届かないものだけ。2026-12-01）。ほかは 下書きの保存・未送信の直し・読み戻し・お知らせのプレビュー（送らない）・実行記録・受講計画の下書き（新しい行だけ。docs/CLERK.md 4-9）。メールが届く道・保護者のページに出す道は通さない。
// 対象の範囲は書き込みと同じ V2_SERVICE_WRITE_SCOPE。
export const CLERK_WRITES = new Set(['mcp/lessons/save', 'mcp/lessons/fix', 'mcp/lessons/get', 'mcp/notices/preview', 'mcp/requests/get', 'mcp/plans/draft', 'mcp/exams/save', 'mcp/clerk/notes/write', 'mcp/clerk/notes/list', 'mcp/clerk/notes/close', 'mcp/clerk/work/finish', 'mcp/clerk/work/confirmInvoice', 'mcp/clerk/work/run', 'mcp/inbox/list', 'mcp/inbox/read', 'mcp/inbox/file', 'mcp/files/list', 'mcp/files/read', 'mcp/files/rename', 'mcp/tests/sessions/list', 'mcp/tests/prep', 'mcp/line/messages/list', 'mcp/line/messages/draft', 'mcp/line/outbox/draft']); // テストの日程は読むだけ（登録は会話の AI か管理画面） // 提出箱の振り分けは塾の中だけ（2026-11-27。cf/v2/inbox.mjs）
export async function serviceClerkActor(c, key) {
  const expected = String(c.env.V2_CLERK_KEY || '');
  if (expected.length < 32 || typeof key !== 'string' || !same(key, expected)) return null;
  if (expected === String(c.env.V2_SERVICE_KEY || '') || expected === String(c.env.V2_SERVICE_WRITE_KEY || '')) return null; // ほかの鍵と同じ値なら通さない
  const who = await c.db.prepare("select * from staff where status = 'active' and (contractType = 'owner' or roles like '%manager%') order by contractType = 'owner' desc, createdAt limit 1").first();
  return who || null;
}
