// 規約のページ（/terms/…）の関門。Cloudflare Pages の _worker.js として動く（scripts/build-site.mjs が public/_worker.js に写す。
// 通るのは _routes.json の /terms/* だけ）。手元のプレビュー（scripts/dev-v2-preview.mjs）も同じ関数を使う。
// - 通行証（Cookie の sw_terms。cf/v2/terms-pass.mjs が出す）が生きていれば、規約のファイルをそのまま返す
// - 無ければ「保護者ページからお読みいただけます」の画面を返す。その画面は、この端末が保護者ページかスタッフの画面に
//   ログイン済みなら通行証を受け取って開き直す（ログイン済みの人は何も押さずに読める）
// 2026-12-05 本人「規約のページも保護者ページからだけ開けるようにして」
const API = 'https://stepwise-api.stepwise-edu.workers.dev/v2/';
const HEAD = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' };

const passOf = request => { const m = /(?:^|;\s*)sw_terms=([\w.-]{1,120})/.exec(request.headers.get('cookie') || ''); return m ? m[1] : ''; };

// check(pass) → 通行証が生きているか、assets(request) → 規約のファイルの応答
export async function termsGate(request, { check, assets }) {
  const pass = passOf(request);
  if (pass && await check(pass)) {
    const res = await assets(request), headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(HEAD)) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  }
  return new Response(GATE_HTML, { status: 401, headers: { 'content-type': 'text/html; charset=utf-8', ...HEAD } });
}

export default {
  async fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith('/terms')) return env.ASSETS.fetch(request);
    return termsGate(request, {
      check: async pass => {
        try {
          const r = await fetch(API + 'site/terms/check', { method: 'POST', body: JSON.stringify({ pass }) });
          const d = await r.json(); return !!(d && d.ok && d.valid);
        } catch { return false; }
      },
      assets: req => env.ASSETS.fetch(req),
    });
  },
};

export const GATE_HTML = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>共通規約｜ステップワイズ個別指導</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
html{font-family:"Hiragino Sans","Noto Sans JP","Yu Gothic",Meiryo,sans-serif;color:#17223f;background:#f6f7fa;line-height:1.8}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box}
main{max-width:26em;background:#fff;border-radius:14px;padding:32px 28px;box-shadow:0 1px 0 #dfe3ec}
h1{font-size:1.25rem;line-height:1.5;margin:0 0 12px}
p{margin:0 0 20px;color:#4d5873}
a.btn{display:block;text-align:center;background:#17223f;color:#fff;font-weight:700;text-decoration:none;border-radius:10px;padding:14px 16px}
a.btn:focus-visible{outline:3px solid #edc43f;outline-offset:3px}
[hidden]{display:none}
</style>
</head>
<body>
<main>
  <p id="wait" role="status">開いています…</p>
  <div id="ask" hidden>
    <h1>共通規約は、保護者ページからお読みいただけます</h1>
    <p>保護者ページにログインすると、このページが開きます。</p>
    <a class="btn" id="go" href="/family/">保護者ページにログインする</a>
  </div>
</main>
<script>
(function () {
  var API = location.hostname === 'www.stepwise-education.jp' || location.hostname === 'stepwise-education.jp' ? '${API}' : '/v2/';
  function get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function ask() {
    document.getElementById('wait').hidden = true; document.getElementById('ask').hidden = false;
    document.getElementById('go').addEventListener('click', function () { try { sessionStorage.setItem('sw_terms_next', location.pathname); } catch (e) {} });
  }
  var tries = [['staff', get('sw2_staff')], ['family', get('sw2_family')]].filter(function (t) { return t[1]; });
  var last = 0; try { last = Number(sessionStorage.getItem('sw_terms_try')) || 0; } catch (e) {}
  if (!tries.length || Date.now() - last < 15000) return ask(); // 開き直しは続けて繰り返さない
  (function next(i) {
    if (i >= tries.length) return ask();
    fetch(API + 'terms/pass', { method: 'POST', body: JSON.stringify({ as: tries[i][0], auth: tries[i][1] }) })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok || !d.pass) return next(i + 1);
        document.cookie = 'sw_terms=' + d.pass + '; path=/terms; max-age=' + d.maxAge + '; samesite=lax' + (location.protocol === 'https:' ? '; secure' : '');
        try { sessionStorage.setItem('sw_terms_try', String(Date.now())); } catch (e) {}
        location.reload();
      })
      .catch(function () { next(i + 1); });
  })(0);
})();
</script>
</body>
</html>
`;
