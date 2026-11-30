-- 事務作業の依頼（代表から事務員へ。docs/CLERK.md 5 章、cf/v2/clerk.mjs）。2026-11-30 本人「aiにやってほしい内容を基本的に入れていきたいね。その器が欲しい」
-- 「大事なのは、事務員（つまり単なる定期実行）が起動して何に取り組むべきかしっかりと把握できるということ」。事務員は起きたら list_clerk_notes の work を上から進める。
-- 代表が入れた時点で承認済みの仕事。ただし事務員の権限は「基本 NG で、限定した範囲から少しずつ広げる」（同じ日の本人）。
-- action: 決まった形の仕事（JSON）。今は {"type":"confirmInvoice","familyId","month","total"} だけ（請求の確定。金額がずれていたら事務員は確定せず戻す）。文だけの依頼は空
-- status: open（事務員の番）/ done（済み）/ returned（事務員にできず代表に戻した。result に理由）/ withdrawn（代表が取り下げた）
CREATE TABLE clerkWork (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  dueDate TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'returned', 'withdrawn')),
  result TEXT NOT NULL DEFAULT '',
  createdBy TEXT NOT NULL DEFAULT '',
  createdAt TEXT NOT NULL,
  closedAt TEXT NOT NULL DEFAULT '',
  closedBy TEXT NOT NULL DEFAULT '',
  updatedAt TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX clerkWork_status ON clerkWork(status, createdAt);
