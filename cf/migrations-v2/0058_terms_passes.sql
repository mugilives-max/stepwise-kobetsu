-- 規約のページ（サイトの /terms/）を開くための通行証（cf/v2/terms-pass.mjs、cf/site/terms-gate.mjs）。
-- 保護者ページかスタッフの画面にログインしている人にだけ出す。持つのは通行証の要約（ハッシュ）と期限だけ。足すだけの表。
create table if not exists termsPasses (
  hash text primary key,     -- 通行証の SHA-256（通行証そのものは持たない）
  kind text not null,        -- family｜staff（だれのログインで出したか。人の id は持たない）
  expiresAt text not null    -- 期限（ISO）
);
