// A small application with known defects. BreakMyApp must find every one of them.
// Defects:
//   1. /docs is linked from every page but returns 404
//   2. /old-dashboard redirects to itself forever
//   3. /crash throws on the server and returns 500
//   4. POST /api/signup returns 500 when the password contains an apostrophe
//   5. POST /api/signup accepts an invalid email address
//   6. /dashboard "Archived" filter throws a TypeError on an empty list
//   7. /reports loads data from GET /api/reports, which returns 500, and the page does not handle it
//   8. /pricing has horizontal overflow on mobile
//   9. the mobile menu button never opens the navigation
//  10. /pricing primary call to action is covered by a banner on mobile
//  11. / has an image without alt text and a button without an accessible name (accessibility)
//  12. every page loads /vendor/flags.js, which returns 500 (one finding, listed once with its occurrences)
//  13. every page calls a Segment settings endpoint proxied under /seg/cdn/, which returns 500 (third party, low)
// Not a defect: / sets "visited" in local storage, and /notice greets only a visitor who has it, for the reproduction tests.
//  14. /late throws an exception 800 ms after the page has settled (not linked; the reproduction tests use it)
//  15. the "See plans" link on / opens /settings?tab=billing instead of /pricing (a wrong link; the AI tests use it)
//  16. / has a "Search" button that only phones show, and tapping it throws a TypeError (the mobile pass must tap it)
//  17. /settings answers "Saved." and keeps nothing: the old name and timezone are back after a reload
//  18. /inscription (French) refuses an email address with an apostrophe as "Adresse courriel invalide."
//  19. /adhesion (French) refuses an email address with an apostrophe, and answers that and a taken
//      name alike, with "Inscription impossible." POST /__fix/adhesion fixes it in place, so a
//      replay after the fix meets the names the run registered, as verify does on a fixed app.
//      18 and 19 are not linked, so the other tests' crawls never reach them; the signup tests start there.
//  20. /pricing loads its prices from the application's API on another origin (PORT + 1000), whose GET /prices answers 500
//  21. /pricing asks a status service on another origin (PORT + 2000) that is not running: the connection is refused
//  22. /pricing pings the API with a no-cors fetch, GET /ping, which answers 500: a no-cors request is never blocked
//  23. /pricing throws its own Error that names Access-Control-Allow-Origin: an application's error, not the browser's CORS report
//  24. /dead-modal opens a full-viewport modal whose only button is disabled (unlinked; the mobile tests start there)
// Not reported, in any engine: /pricing's credentialed GET /badge answers 500 with Access-Control-Allow-Origin: *,
// which the browser keeps from the page. Chromium shows no status for it, so no engine counts it.
// FIXED=1 serves the same application with every defect fixed, for the fix and verify tests.
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4310);
// The application's API, on another origin, as a Vite or React front end calls api.example.com.
const apiPort = port + 1000;
const api = `http://127.0.0.1:${apiPort}`;
// Nothing listens here.
const statusService = `http://127.0.0.1:${port + 2000}`;
const fixed = process.env.FIXED === "1";
const attr = (value) => String(value).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
// The settings the application shows. Only the fixed build keeps what the form sends (defect 17).
const settings = { display: "Ada", tz: "UTC" };
const zones = () => ["UTC", "Europe/Berlin"].map((zone) => `<option value="${zone}"${zone === settings.tz ? " selected" : ""}>${zone}</option>`).join("");

const layout = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Acme Tasks</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;color:#222}header{display:flex;gap:16px;align-items:center;padding:12px 20px;border-bottom:1px solid #ddd}
header a{color:#2563eb;text-decoration:none}main{padding:20px;max-width:900px}label{display:block;margin:10px 0 4px}input,select{padding:6px 8px;font:inherit}
button{padding:8px 14px;font:inherit;cursor:pointer}.error{color:#b91c1c}#menu-btn{display:none}
#search-btn{display:none}
@media (max-width:600px){#menu-btn,#search-btn{display:inline-block}nav.links{display:none}nav.links.open{display:flex;flex-direction:column}}
.wide{width:1600px;height:60px;background:linear-gradient(90deg,#dbeafe,#93c5fd)}
.banner{position:fixed;bottom:0;left:0;right:0;background:#111;color:#fff;padding:18px;text-align:center}
@media (max-width:600px){.banner{top:40%;padding:40px 18px}.plans{height:30vh}}
${fixed ? ".wide{width:auto}.banner{position:static}" : ""}
</style></head><body>
<header><strong>Acme Tasks</strong><button id="menu-btn" type="button">Menu</button>
<nav class="links" id="nav"><a href="/">Home</a> <a href="/signup">Sign up</a> <a href="/login">Log in</a> <a href="/dashboard">Dashboard</a> <a href="/reports">Reports</a> <a href="/pricing">Pricing</a> <a href="/settings">Settings</a> <a href="/docs">Docs</a> <a href="/old-dashboard">Classic dashboard</a> <a href="/crash">Status</a></nav></header>
<main>${body}</main>
<script>document.getElementById('menu-btn').addEventListener('click',function(){document.getElementById('nav').classList.toggle('${fixed ? "open" : "opened"}');});</script>
<script src="/vendor/flags.js"></script>
<script>fetch('/seg/cdn/v1/projects/abc123def456/settings').catch(function () {});</script>
</body></html>`;

// A page without the shared layout, its script, or its failing vendor requests.
const bare = (lang, title, body) => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><main>${body}</main></body></html>`;
// The addresses /inscription has registered.
const registered = new Set();
// The names and addresses /adhesion has registered, and whether its apostrophe bug is fixed.
const adhesion = { names: new Set(), emails: new Set(), fixed };

const pages = {
  "/": () =>
    layout(
      "Home",
      `<script>localStorage.setItem("visited", "1");</script><h1>Acme Tasks</h1><p>Track work with your team.</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" width="120" height="60"><p><a href="/signup">Create an account</a> or <a href="/login">log in</a>. <a href="${fixed ? "/pricing" : "/settings?tab=billing"}">See plans</a></p><button type="button" id="help"><span aria-hidden="true">?</span></button>
<button type="button" id="search-btn">Search</button>
<script>document.getElementById('search-btn').addEventListener('click',function(){document.getElementById('search-input')${fixed ? "?." : "."}focus();});</script>
<div hidden id="hidden-menu"><a href="/pricing?ref=hidden-menu">Plans (hidden menu)</a></div>
<iframe title="notice" srcdoc="&lt;p&gt;This widget is for testing purposes only.&lt;/p&gt;" style="width:300px;height:40px;border:0"></iframe>`,
    ),
  "/signup": () =>
    layout(
      "Sign up",
      `<h1>Create your account</h1>
<form id="signup" method="post" action="/api/signup">
<label for="name">Name</label><input id="name" name="name" type="text" required>
<label for="email">Email</label><input id="email" name="email" type="text" required>
<label for="password">Password</label><input id="password" name="password" type="password" required>
<button type="submit">Sign up</button>
</form>
<p id="signup-result"></p>
<script>
document.getElementById('signup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const response = await fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(form)) });
  const result = document.getElementById('signup-result');
  if (response.ok) { result.textContent = 'Welcome! Check your email.'; } else { result.textContent = 'Something went wrong.'; result.className = 'error'; }
});
</script>`,
    ),
  "/login": () =>
    layout(
      "Log in",
      `<h1>Log in</h1>
<form id="login" method="post" action="/api/login">
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="password">Password</label><input id="password" name="password" type="password" required>
<button type="submit">Log in</button>
</form>
<p id="login-result"></p>
<script>
document.getElementById('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const response = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(form)) });
  document.getElementById('login-result').textContent = response.ok ? 'Logged in.' : 'Invalid credentials.';
});
</script>`,
    ),
  "/dashboard": () =>
    layout(
      "Dashboard",
      `<h1>Dashboard</h1>
<p><label for="filter">Show</label><select id="filter"><option value="active">Active</option><option value="archived">Archived</option></select></p>
<button type="button" id="refresh">Refresh</button>
<table id="projects"><thead><tr><th>Project</th><th>Tasks</th></tr></thead><tbody></tbody></table>
<script>
const data = { active: [{ name: 'Website', tasks: [1, 2, 3] }, { name: 'Mobile app', tasks: [4] }]${fixed ? ", archived: []" : ""} };
function render(kind) {
  const rows = data[kind];
  const body = document.querySelector('#projects tbody');
  body.innerHTML = '';
  if (rows.length === 0) { body.innerHTML = '<tr><td colspan="2">Nothing here</td></tr>'; return; }
  for (const row of rows) body.innerHTML += '<tr><td>' + row.name + '</td><td>' + row.tasks.length + '</td></tr>';
}
document.getElementById('filter').addEventListener('change', (event) => render(event.target.value));
document.getElementById('refresh').addEventListener('click', () => render(document.getElementById('filter').value));
render('active');
</script>`,
    ),
  // A signup form in French, without the layout: the check on it must not depend on English wording.
  "/adhesion": () =>
    bare(
      "fr",
      "Adhésion",
      `<h1>Adhérer</h1>
<form id="adhesion" method="post" action="/api/adhesion">
<label for="adh-nom">Nom</label><input id="adh-nom" name="name" type="text" required>
<label for="adh-courriel">Courriel</label><input id="adh-courriel" name="email" type="email" required>
<label for="adh-mdp">Mot de passe</label><input id="adh-mdp" name="password" type="password" required>
<button type="submit">Adhérer</button>
</form>
<p id="adhesion-error" role="alert"></p><p id="adhesion-done"></p>
<script>
document.getElementById('adhesion').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = document.getElementById('adhesion-error');
  error.textContent = '';
  const response = await fetch('/api/adhesion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
  if (response.ok) { document.getElementById('adhesion-done').textContent = 'Bienvenue !'; return; }
  error.textContent = 'Inscription impossible.';
});
</script>`,
    ),
  "/inscription": () =>
    bare(
      "fr",
      "Inscription",
      `<h1>Créer un compte</h1>
<form id="inscription" method="post" action="/api/inscription" novalidate>
<label for="nom">Nom</label><input id="nom" name="name" type="text" required>
<label for="courriel">Courriel</label><input id="courriel" name="email" type="text" required>
<label for="mdp">Mot de passe</label><input id="mdp" name="password" type="password" required>
<button type="submit">S'inscrire</button>
</form>
<p id="inscription-error" role="alert"></p><p id="inscription-done"></p>
<script>
document.getElementById('inscription').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = document.getElementById('inscription-error');
  const data = Object.fromEntries(new FormData(event.target));
  if (!${fixed ? String.raw`/^[^\s@]+@[^\s@]+\.[^\s@]+$/` : String.raw`/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/`}.test(data.email)) { error.textContent = 'Adresse courriel invalide.'; return; }
  error.textContent = '';
  const response = await fetch('/api/inscription', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  if (response.ok) { document.getElementById('inscription-done').textContent = 'Bienvenue !'; return; }
  const body = await response.json().catch(() => ({}));
  error.textContent = (response.status < 500 && body.error) || 'Une erreur est survenue.';
});
</script>`,
    ),
  // No layout: the shared vendor script fails with a 500, and an exception beside one failed request is folded into it.
  "/late": () => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Late</title></head><body><h1>Late</h1>${fixed ? "" : `<script>setTimeout(() => { throw new Error("Late boom"); }, 800);</script>`}</body></html>`,
  // Defect 24: a full-viewport modal whose only button is disabled traps the page until FIXED=1 enables it.
  "/dead-modal": () =>
    bare(
      "en",
      "Dead modal",
      `<style>body{margin:0;font-family:system-ui,sans-serif}.backdrop{position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:rgba(0,0,0,.45)}.card{background:#fff;color:#111;padding:24px;max-width:300px}</style>
<h1>Settings</h1>
<p><button id="bg-save" type="button">Save changes</button></p>
<div id="dead-backdrop" class="backdrop" role="presentation"><div role="dialog" aria-modal="true" aria-label="Locked step" class="card"><p>Finish setup first.</p><button id="dead-continue" type="button"${fixed ? "" : " disabled"}>Continue</button></div></div>`,
    ),
  "/notice": () =>
    layout("Notice", `<h1>Notice</h1><p id="greeting"></p><script>if (localStorage.getItem("visited")) document.getElementById("greeting").textContent = "Welcome back";</script>`),
  "/reports": () =>
    layout(
      "Reports",
      `<h1>Reports</h1><ul id="reports"><li>Loading…</li></ul>
<script>
fetch('/api/reports').then((response) => response.json()).then((reports) => {
  document.getElementById('reports').innerHTML = reports.map((report) => '<li>' + report.name + '</li>').join('');
});
</script>`,
    ),
  "/pricing": () =>
    layout(
      "Pricing",
      `<h1>Pricing</h1><div class="wide">Compare plans</div><div class="plans"><p>Free for small teams.</p><p>Pro: $9 per user per month.</p><p>Enterprise: contact us.</p></div><p><a href="/signup"><button type="button" id="cta">Start free trial</button></a></p>
<div class="banner" role="dialog" aria-label="Cookie notice">We use cookies. <button type="button">Accept</button></div>
<p id="prices"></p>
<script>
fetch('${api}/prices').then((response) => { if (!response.ok) throw new Error(); return response.json(); })
  .then((prices) => { document.getElementById('prices').textContent = 'Pro is $' + prices.pro + ' today.'; })
  .catch(() => { document.getElementById('prices').textContent = 'Live prices are unavailable.'; });
${fixed ? "" : `fetch('${statusService}/status').catch(() => {});`}
fetch('${api}/ping', { mode: 'no-cors' }).catch(() => {});
fetch('${api}/badge', { credentials: 'include' }).catch(() => {});
${fixed ? "" : `setTimeout(() => { throw new Error("Access-Control-Allow-Origin is not set for the price feed"); }, 0);`}
</script>`,
    ),
  "/settings": () =>
    layout(
      "Settings",
      `<h1>Settings</h1>
<form id="settings" method="post" action="/api/settings">
<label for="display">Display name</label><input id="display" name="display" type="text" value="${attr(settings.display)}">
<label for="tz">Timezone</label><select id="tz" name="tz">${zones()}</select>
<button type="submit">Save</button>
</form>
<p id="settings-result"></p>
<script>
document.getElementById('settings').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/api/settings', { method: 'POST', body: new FormData(event.target) });
  document.getElementById('settings-result').textContent = response.ok ? 'Saved.' : 'Could not save.';
});
</script>`,
    ),
};

function readBody(request) {
  return new Promise((resolve) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => resolve(body));
  });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const send = (status, body, type = "text/html; charset=utf-8") => {
    response.writeHead(status, { "content-type": type });
    response.end(body);
  };

  if (request.method === "GET" && fixed) {
    if (url.pathname === "/old-dashboard") {
      response.writeHead(302, { location: "/dashboard" });
      return response.end();
    }
    if (url.pathname === "/docs") return send(200, layout("Docs", "<h1>Docs</h1><p>How to use Acme Tasks.</p>"));
    if (url.pathname === "/crash") return send(200, layout("Status", "<h1>Status</h1><p>All systems normal.</p>"));
    if (url.pathname === "/api/reports") return send(200, JSON.stringify([]), "application/json");
    if (url.pathname === "/vendor/flags.js") return send(200, "window.flags = {};", "text/javascript");
    if (url.pathname.startsWith("/seg/cdn/")) return send(200, JSON.stringify({}), "application/json");
  }

  if (request.method === "GET") {
    if (url.pathname === "/old-dashboard") {
      response.writeHead(302, { location: "/old-dashboard" });
      return response.end();
    }
    if (url.pathname === "/crash") {
      return send(500, layout("Error", "<h1>Internal Server Error</h1>"));
    }
    if (url.pathname === "/api/reports") {
      return send(500, JSON.stringify({ error: "reports service unavailable" }), "application/json");
    }
    if (url.pathname === "/favicon.ico") {
      return send(204, "");
    }
    if (url.pathname === "/vendor/flags.js" || url.pathname.startsWith("/seg/cdn/")) {
      return send(500, JSON.stringify({ error: "upstream unavailable" }), "application/json");
    }
    const page = pages[url.pathname];
    if (page) return send(200, page());
    return send(404, layout("Not found", "<h1>Page not found</h1>"));
  }

  if (request.method === "POST") {
    const raw = await readBody(request);
    let body = {};
    try {
      body = request.headers["content-type"]?.includes("json") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    } catch {
      body = {};
    }
    if (url.pathname === "/api/signup") {
      if (fixed) {
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(body.email ?? ""))) return send(400, JSON.stringify({ error: "invalid email" }), "application/json");
        return send(201, JSON.stringify({ ok: true, email: body.email }), "application/json");
      }
      if (String(body.password ?? "").includes("'")) {
        return send(500, JSON.stringify({ error: "unterminated string in SQL statement" }), "application/json");
      }
      return send(201, JSON.stringify({ ok: true, email: body.email }), "application/json");
    }
    if (url.pathname === "/__fix/adhesion") {
      adhesion.fixed = true;
      return send(204, "");
    }
    if (url.pathname === "/api/adhesion") {
      const name = String(body.name ?? "").trim();
      const email = String(body.email ?? "").trim().toLowerCase();
      const pattern = adhesion.fixed ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/ : /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
      if (!name || !pattern.test(email) || !body.password) return send(400, JSON.stringify({ error: "invalid" }), "application/json");
      // Names are unique, as addresses are.
      if (adhesion.names.has(name) || adhesion.emails.has(email)) return send(409, JSON.stringify({ error: "taken" }), "application/json");
      adhesion.names.add(name);
      adhesion.emails.add(email);
      return send(201, JSON.stringify({ ok: true }), "application/json");
    }
    if (url.pathname === "/api/inscription") {
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!body.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !body.password) return send(400, JSON.stringify({ error: "Vérifiez le formulaire." }), "application/json");
      if (registered.has(email)) return send(409, JSON.stringify({ error: "Cette adresse est déjà utilisée." }), "application/json");
      registered.add(email);
      return send(201, JSON.stringify({ ok: true }), "application/json");
    }
    if (url.pathname === "/api/login") {
      return send(401, JSON.stringify({ error: "invalid credentials" }), "application/json");
    }
    if (url.pathname === "/api/settings") {
      // The page sends the form as multipart data. Its two fields are short text.
      const part = (name) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(raw)?.[1];
      if (fixed && part("display")) settings.display = part("display");
      if (fixed && ["UTC", "Europe/Berlin"].includes(part("tz"))) settings.tz = part("tz");
      return send(200, JSON.stringify({ ok: true }), "application/json");
    }
    return send(404, JSON.stringify({ error: "not found" }), "application/json");
  }

  send(405, "Method not allowed");
});

// The API answers the application's origin with CORS headers, so the page can read its answers (defect 20).
const apiServer = createServer((request, response) => {
  const headers = { "content-type": "application/json", "access-control-allow-origin": `http://127.0.0.1:${port}` };
  if (request.method === "GET" && request.url === "/prices") {
    response.writeHead(fixed ? 200 : 500, headers);
    return response.end(JSON.stringify(fixed ? { pro: 9 } : { error: "pricing database unavailable" }));
  }
  if (request.method === "GET" && request.url === "/ping") {
    response.writeHead(fixed ? 204 : 500);
    return response.end();
  }
  if (request.method === "GET" && request.url === "/badge") {
    response.writeHead(500, { "content-type": "application/json", "access-control-allow-origin": "*" });
    return response.end(JSON.stringify({ error: "badge service unavailable" }));
  }
  response.writeHead(404, headers);
  response.end(JSON.stringify({ error: "not found" }));
});

apiServer.listen(apiPort, "127.0.0.1", () => {
  server.listen(port, "127.0.0.1", () => {
    console.log(`broken fixture listening on http://127.0.0.1:${port}, its API on ${api}`);
  });
});
