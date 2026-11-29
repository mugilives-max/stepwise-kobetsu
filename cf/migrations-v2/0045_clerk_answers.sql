-- 事務員のお願いに、押すだけで答えられる選択肢と、本人の答えを持たせる（docs/CLERK.md 5 章。cf/v2/clerk.mjs）
-- 2026-11-29 本人「web からの入力は極力減らし、web 入力はあくまでも補助的に」。答えは会話の AI が mcp/clerk/notes/answer で書く。管理画面は見るだけ
-- options: [{"label":"確定する","recommended":true}, …]（0 か 2〜4 個）。answer: 本人の言葉（選んだ選択肢と、言ったこと）
ALTER TABLE clerkNotes ADD COLUMN options TEXT NOT NULL DEFAULT '[]';
ALTER TABLE clerkNotes ADD COLUMN answer TEXT NOT NULL DEFAULT '';
ALTER TABLE clerkNotes ADD COLUMN answeredAt TEXT NOT NULL DEFAULT '';
ALTER TABLE clerkNotes ADD COLUMN answeredBy TEXT NOT NULL DEFAULT '';
