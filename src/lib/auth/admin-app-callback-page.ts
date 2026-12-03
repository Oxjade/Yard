import { ADMIN_APP_CALLBACK_PATH, ADMIN_APP_RESULTS, adminAppResultMessage } from "./admin-app"

/**
 * The HTML of https://<site>/app/admin/complete as a browser sees it (src/app/app/admin/complete).
 * Pure (`tsx --test` checks it in admin-app.test.ts), and a constant: it never contains anything from
 * the request, so the code in the query can't be echoed into the page, its scripts or any framework
 * payload. The inline script reads only `result` (a known value, else nothing), shows that refusal's
 * words, and replaces the address with the bare path (history.replaceState), so the code doesn't stay
 * in the address bar, the history or a copied link.
 */
const RESULT_WORDS = Object.fromEntries(ADMIN_APP_RESULTS.map((r) => [r, adminAppResultMessage[r]]))

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

export const ADMIN_APP_CALLBACK_HEADING = "Open this on the phone where the Yard app is installed."

export const ADMIN_APP_CALLBACK_SCRIPT = `(function(){try{var w=${JSON.stringify(RESULT_WORDS).replace(/</g, "\\u003c")};var r=new URLSearchParams(location.search).get("result");if(location.search||location.hash)history.replaceState(null,"",${JSON.stringify(ADMIN_APP_CALLBACK_PATH)});if(r&&Object.prototype.hasOwnProperty.call(w,r)){var p=document.getElementById("why");p.textContent=w[r];p.hidden=false}}catch(e){}})()`

export function adminAppCallbackHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="dark light">
<title>Open Yard Admin on your phone — Yard</title>
<style>
:root{--bg:#080808;--card:#121212;--line:rgba(255,255,255,.1);--ink:#f6f5f1;--ink2:rgba(246,245,241,.66)}
@media (prefers-color-scheme:light){:root{--bg:#f6f5f1;--card:#fff;--line:rgba(8,8,8,.1);--ink:#080808;--ink2:rgba(8,8,8,.62)}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{min-height:100dvh;display:grid;place-items:center;padding:40px 16px}
.wrap{width:100%;max-width:420px;display:grid;gap:24px;text-align:center}
.brand{font-size:20px;font-weight:600;letter-spacing:-.01em;margin:0}
section{border:1px solid var(--line);background:var(--card);border-radius:12px;padding:20px;display:grid;gap:12px}
h1{font-size:17px;font-weight:600;margin:0}p{margin:0;font-size:14px;color:var(--ink2)}
</style>
</head>
<body>
<main id="main">
<div class="wrap">
<p class="brand">Yard Admin</p>
<section aria-labelledby="t">
<h1 id="t">${esc(ADMIN_APP_CALLBACK_HEADING)}</h1>
<p>This link signs the Yard app in to Admin and only works inside the app. Start again from Yard Admin in the app on your phone.</p>
<p id="why" role="status" hidden></p>
</section>
</div>
</main>
<script>${ADMIN_APP_CALLBACK_SCRIPT}</script>
</body>
</html>
`
}
