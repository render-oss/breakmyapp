// A small application with working routes, forms, and interactions.
// BreakMyApp must report zero confirmed functional findings against it.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4311);
// The application's API, on another origin. /notes reads from it, and embeds a widget it serves.
const apiPort = port + 1000;
const api = `http://127.0.0.1:${apiPort}`;
const attr = (value) => String(value).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
const jsonForScript = (value) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
// The settings the application keeps, so a saved value is there on the next visit.
const settings = { display: "Ada", tz: "UTC" };
// Notes created during the run, removed immediately on "Delete note" without a confirm dialog.
const createdNotes = [];
let nextNoteId = 1;
// The workspace's settings, and the key that signs its links. Saving the settings renews the key, as
// saving a profile renews the session in many applications: the links of a page loaded before are refused.
const workspace = { name: "Lumen", subjects: "Weekly notes", sender: "notes@example.com" };
let linkKey = randomUUID();
const zones = () => ["UTC", "Europe/Berlin"].map((zone) => `<option value="${zone}"${zone === settings.tz ? " selected" : ""}>${zone}</option>`).join("");

/** A page that reads the team with one GraphQL POST, sent with this body, as it loads. */
function teamPage(title, body) {
  return layout(
    title,
    `<h1>${title}</h1><p id="lead-name">Loading…</p><button type="button" id="show-lead">Show the lead</button>
<script>
let team;
fetch('/api/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} })
  .then((response) => response.json())
  .then((answer) => { team = answer.data.team; document.getElementById('lead-name').textContent = 'Ready'; })
  .catch(() => undefined);
document.getElementById('show-lead').addEventListener('click', () => {
  document.getElementById('lead-name').textContent = team.lead.name;
});
</script>`,
  );
}

const layout = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${attr(title)} · Lumen Notes</title>
<style>body{font-family:system-ui,sans-serif;margin:0;color:#222}header{display:flex;gap:16px;padding:12px 20px;border-bottom:1px solid #ddd}header a{color:#2563eb;text-decoration:none}main{padding:20px;max-width:900px}label{display:block;margin:10px 0 4px}input,select,textarea{padding:6px 8px;font:inherit}button{padding:8px 14px;font:inherit;cursor:pointer}
#menu-btn{display:none}aside#drawer{display:none;padding:12px 20px;border-bottom:1px solid #ddd}aside#drawer.open{display:block}aside#drawer a{display:block;padding:6px 0}
.more{max-height:0;overflow:hidden;transition:max-height .2s}.more.open{max-height:200px}
li[data-note-id]{display:flex;align-items:center;gap:12px;margin:8px 0}li[data-note-id] a{display:inline-block;padding:6px 4px;color:#2563eb}
.mobile-bar{display:none}
@media (max-width:600px){#menu-btn{display:inline-block}header nav{display:none}main{padding-bottom:96px}.mobile-bar{display:block;position:fixed;bottom:0;left:0;right:0;height:56px;padding:14px 20px;background:#fff;color:#222;border-top:1px solid #ddd;box-sizing:border-box}}</style></head><body>
<header><strong>Lumen Notes</strong><button id="menu-btn" type="button" aria-expanded="false" aria-controls="drawer">Open menu</button><nav><a href="/">Home</a> <a href="/signup">Sign up</a> <a href="/login">Log in</a> <a href="/notes">Notes</a> <a href="/contact">Contact</a> <a href="/settings">Settings</a> <a href="/about">About</a></nav></header>
<aside id="drawer"><a href="/notes">Notes</a><a href="/contact">Contact</a><a href="/settings">Settings</a></aside>
<main>${body}</main>
<script>document.getElementById('menu-btn').addEventListener('click',function(){var d=document.getElementById('drawer');var open=d.classList.toggle('open');this.setAttribute('aria-expanded',String(open));});</script>
<script src="/seg/cdn/analytics.min.js"></script>
<iframe title="embedded widget" srcdoc="&lt;script&gt;console.error('requestStorageAccess denied in a third-party frame')&lt;/script&gt;" style="width:1px;height:1px;border:0"></iframe>
</body></html>`;

const formScript = (formId, resultId, successText, failText) => `<script>
document.getElementById('${formId}').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const payload = Object.fromEntries(new FormData(form));
  const response = await fetch(form.action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const result = document.getElementById('${resultId}');
  if (response.ok) { result.textContent = '${successText}'; } else { const data = await response.json(); result.textContent = data.error || '${failText}'; }
});
</script>`;

// A page without the shared layout. No page of the layout links to these, so the healthy crawl
// never reaches them; the signup tests start on each signup page.
const bare = (lang, title, body) => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><main>${body}</main></body></html>`;
// The accounts of the signup forms in other languages: address to password.
const accounts = { konto: new Map(), join: new Map() };
// The phone numbers and addresses /api/members has registered.
const members = { phones: new Set(), emails: new Set() };
// The submit handler of a signup or sign-in form in another language: `busy` while the request is in
// flight, the server's own message for a 4xx, and `failed` for anything else.
const localScript = (formId, api, busy, failed, welcome) => `<script>
document.getElementById('${formId}').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = document.getElementById('${formId}-error');
  error.textContent = ${JSON.stringify(busy)};
  const response = await fetch('${api}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
  if (response.ok) { error.textContent = ''; document.getElementById('${formId}-done').textContent = ${JSON.stringify(welcome)}; return; }
  const body = await response.json().catch(() => ({}));
  error.textContent = (response.status >= 400 && response.status < 500 && body.error) || ${JSON.stringify(failed)};
});
</script>`;

const pages = {
  "/": () =>
    layout(
      "Home",
      `<h1>Lumen Notes</h1><p>Simple notes for small teams.</p><p><a href="/signup">Create an account</a></p>
<button type="button" id="more-btn" aria-expanded="false">More options</button>
<div class="more" id="more"><button type="button" id="import">Import notes</button> <a href="/about">Learn more</a></div>
<div class="flex items-center">The collapsed block above keeps its children in layout; this block sits where they would be.</div>
<script>
document.getElementById('more-btn').addEventListener('click', function () { var m = document.getElementById('more'); var open = m.classList.toggle('open'); this.setAttribute('aria-expanded', String(open)); });
console.error("Loading the script 'https://static.ads-twitter.com/uwt.js' violates the following Content Security Policy directive: script-src self. The action has been blocked.");
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js')
    .then(function (reg) { if (reg.waiting) reg.update(); })
    .catch(function (err) { console.error('Error during service worker registration: ' + err); });
}
</script>`,
    ),
  "/signup": () =>
    layout(
      "Sign up",
      `<h1>Create your account</h1><form id="signup" method="post" action="/api/signup">
<label for="name">Name</label><input id="name" name="name" type="text" required>
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="password">Password</label><input id="password" name="password" type="password" required minlength="8">
<button type="submit">Sign up</button></form><p id="signup-result"></p>${formScript("signup", "signup-result", "Welcome!", "Could not sign up.")}`,
    ),
  "/login": () =>
    layout(
      "Log in",
      `<h1>Log in</h1><form id="login" method="post" action="/api/login">
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="password">Password</label><input id="password" name="password" type="password" required>
<button type="submit">Log in</button></form><p id="login-result"></p>${formScript("login", "login-result", "Logged in.", "Invalid credentials.")}`,
    ),
  "/notes": () =>
    layout(
      "Notes",
      `<h1>Notes</h1><p><label for="filter">Show</label><select id="filter"><option value="all">All</option><option value="pinned">Pinned</option><option value="archived">Archived</option></select></p>
<form id="add-note" method="post" action="/api/notes"><label for="note-title">Note title</label><input id="note-title" name="title" type="text" required> <button type="submit">Add note</button></form>
<button type="button" id="refresh">Refresh</button><ul id="list"></ul>
<script>
const staticNotes = { all: ['Roadmap', 'Groceries'], pinned: ['Roadmap'], archived: [] };
let savedNotes = ${jsonForScript(createdNotes)};
function esc(text) { return String(text).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]); }
function render(kind) {
  const list = document.getElementById('list');
  const items = staticNotes[kind] || [];
  const rows = items.map((n) => '<li>' + esc(n) + '</li>');
  if (kind === 'all') {
    for (const note of savedNotes) {
      rows.push('<li data-note-id="' + note.id + '"><a href="/notes/' + note.id + '">' + esc(note.title) + '</a> <button type="button" data-delete-note="' + note.id + '">Delete note</button></li>');
    }
  }
  list.innerHTML = rows.length ? rows.join('') : '<li>No notes</li>';
}
document.getElementById('filter').addEventListener('change', (e) => render(e.target.value));
document.getElementById('refresh').addEventListener('click', () => render(document.getElementById('filter').value));
document.getElementById('add-note').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = document.getElementById('note-title');
  const title = input.value.trim();
  if (!title) return;
  const response = await fetch('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
  if (response.ok) {
    const created = await response.json();
    savedNotes.push(created);
    input.value = '';
    document.getElementById('filter').value = 'all';
    render('all');
  }
});
document.getElementById('list').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-delete-note]');
  if (!button) return;
  const id = Number(button.getAttribute('data-delete-note'));
  const response = await fetch('/api/notes/' + id, { method: 'DELETE' });
  if (response.ok) {
    savedNotes = savedNotes.filter((note) => note.id !== id);
    render(document.getElementById('filter').value);
  }
});
render('all');
</script>
<p id="team"></p><p id="shared"></p><p id="tip"></p>
<iframe title="Release notes widget" src="${api}/widget" style="width:300px;height:40px;border:0"></iframe>
<script>
// The API answers this GET with CORS headers. Its 404 and 429 come without them, as many APIs send
// errors from a layer before the CORS middleware: the page cannot read them and says so.
fetch('${api}/team').then((response) => response.json()).then((team) => { document.getElementById('team').textContent = team.length + ' people on your team'; });
fetch('${api}/shared/latest').then((response) => response.json()).catch(() => null).then((note) => { document.getElementById('shared').textContent = note ? note.title : 'Nothing shared with you yet.'; });
fetch('${api}/tips').then((response) => response.json()).catch(() => null).then((tip) => { document.getElementById('tip').textContent = tip ? tip.text : 'No tip today.'; });
// Calls CORS stops: a JSON POST whose preflight does not allow its content type, a DELETE the
// preflight does not allow, and a GET the API redirects to another origin without CORS headers.
// The page cannot read any of them and goes on; the run lists them as not checked.
fetch('${api}/drafts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
fetch('${api}/drafts/1', { method: 'DELETE' }).catch(() => null);
fetch('${api}/feed').catch(() => null);
</script>`,
    ),
  "/contact": () =>
    layout(
      "Contact",
      `<h1>Contact us</h1><form id="contact" method="post" action="/api/contact">
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="message">Message</label><textarea id="message" name="message" required></textarea>
<button type="submit">Send message</button></form><p id="contact-result"></p>${formScript("contact", "contact-result", "Thanks! We will reply soon.", "Could not send.")}`,
    ),
  "/settings": () =>
    layout(
      "Settings",
      `<h1>Settings</h1><form id="settings" method="post" action="/api/settings">
<label for="display">Display name</label><input id="display" name="display" type="text" value="${attr(settings.display)}" required>
<label for="tz">Timezone</label><select id="tz" name="tz">${zones()}</select>
<button type="submit">Save</button></form><p id="settings-result"></p>
<button type="button" id="copy-link">Copy link</button>
<script>
var dirty = false;
document.getElementById('settings').addEventListener('input', function () { dirty = true; });
window.addEventListener('beforeunload', function (event) { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
document.getElementById('copy-link').addEventListener('click', function () {
  navigator.clipboard.writeText(location.href).catch(function (error) { console.error('Failed to copy link: ' + error); });
});
</script>${formScript("settings", "settings-result", "Saved.", "Could not save.")}`,
    ),
  // Pages that read their data with a GraphQL POST as they load, and whose button needs that answer.
  // /team sends the query's text: it only reads, so a run without --allow-writes lets it through and
  // tests the page. /roster sends a persisted query by its hash alone, whose type can't be known, so
  // the run blocks it and the button then throws: that is the run's doing, and the page's controls
  // must not be tested.
  "/team": () => teamPage("Team", { query: "{ team { lead { name } } }" }),
  "/roster": () => teamPage("Roster", { extensions: { persistedQuery: { version: 1, sha256Hash: "0".repeat(64) } } }),
  // A page that shares one connection across its tabs with a SharedWorker and sends no write. A run
  // without --allow-writes cannot let a SharedWorker start, since its requests skip the block, so the
  // page then throws: that is the run's doing, and its load must not be tested.
  "/chat": () =>
    layout(
      "Chat",
      `<h1>Chat</h1><p id="chat-status">Connecting…</p>
<script>
const worker = new SharedWorker('/chat-worker.js');
worker.port.onmessage = (event) => { document.getElementById('chat-status').textContent = event.data; };
worker.port.start();
</script>`,
    ),
  // A German signup whose user name is letters, digits, and spaces, and a German sign-in that
  // refuses an address it does not know.
  "/konto": () =>
    bare(
      "de",
      "Konto",
      `<h1>Konto erstellen</h1><form id="konto" method="post" action="/api/konto">
<label for="benutzer">Benutzername</label><input id="benutzer" name="username" type="text" required>
<label for="email">E-Mail</label><input id="email" name="email" type="email" required>
<label for="passwort">Passwort</label><input id="passwort" name="password" type="password" required minlength="8">
<button type="submit">Registrieren</button></form><p id="konto-error" role="alert"></p><p id="konto-done"></p><p>Schon ein Konto? <a href="/anmelden">Anmelden</a></p>${localScript("konto", "/api/konto", "", "Etwas ist schiefgelaufen.", "Willkommen!")}`,
    ),
  "/anmelden": () =>
    bare(
      "de",
      "Anmelden",
      `<h1>Anmelden</h1><form id="anmelden" method="post" action="/api/anmelden">
<label for="email">E-Mail</label><input id="email" name="email" type="email" required>
<label for="passwort">Passwort</label><input id="passwort" name="password" type="password" required>
<button type="submit">Anmelden</button></form><p id="anmelden-error" role="alert"></p><p id="anmelden-done"></p>${localScript("anmelden", "/api/anmelden", "", "Etwas ist schiefgelaufen.", "Angemeldet.")}`,
    ),
  // An English signup that answers every failed signup with "already registered": right for a
  // taken address, which is all a second signup can show.
  "/join": () =>
    bare(
      "en",
      "Join",
      `<h1>Join</h1><form id="join" method="post" action="/api/join">
<label for="join-name">Name</label><input id="join-name" name="name" type="text" required>
<label for="join-email">Email</label><input id="join-email" name="email" type="email" required>
<label for="join-password">Password</label><input id="join-password" name="password" type="password" required minlength="8">
<button type="submit">Join</button></form><p id="join-error" role="alert"></p><p id="join-done"></p>
<script>
document.getElementById('join').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
  if (response.ok) { document.getElementById('join-done').textContent = 'Welcome!'; return; }
  document.getElementById('join-error').textContent = 'This email is already registered.';
});
</script>`,
    ),
  // A signup whose phone number must be unique, as the email address must.
  "/members": () =>
    bare(
      "en",
      "Members",
      `<h1>Become a member</h1><form id="members" method="post" action="/api/members">
<label for="members-name">Name</label><input id="members-name" name="name" type="text" required>
<label for="members-email">Email</label><input id="members-email" name="email" type="email" required>
<label for="members-phone">Phone</label><input id="members-phone" name="phone" type="tel" required>
<label for="members-password">Password</label><input id="members-password" name="password" type="password" required minlength="8">
<button type="submit">Become a member</button></form><p id="members-error" role="alert"></p><p id="members-done"></p>${localScript("members", "/api/members", "", "Something went wrong.", "Welcome!")}`,
    ),
  // A pointer-sensor board (like @dnd-kit MouseSensor with a 6 px activation distance) whose columns
  // are pointerWithin droppables. Unlinked from the header so the default crawl stays unchanged.
  "/board": () =>
    bare(
      "en",
      "Board",
      `<h1>Board</h1><p><button type="button" id="list-btn">List view</button></p>
<div id="board" style="display:flex;gap:40px">
<section id="col-todo" style="width:220px;min-height:160px;padding:12px;border:1px solid #ccc"><h2>Todo</h2><div id="draft-card"><button type="button" id="move-draft">Move Draft</button></div></section>
<section id="col-done" style="width:220px;min-height:160px;padding:12px;border:1px solid #ccc"><h2>Done</h2><div><button type="button" id="published-card">Published</button></div></section>
</div>
<p id="list-status" style="display:none"></p>
<script>
let cardStatus = "Todo";
document.getElementById("move-draft").addEventListener("mousedown", (event) => {
  const start = { x: event.clientX, y: event.clientY };
  let activated = false;
  let over = cardStatus;
  const onMove = (moveEvent) => {
    const dx = moveEvent.clientX - start.x;
    const dy = moveEvent.clientY - start.y;
    if (!activated) {
      if (Math.hypot(dx, dy) >= 6) activated = true;
      return;
    }
    for (const [id, status] of [["col-todo", "Todo"], ["col-done", "Done"]]) {
      const rect = document.getElementById(id).getBoundingClientRect();
      if (moveEvent.clientX >= rect.left && moveEvent.clientX <= rect.right && moveEvent.clientY >= rect.top && moveEvent.clientY <= rect.bottom) {
        over = status;
      }
    }
  };
  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    if (!activated) return;
    cardStatus = over;
    const targetCol = document.getElementById(over === "Done" ? "col-done" : "col-todo");
    targetCol.appendChild(document.getElementById("draft-card"));
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
});
document.getElementById("list-btn").addEventListener("click", () => {
  const el = document.getElementById("list-status");
  el.textContent = "Draft: " + cardStatus;
  el.style.display = "block";
});
</script>`,
    ),
  // A page that opens with a dismissible onboarding modal over its header and primary CTA.
  // Unlinked from the header so the default crawl stays unchanged; the mobile tests start here.
  "/welcome": () =>
    bare(
      "en",
      "Welcome · Lumen Notes",
      `<style>body{margin:0;font-family:system-ui,sans-serif;color:#111;background:#fff}header{padding:12px 16px;border-bottom:1px solid #ddd}button{padding:8px 14px;font:inherit;color:#111;background:#f3f4f6;border:1px solid #9ca3af;cursor:pointer}.modal-backdrop{position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:rgba(0,0,0,.45)}.modal-card{background:#fff;color:#111;padding:24px;max-width:300px;border-radius:8px}</style>
<header><button type="button" id="welcome-menu">Menu</button></header>
<h1>Welcome</h1>
<p><button type="button" id="welcome-cta">Create note</button></p>
<div id="welcome-backdrop" class="modal-backdrop" role="presentation">
  <div id="welcome-modal" class="modal-card" role="dialog" aria-labelledby="welcome-title">
    <h2 id="welcome-title">Welcome to Lumen Notes</h2>
    <p>Take a quick look around before you start.</p>
    <button type="button" id="welcome-skip">Get started</button>
  </div>
</div>
<script>document.getElementById("welcome-skip").addEventListener("click", function () { document.getElementById("welcome-backdrop").style.display = "none"; });</script>`,
    ),
  // Five things that work and can look broken: a link to a file, which the browser saves rather than
  // shows; a text area whose label names emails but holds no address; a signed link that is good only
  // for the page that shows it; cards whose drag grip covers the link and opens it when tapped; and a
  // form with no script, which answers a refused address with HTTP 200, the same form, and a message.
  "/workspace": (sender = workspace.sender, problem = "") =>
    bare(
      "en",
      "Workspace",
      `<h1>Workspace</h1><p><a href="/workspace/members.csv">Member list</a></p><p><a href="/workspace/activity?key=${linkKey}">Recent activity</a></p>
<form id="workspace" method="post" action="/api/workspace">
<label for="workspace-name">Workspace name</label><input id="workspace-name" name="name" type="text" value="${attr(workspace.name)}" required>
<label for="email-subjects">Email subjects to suggest</label><textarea id="email-subjects" name="email_subjects">${attr(workspace.subjects)}</textarea>
<button type="submit">Save workspace</button></form><p id="workspace-result"></p>${formScript("workspace", "workspace-result", "Saved.", "Could not save.")}
<form id="sender" method="post" action="/workspace"><label for="sender-email">Email sender address</label><input id="sender-email" name="sender" type="text" value="${attr(sender)}">${problem && `<ul class="form-errors"><li>${problem}</li></ul>`}<button type="submit">Save sender</button></form>
<ul style="list-style:none;padding:0"><li class="card" style="position:relative;padding:16px;border:1px solid #ddd"><a href="/workspace/launch">Plan the launch</a><span class="grip" style="position:absolute;inset:0"></span></li><li class="card" style="position:relative;padding:16px;border:1px solid #ddd"><a href="/workspace/launch?card=2">Send the newsletter</a><span class="grip" style="position:absolute;inset:0"></span></li></ul>
<script>document.querySelectorAll('.grip').forEach((grip) => grip.addEventListener('click', function () { location.href = this.closest('.card').querySelector('a').href; }));</script>`,
    ),
  "/workspace/launch": () => bare("en", "Plan the launch", `<h1>Plan the launch</h1><p>Due next week.</p>`),
  // A form with no script: the browser posts it, and the answer to that POST is the page it shows.
  // /subscribe answers only POST, as such a form's address often does.
  "/about": () =>
    layout(
      "About",
      `<h1>About</h1><p>Lumen Notes is a demo application used to test BreakMyApp for false positives.</p><p><a href="/">Back home</a> <a href="/team">Team</a> <a href="/workspace">Workspace</a> <a href="/roster">Roster</a> <a href="/chat">Chat</a></p>
<form method="post" action="/subscribe"><label for="newsletter">Email for the newsletter</label><input id="newsletter" name="email" type="email" required>
<button type="submit">Subscribe</button></form>
<div style="height:470px" aria-hidden="true"></div>
<p><button type="button" id="scroll-cta">Back to top</button></p>
<div style="height:320px" aria-hidden="true"></div>
<div class="mobile-bar">Lumen Notes mobile footer</div>
<script>document.getElementById('scroll-cta').addEventListener('click', function () { window.scrollTo(0, 0); });</script>`,
    ),
};

// A well-formed address, with an apostrophe allowed before the @.
const emailAddress = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value ?? ""));
const emailOk = (value) => /^[^\s@']+@[^\s@]+\.[^\s@]+$/.test(String(value ?? ""));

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
  if (request.method === "GET") {
    if (url.pathname === "/favicon.ico") return send(204, "");
    if (url.pathname === "/sw.js") return send(200, "self.addEventListener('install', () => {});", "text/javascript");
    if (url.pathname === "/chat-worker.js") return send(200, "onconnect = (event) => event.ports[0].postMessage('Connected');", "text/javascript");
    if (url.pathname === "/seg/cdn/analytics.min.js") {
      // A vendor script that loads fine but logs an error, like Segment does when its settings request fails.
      return send(200, "console.error('Internal Server Error');", "text/javascript");
    }
    if (url.pathname === "/workspace/members.csv") {
      response.writeHead(200, { "content-type": "text/csv", "content-disposition": "attachment; filename=members.csv" });
      return response.end("name\nAda\n");
    }
    if (url.pathname === "/workspace/activity") {
      return url.searchParams.get("key") === linkKey
        ? send(200, bare("en", "Recent activity", "<h1>Recent activity</h1><p>Ada saved the workspace.</p>"))
        : send(403, bare("en", "Link expired", "<h1>Link expired</h1><p>Open it again from the workspace.</p>"));
    }
    const page = pages[url.pathname];
    if (page) return send(200, page());
    const noteMatch = url.pathname.match(/^\/notes\/(\d+)$/);
    if (noteMatch) {
      const note = createdNotes.find((entry) => entry.id === Number(noteMatch[1]));
      if (note) {
        return send(
          200,
          layout(
            note.title,
            `<h1>${attr(note.title)}</h1><p><a href="/notes">Back to notes</a></p><button type="button" id="delete-this-note">Delete note</button>
<script>document.getElementById('delete-this-note').addEventListener('click', async () => { const res = await fetch('/api/notes/${note.id}', { method: 'DELETE' }); if (res.ok) location.href = '/notes'; });</script>`,
          ),
        );
      }
    }
    return send(404, layout("Not found", "<h1>Page not found</h1><p><a href='/'>Home</a></p>"));
  }
  if (request.method === "POST") {
    const raw = await readBody(request);
    if (url.pathname === "/workspace") {
      const sender = new URLSearchParams(raw).get("sender") ?? "";
      if (!emailAddress(sender)) return send(200, pages["/workspace"](sender, "Email address invalid"));
      workspace.sender = sender;
      response.writeHead(303, { location: "/workspace" });
      return response.end();
    }
    if (url.pathname === "/subscribe") {
      const email = new URLSearchParams(raw).get("email");
      return emailOk(email)
        ? send(200, layout("Subscribed", `<h1>Subscribed</h1><p>The newsletter goes to ${attr(email)}.</p><p><a href="/">Back home</a></p>`))
        : send(400, layout("Subscribe", `<h1>Subscribe</h1><p>Please enter a valid email address.</p><p><a href="/about">Try again</a></p>`));
    }
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    const json = (status, data) => send(status, JSON.stringify(data), "application/json");
    switch (url.pathname) {
      case "/api/signup":
        if (!body.name || !emailOk(body.email) || String(body.password ?? "").length < 8) return json(400, { error: "Please check the form." });
        return json(201, { ok: true });
      case "/api/konto": {
        // A user name is letters, digits, spaces, dots, and hyphens.
        if (!/^[\p{L}\d .-]+$/u.test(String(body.username ?? ""))) return json(400, { error: "Der Benutzername darf nur Buchstaben, Ziffern und Leerzeichen enthalten." });
        if (!emailAddress(body.email) || String(body.password ?? "").length < 8) return json(400, { error: "Bitte prüfe das Formular." });
        if (accounts.konto.has(body.email)) return json(409, { error: "Diese E-Mail-Adresse ist bereits registriert." });
        accounts.konto.set(body.email, body.password);
        return json(201, { ok: true });
      }
      case "/api/anmelden":
        return accounts.konto.get(body.email) === body.password && body.password ? json(200, { ok: true }) : json(401, { error: "E-Mail oder Passwort falsch." });
      case "/api/join":
        if (!body.name || !emailAddress(body.email) || String(body.password ?? "").length < 8) return json(400, { error: "Please check the form." });
        if (accounts.join.has(body.email)) return json(409, { error: "taken" });
        accounts.join.set(body.email, body.password);
        return json(201, { ok: true });
      case "/api/members":
        if (!body.name || !emailAddress(body.email) || !body.phone || String(body.password ?? "").length < 8) return json(400, { error: "Please check the form." });
        if (members.phones.has(body.phone)) return json(409, { error: "Phone number already registered." });
        if (members.emails.has(body.email)) return json(409, { error: "Email already registered." });
        members.phones.add(body.phone);
        members.emails.add(body.email);
        return json(201, { ok: true });
      case "/api/login":
        return emailOk(body.email) && body.password ? json(200, { ok: true }) : json(401, { error: "Invalid credentials." });
      case "/api/contact":
        if (!emailOk(body.email) || !body.message) return json(400, { error: "Email and message are required." });
        return json(200, { ok: true });
      case "/api/graphql":
        return json(200, { data: { team: { lead: { name: "Ada" } } } });
      case "/api/settings":
        if (!body.display) return json(400, { error: "Display name is required." });
        settings.display = String(body.display);
        if (["UTC", "Europe/Berlin"].includes(body.tz)) settings.tz = body.tz;
        return json(200, { ok: true });
      case "/api/workspace":
        if (!body.name) return json(400, { error: "Workspace name is required." });
        Object.assign(workspace, { name: String(body.name), subjects: String(body.email_subjects ?? "") });
        linkKey = randomUUID();
        return json(200, { ok: true });
      case "/api/notes": {
        const title = String(body.title ?? "").trim();
        if (!title) return json(400, { error: "Note title is required." });
        const note = { id: nextNoteId++, title };
        createdNotes.push(note);
        return json(201, note);
      }
      default:
        return json(404, { error: "not found" });
    }
  }
  if (request.method === "DELETE") {
    const match = url.pathname.match(/^\/api\/notes\/(\d+)$/);
    if (match) {
      const id = Number(match[1]);
      const index = createdNotes.findIndex((entry) => entry.id === id);
      if (index === -1) return send(404, JSON.stringify({ error: "not found" }), "application/json");
      createdNotes.splice(index, 1);
      return send(200, JSON.stringify({ ok: true }), "application/json");
    }
    return send(404, JSON.stringify({ error: "not found" }), "application/json");
  }
  send(405, "Method not allowed");
});

const apiServer = createServer((request, response) => {
  const url = new URL(request.url, api);
  const cors = { "access-control-allow-origin": `http://127.0.0.1:${port}` };
  const json = (status, data, headers = {}) => {
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(data));
  };
  if (request.method === "OPTIONS") {
    response.writeHead(204, { ...cors, "access-control-allow-methods": "GET, POST" });
    return response.end();
  }
  if (url.pathname === "/feed") {
    // To a feed on a third origin (PORT + 2000), which sends no CORS headers.
    response.writeHead(302, { ...cors, location: `http://127.0.0.1:${port + 2000}/feed-data` });
    return response.end();
  }
  if (request.method !== "GET") return json(405, { error: "method not allowed" }, cors);
  switch (url.pathname) {
    case "/team":
      return json(200, [{ name: "Ada" }, { name: "Grace" }], cors);
    // Nothing is shared yet, and tips are rate limited: the service's own answers, without CORS headers.
    case "/shared/latest":
      return json(404, { error: "no shared notes" });
    case "/tips":
      return json(429, { error: "too many requests" }, { "retry-after": "60" });
    // A widget the API serves in a frame of its own origin. Its feed fails: that is the widget's
    // trouble, not the application's.
    case "/widget":
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return response.end(`<!doctype html><html lang="en"><title>Release notes</title><p id="feed">Release notes</p><script>fetch('/widget/feed').then((r) => r.json()).catch(() => {});</script></html>`);
    case "/widget/feed":
      return json(500, { error: "feed unavailable" });
    default:
      return json(404, { error: "not found" }, cors);
  }
});

const feedServer = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end("[]");
});

feedServer.listen(port + 2000, "127.0.0.1");
apiServer.listen(apiPort, "127.0.0.1", () => {
  server.listen(port, "127.0.0.1", () => {
    console.log(`healthy fixture listening on http://127.0.0.1:${port}, its API on ${api}`);
  });
});
