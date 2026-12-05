// 規約のページ（サイトの /terms/）は、保護者ページかスタッフの画面にログインしている人だけが開ける
// （2026-12-05 本人「規約のページも保護者ページからだけ開けるようにして」）。0058_terms_passes.sql、関門は cf/site/terms-gate.mjs。
//  terms/pass       … ログイン中の保護者・スタッフ：通行証を 1 枚出す（7 日。規約のページが Cookie に入れる）
//  site/terms/check … 関門から：通行証が生きているか（ログインなし。はい・いいえだけを返す）
import { newToken, sha256Hex, iso } from './util.mjs';
import { requireFamily } from './family.mjs';
import { requireStaff } from './staff.mjs';

export const TERMS_PASS_DAYS = 7;

export const termsPassRoutes = {
  'terms/pass': async (c, b) => {
    const kind = b.as === 'staff' ? 'staff' : 'family';
    if (kind === 'staff') await requireStaff(c, b); else await requireFamily(c, b);
    const pass = newToken('tp');
    await c.db.prepare('delete from termsPasses where expiresAt < ?').bind(iso(c.now)).run();
    await c.db.prepare('insert into termsPasses (hash, kind, expiresAt) values (?, ?, ?)').bind(sha256Hex(pass), kind, iso(c.now + TERMS_PASS_DAYS * 86400e3)).run();
    return { pass, maxAge: TERMS_PASS_DAYS * 86400 };
  },
  'site/terms/check': async (c, b) => {
    const pass = String(b.pass || '');
    if (!/^tp\.[\w-]{20,100}$/.test(pass)) return { valid: false };
    return { valid: !!(await c.db.prepare('select 1 from termsPasses where hash = ? and expiresAt >= ?').bind(sha256Hex(pass), iso(c.now)).first()) };
  },
};
