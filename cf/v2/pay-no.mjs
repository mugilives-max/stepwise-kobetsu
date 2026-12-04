// 振込番号（migrations-v2/0053_pay_no.sql）。2026-12-04 本人「振込名義の頭に識別のための番号とかを入力してもらうといいかもしれない。フォレスタの振込では名義の頭に数字を入力するように案内されている」→「12月分から作る」。
// 家族ごとに 4 桁（1001 から順）。12 月分以降の請求を確定するときに決め、請求書・授業料のお知らせ・保護者ページに「振込名義の頭に番号を」と載せる。
// 通帳の入金の突き合わせは、振込名の頭の番号で家族を決める（cf/v2/bank-credits.mjs。番号の無い振込は名字で）。
export const PAYNO_FROM = '2026-12';
export const PAYNO_START = 1001;

export async function ensurePayNo(db, familyId) {
  const f = await db.prepare('select payNo from families where id = ?').bind(familyId).first();
  if (!f) return '';
  if (f.payNo) return f.payNo;
  for (let i = 0; i < 5; i++) { // 同時に確定したときに同じ番号にならないように（一意の索引で弾かれたら次の番号）
    const max = Number((await db.prepare("select max(cast(payNo as integer)) n from families where payNo <> ''").first()).n || 0);
    const no = String(Math.max(max + 1, PAYNO_START));
    try { await db.prepare("update families set payNo = ? where id = ? and payNo = ''").bind(no, familyId).run(); } catch { continue; }
    const now = await db.prepare('select payNo from families where id = ?').bind(familyId).first();
    if (now && now.payNo) return now.payNo;
  }
  return '';
}

// 例の名義（保護者のふりがなをカタカナで。無ければ例は出さない）
const kata = s => String(s || '').normalize('NFKC').replace(/[ぁ-ゖ]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60)).replace(/[\s　]+/g, ' ').trim();
export const payNoExample = family => kata(family && family.guardianKana);
export const payNoLine = (no, example) => no ? `振込名義の頭に「${no}」を付けてください${example ? `（例：${no} ${example}）` : ''}。` : '';
