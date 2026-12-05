-- ホームページの計測（cf/v2/site-stats.mjs）。日ごと・種類ごと・来た元ごとの回数だけ。
-- だれが見たかは残さない（Cookie・IP・端末の印を持たない）。足すだけの表。
create table if not exists siteCounts (
  day text not null,   -- 日本時間の日付 YYYY-MM-DD
  kind text not null,  -- view（開いた）｜line（公式 LINE のボタン）｜map（Google マップのボタン）
  src text not null,   -- search｜sns｜direct｜other（開いたときの来た元。ボタンは開いたときの値を引き継ぐ）
  n integer not null default 0,
  primary key (day, kind, src)
);
