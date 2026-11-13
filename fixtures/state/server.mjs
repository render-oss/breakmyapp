// What an application keeps, and what it does with one Enter or one drag. Each case has a broken
// page and a correct twin, so the checks are tested for what they find and for what they leave alone.
//
// Broken, under /broken:
//   settings   the Timezone of a saved form is not kept (a form the server renders)
//   board      Rename shows "Saved." and keeps nothing; Enter in Card title adds the card twice;
//              a drag to reorder answers 500; the "Compact" view kept in local storage crashes the next visit;
//              "Archive board" asks first and archives whatever the answer is
// Correct, under /good: the same pages without the bugs, and two forms that only look like lost saves:
//   shop       "Add to cart" shows its default size and quantity again after every order
//   notes      "Save note" adds a note and shows its default title again
// GET /__log returns every request the server got.
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4313);

const log = [];
const TIMEZONES = ["UTC", "Europe/Berlin", "Asia/Tokyo"];
const makeState = () => ({ name: "Sam", timezone: "UTC", board: "Roadmap", archived: false, cards: [{ id: 1, title: "Plan the launch" }, { id: 2, title: "Write the docs" }, { id: 3, title: "Ship it" }], cart: [], notes: [] });
const state = { broken: makeState(), good: makeState() };

const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

const layout = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · State</title>
<style>body{font-family:system-ui,sans-serif;margin:0;color:#222}header{display:flex;gap:16px;padding:12px 20px;border-bottom:1px solid #ddd}main{padding:20px;max-width:640px}form{margin:12px 0}label{display:block;margin:6px 0}li{padding:4px 0}</style></head><body>
<header><strong>State</strong><nav><a href="/">Home</a></nav></header>
<main>${body}</main></body></html>`;

const home = () =>
  layout(
    "Home",
    `<h1>State</h1>
<ul><li><a href="/broken/settings">Settings (broken)</a></li><li><a href="/broken/board">Board (broken)</a></li>
<li><a href="/good/settings">Settings</a></li><li><a href="/good/board">Board</a></li><li><a href="/good/shop">Shop</a></li><li><a href="/good/notes">Notes</a></li></ul>`,
  );

const settings = (kind) => {
  const data = state[kind];
  return layout(
    "Settings",
    `<h1>Settings</h1><p>Signed in as ${esc(data.name)}.</p>
<form method="post" action="/${kind}/settings">
<label for="name">Display name</label><input id="name" name="name" value="${esc(data.name)}" required>
<label for="tz">Timezone</label><select id="tz" name="timezone">${TIMEZONES.map((tz) => `<option${tz === data.timezone ? " selected" : ""}>${tz}</option>`).join("")}</select>
<p><button>Save settings</button></p>
</form>`,
  );
};

const board = (kind) => {
  const data = state[kind];
  const broken = kind === "broken";
  return layout(
    "Board",
    `<h1 id="board-name">${esc(data.board)}</h1>
<p id="status">${data.archived ? "Archived" : "Active"}</p>
${data.archived ? "" : '<button type="button" id="archive">Archive board</button>'}
<label for="view">View</label> <select id="view"><option value="list">List</option><option value="compact">Compact</option></select>
<form id="rename"><label for="board-input">Board name</label><input id="board-input" name="name" value="${esc(data.board)}" required>
<button>Rename</button> <span id="rename-result" role="status"></span></form>
<ul id="cards"></ul>
<form id="add"><label for="card-title">Card title</label><input id="card-title" name="title" required><button>Add card</button></form>
<script>
const base = '/${kind}';
let cards = ${json(data.cards)};
const VIEWS = ${broken ? "{ list: { gap: 8 } }" : "{ list: { gap: 8 }, compact: { gap: 2 } }"};
const view = document.getElementById('view');
const list = document.getElementById('cards');
let gap = 8;
function render() {
  list.style.lineHeight = String(1 + gap / 10);
  list.innerHTML = cards.map((card) => '<li draggable="true" data-id="' + card.id + '">' + card.title.replace(/[&<]/g, '') + '</li>').join('');
}
const kept = localStorage.getItem('state.view.${kind}');
if (kept) {
  // Show the view chosen on the last visit. The planted bug: only one of the two is known here.
  view.value = kept;
  gap = VIEWS[kept].gap;
}
render();
view.addEventListener('change', () => { localStorage.setItem('state.view.${kind}', view.value); gap = view.value === 'compact' ? 2 : 8; render(); });
document.getElementById('rename').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.getElementById('board-input').value;
  const response = await fetch(base + '/board/rename', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  if (!response.ok) return;
  document.getElementById('board-name').textContent = name;
  document.getElementById('rename-result').textContent = 'Saved.';
});
async function addCard() {
  const title = document.getElementById('card-title').value;
  const response = await fetch(base + '/board/cards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
  if (!response.ok) return;
  cards.push(await response.json());
  render();
}
document.getElementById('add').addEventListener('submit', (event) => { event.preventDefault(); addCard(); });
${broken ? "document.getElementById('card-title').addEventListener('keydown', (event) => { if (event.key === 'Enter') addCard(); });" : ""}
const archive = document.getElementById('archive');
if (archive) archive.addEventListener('click', async () => {
  const confirmed = confirm('Archive this board?');
  ${broken ? "" : "if (!confirmed) return;"}
  const response = await fetch(base + '/board/archive', { method: 'POST' });
  if (response.ok) location.reload();
});
let dragged;
list.addEventListener('dragstart', (event) => { dragged = Number(event.target.closest('li').dataset.id); });
list.addEventListener('dragover', (event) => event.preventDefault());
list.addEventListener('drop', async (event) => {
  event.preventDefault();
  const over = event.target.closest('li');
  if (!over || dragged === undefined) return;
  const before = cards.slice();
  const moving = cards.find((card) => card.id === dragged);
  cards = cards.filter((card) => card.id !== dragged);
  cards.splice(cards.findIndex((card) => card.id === Number(over.dataset.id)) + 1, 0, moving);
  render();
  const response = await fetch(base + '/board/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: cards.map((card) => card.id) }) });
  if (!response.ok) { cards = before; render(); }
});
</script>`,
  );
};

// A form that adds: its size and quantity are the defaults again after every order.
const shop = () =>
  layout(
    "Shop",
    `<h1>T-shirt</h1><p>${state.good.cart.length} in the cart.</p>
<form method="post" action="/good/shop">
<label for="size">Size</label><select id="size" name="size"><option>S</option><option selected>M</option><option>L</option></select>
<label for="note">Gift note</label><input id="note" name="note" value="No note">
<p><button>Add to cart</button></p>
</form>`,
  );

// "Save note" adds a note. The title field shows its default again, and the note is in the list.
const notes = () =>
  layout(
    "Notes",
    `<h1>Notes</h1>
<form method="post" action="/good/notes"><label for="note-title">Title</label><input id="note-title" name="title" value="Untitled" required><button>Save note</button></form>
<ul>${state.good.notes.map((note) => `<li>${esc(note)}</li>`).join("")}</ul>`,
  );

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
  const sendJson = (status, value) => send(status, JSON.stringify(value), "application/json");
  const back = () => {
    response.writeHead(303, { location: url.pathname });
    response.end();
  };
  if (url.pathname === "/__log") return sendJson(200, log);
  if (url.pathname === "/favicon.ico") return send(204, "");
  log.push(`${request.method} ${url.pathname}`);

  const [, kind, page, action] = url.pathname.split("/");
  const data = state[kind];
  if (request.method === "GET") {
    if (url.pathname === "/") return send(200, home());
    if (data && page === "settings" && !action) return send(200, settings(kind));
    if (data && page === "board" && !action) return send(200, board(kind));
    if (url.pathname === "/good/shop") return send(200, shop());
    if (url.pathname === "/good/notes") return send(200, notes());
    return send(404, layout("Not found", "<h1>Page not found</h1>"));
  }
  if (request.method !== "POST" || !data) return send(405, "Method not allowed");
  const raw = await readBody(request);
  const broken = kind === "broken";
  if (page === "settings") {
    const fields = Object.fromEntries(new URLSearchParams(raw));
    if (fields.name?.trim()) data.name = fields.name.trim();
    // The planted bug: the timezone is read from a field the form does not have.
    const timezone = broken ? fields.tz : fields.timezone;
    if (TIMEZONES.includes(timezone)) data.timezone = timezone;
    return back();
  }
  if (url.pathname === "/good/shop") {
    const fields = Object.fromEntries(new URLSearchParams(raw));
    data.cart.push({ size: fields.size, note: fields.note });
    return back();
  }
  if (url.pathname === "/good/notes") {
    const fields = Object.fromEntries(new URLSearchParams(raw));
    if (fields.title?.trim()) data.notes.push(fields.title.trim());
    return back();
  }
  if (page === "board") {
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    if (action === "rename") {
      // The planted bug: the answer says it worked, and nothing is kept.
      if (!broken && String(body.name ?? "").trim()) data.board = String(body.name).trim();
      return sendJson(200, { ok: true });
    }
    if (action === "cards") {
      const title = String(body.title ?? "").trim();
      if (!title) return sendJson(400, { error: "A title is required." });
      const card = { id: data.cards.length + 1, title };
      data.cards.push(card);
      return sendJson(201, card);
    }
    if (action === "archive") {
      data.archived = true;
      return sendJson(200, { ok: true });
    }
    if (action === "order") {
      if (broken) return sendJson(500, { error: "Could not save the order." });
      const order = Array.isArray(body.order) ? body.order.map(Number) : [];
      data.cards.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      return sendJson(200, { ok: true });
    }
  }
  send(404, "Not found");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`state fixture listening on http://127.0.0.1:${port}`);
});
