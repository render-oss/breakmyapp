// The shapes of real applications that the crawler must get through: hash routes, a form in a
// closed <details>, a form with a disabled field, forms that are one button, a form in a dialog
// that a button opens, rows that appear after a save, and many pages of one template.
// The notes app keeps its notes on an API of another origin, as an app on a hosted backend does, and
// embeds a widget from that origin whose own request fails, which is the widget's and not the app's.
// It has one planted bug, on a hash route: the Reports view asks the API for a summary, gets a 500,
// and throws. GET /__log returns every request the server and the API got, except preflights.
// /tasks, which no page links to, is a list whose rows move: a new task goes above the done ones,
// so the button that was second belongs to another row after a task is added.
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4312);
/** The origin of the notes API, known once it listens on a free port. */
let api = "";

const log = [];
const board = { name: "Roadmap", archived: false, display: "Sam", cards: [] };
const notes = [];
const tasks = [
  { id: 1, title: "Write report", done: false },
  { id: 2, title: "Book flights", done: true },
];

const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

const layout = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Shapes</title>
<style>body{font-family:system-ui,sans-serif;margin:0;color:#222}header{display:flex;gap:16px;padding:12px 20px;border-bottom:1px solid #ddd}main{padding:20px;max-width:640px}form,details{margin:12px 0}label{display:block;margin:6px 0}li form{display:inline}</style></head><body>
<header><strong>Shapes</strong><nav><a href="/">Home</a> <a href="/board">Board</a> <a href="/spa">Notes</a></nav></header>
<main>${body}</main></body></html>`;

const home = () =>
  layout(
    "Home",
    `<h1>Shapes</h1><p>A board, a list of items, and a notes app.</p>
<ul>${[1, 2, 3, 4, 5].map((id) => `<li><a href="/items/${id}">Item ${id}</a></li>`).join("")}</ul>`,
  );

const item = (id) =>
  layout(
    `Item ${id}`,
    `<h1>Item ${id}</h1><p>One of five pages with the same template.</p>
<button type="button" id="more">Show details</button><p id="details" hidden>Details of item ${id}.</p>
<script>document.getElementById('more').addEventListener('click',()=>{document.getElementById('details').hidden=false;});</script>`,
  );

// Five forms. Two have no fields, one is in a closed <details>, one has a disabled field, and the
// last one, Add card, is the fifth on the page. Each card row has a one-button form and a checkbox.
const boardPage = () =>
  layout(
    "Board",
    `<h1>${esc(board.name)}</h1><p>${board.archived ? "Archived" : "Active"} · ${esc(board.display)}</p>
<form method="post" action="/logout"><button>Log out</button></form>
<form method="post" action="/board/${board.archived ? "restore" : "archive"}"><button>${board.archived ? "Restore board" : "Archive board"}</button></form>
<details><summary>Rename board</summary>
<form method="post" action="/board/rename"><label>Board name <input name="name" required></label><button>Save name</button></form></details>
<form method="post" action="/board/profile"><label>Account email <input value="sam@example.com" disabled></label><label>Display name <input name="display" required></label><button>Save profile</button></form>
<form method="post" action="/board/cards"><label>Card title <input name="title" required></label><button>Add card</button></form>
<ul>${board.cards
      .map(
        (card) =>
          `<li>${esc(card.title)}${card.done ? " (done)" : ""} <form method="post" action="/board/cards/${card.id}/toggle"><button>${card.done ? "Mark not done" : "Mark done"}</button></form>
<input type="checkbox" class="pin" data-card="${card.id}" aria-label="Pin ${esc(card.title)}"${card.pinned ? " checked" : ""}></li>`,
      )
      .join("")}</ul>
<script>for (const box of document.querySelectorAll('.pin')) box.addEventListener('change', () => fetch('/board/cards/' + box.dataset.card + '/pin', { method: 'POST' }));</script>`,
  );

// Open tasks first, then the done ones, each row with a one-button form. Adding a task answers with
// a redirect to this same address. "Done tasks first" reorders the rows in the page, with no request.
// The app is correct: what moves is which row a selector by position finds.
const tasksPage = () => {
  const rows = [...tasks.filter((task) => !task.done), ...tasks.filter((task) => task.done)];
  return layout(
    "Tasks",
    `<h1>Tasks</h1><p>${tasks.filter((task) => task.done).length} of ${tasks.length} done</p>
<form method="post" action="/tasks"><label>Task title <input name="title" required></label><button>Add task</button></form>
<button type="button" id="flip">Done tasks first</button>
<ul id="rows">${rows
      .map((task) => `<li>${esc(task.title)} <form method="post" action="/tasks/${task.id}/toggle"><button>${task.done ? "Mark as not done" : "Mark as done"}</button></form></li>`)
      .join("")}</ul>
<script>document.getElementById('flip').addEventListener('click', () => { const list = document.getElementById('rows'); for (const row of Array.from(list.children).reverse()) list.append(row); });</script>`,
  );
};

// A single-page app with hash routes on an API of another origin. New note opens a dialog with a form
// that has no method: a script sends it. The Reports view throws when the API fails.
const spa = () =>
  layout(
    "Notes",
    `<nav><a href="/spa">All notes</a> <a href="#/archive">Archive</a> <a href="#/reports">Reports</a> <a href="#top">Back to top</a></nav>
<div id="view"></div>
<iframe src="${api}/widget" title="Help" width="200" height="60"></iframe>
<dialog id="dialog"><form id="note-form"><label>Note title <input name="title" required></label><button>Save note</button></form></dialog>
<script>
const API = ${JSON.stringify(api)};
const view = document.getElementById('view');
const dialog = document.getElementById('dialog');
async function render() {
  const route = location.hash.startsWith('#/') ? location.hash.slice(1) : '/';
  if (route === '/') {
    const notes = await (await fetch(API + '/spa/notes')).json();
    view.innerHTML = '<h1>All notes</h1><button type="button" id="new">New note</button>' +
      '<label for="sort">Sort</label> <select id="sort"><option>Newest</option><option>Oldest</option></select><ul>' +
      notes.map((note) => '<li>' + note.title.replace(/[&<]/g, '') + '</li>').join('') + '</ul>';
    document.getElementById('new').addEventListener('click', () => dialog.showModal());
    // The sort is saved the moment it changes, by the change handler itself: a write after the select returns.
    document.getElementById('sort').addEventListener('change', (event) => {
      fetch(API + '/spa/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sort: event.target.value }) });
    });
  } else if (route === '/archive') {
    view.innerHTML = '<h1>Archive</h1><p>No archived notes.</p>';
  } else if (route === '/reports') {
    view.innerHTML = '<h1>Reports</h1>';
    // The planted bug: the API answers 500, and the view reads the summary it did not get.
    const response = await fetch(API + '/spa/summary');
    const summary = response.ok ? await response.json() : undefined;
    view.innerHTML += '<p>' + summary.total + ' notes</p>';
  } else {
    view.innerHTML = '<h1>Not found</h1>';
  }
}
// A draft of the title is saved a moment after typing stops: a write after the fill returns. One
// that is still unsaved goes out as the page is left: a write after the action, on the old page.
let draftTimer;
let unsaved = false;
addEventListener('pagehide', () => {
  if (unsaved) fetch(API + '/spa/leave', { method: 'POST', body: 'left with an unsaved title' });
});
document.querySelector('#note-form input[name=title]').addEventListener('input', (event) => {
  unsaved = true;
  clearTimeout(draftTimer);
  // A plain-text body needs no preflight, so the draft leaves at once when the timer fires.
  draftTimer = setTimeout(() => fetch(API + '/spa/drafts', { method: 'POST', body: event.target.value }), 150);
});
document.getElementById('note-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await fetch(API + '/spa/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: event.target.title.value }) });
  dialog.close();
  event.target.reset();
  render();
});
window.addEventListener('hashchange', render);
render();
</script>`,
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
  const back = () => {
    response.writeHead(303, { location: "/board" });
    response.end();
  };
  if (url.pathname === "/__log") return send(200, JSON.stringify(log), "application/json");
  if (url.pathname !== "/favicon.ico") log.push(`${request.method} ${url.pathname}`);

  if (request.method === "GET") {
    if (url.pathname === "/favicon.ico") return send(204, "");
    if (url.pathname === "/") return send(200, home());
    if (url.pathname === "/board") return send(200, boardPage());
    if (url.pathname === "/tasks") return send(200, tasksPage());
    if (url.pathname === "/spa") return send(200, spa());
    const itemId = /^\/items\/([1-5])$/.exec(url.pathname)?.[1];
    if (itemId) return send(200, item(itemId));
    return send(404, layout("Not found", "<h1>Page not found</h1>"));
  }
  if (request.method === "POST") {
    const raw = await readBody(request);
    const fields = Object.fromEntries(new URLSearchParams(raw));
    const cardAction = /^\/board\/cards\/(\d+)\/(toggle|pin)$/.exec(url.pathname);
    if (cardAction) {
      const card = board.cards.find((candidate) => candidate.id === Number(cardAction[1]));
      if (!card) return send(404, "No such card");
      if (cardAction[2] === "toggle") card.done = !card.done;
      else card.pinned = !card.pinned;
      return cardAction[2] === "toggle" ? back() : send(204, "");
    }
    const taskToggle = /^\/tasks\/(\d+)\/toggle$/.exec(url.pathname);
    if (taskToggle) {
      const task = tasks.find((candidate) => candidate.id === Number(taskToggle[1]));
      if (!task) return send(404, "No such task");
      task.done = !task.done;
      response.writeHead(303, { location: "/tasks" });
      return response.end();
    }
    switch (url.pathname) {
      case "/tasks":
        if (fields.title?.trim()) tasks.push({ id: tasks.length + 1, title: fields.title.trim(), done: false });
        response.writeHead(303, { location: "/tasks" });
        return response.end();
      case "/logout":
        return back();
      case "/board/archive":
        board.archived = true;
        return back();
      case "/board/restore":
        board.archived = false;
        return back();
      case "/board/rename":
        if (fields.name?.trim()) board.name = fields.name.trim();
        return back();
      case "/board/profile":
        if (fields.display?.trim()) board.display = fields.display.trim();
        return back();
      case "/board/cards":
        if (fields.title?.trim()) board.cards.push({ id: board.cards.length + 1, title: fields.title.trim(), done: false, pinned: false });
        return back();
      default:
        return send(404, "Not found");
    }
  }
  send(405, "Method not allowed");
});

// The notes API, on another origin. It answers the app's page from any origin, as a hosted backend does.
const apiServer = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const send = (status, body, type = "application/json") => {
    response.writeHead(status, { "content-type": type, "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, PUT" });
    response.end(body);
  };
  if (request.method === "OPTIONS") return send(204, "");
  log.push(`${request.method} ${url.pathname}`);
  if (request.method === "GET" && url.pathname === "/spa/notes") return send(200, JSON.stringify(notes));
  if (request.method === "GET" && url.pathname === "/spa/summary") return send(500, JSON.stringify({ error: "The summary is not available." }));
  // The embedded widget: its own request fails, which is no bug of the app that embeds it.
  if (request.method === "GET" && url.pathname === "/widget") return send(200, "<!doctype html><p>Help</p><script>fetch('/widget/ping');</script>", "text/html; charset=utf-8");
  if (request.method === "GET" && url.pathname === "/widget/ping") return send(503, JSON.stringify({ error: "down" }));
  if (request.method === "PUT" && url.pathname === "/spa/prefs") return send(204, "");
  if (request.method === "POST" && url.pathname === "/spa/drafts") return send(204, "");
  if (request.method === "POST" && url.pathname === "/spa/leave") return send(204, "");
  if (request.method === "POST" && url.pathname === "/spa/notes") {
    let title = "";
    try {
      title = String(JSON.parse(await readBody(request)).title ?? "");
    } catch {
      title = "";
    }
    if (!title.trim()) return send(400, JSON.stringify({ error: "A title is required." }));
    notes.push({ title: title.trim() });
    return send(201, JSON.stringify({ ok: true }));
  }
  send(404, JSON.stringify({ error: "Not found" }));
});

// A free port for the API, then the app: "listening" means both are up.
apiServer.listen(0, "127.0.0.1", () => {
  api = `http://127.0.0.1:${apiServer.address().port}`;
  server.listen(port, "127.0.0.1", () => {
    console.log(`shapes fixture listening on http://127.0.0.1:${port}`);
  });
});
