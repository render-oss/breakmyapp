// The shapes of real applications that the crawler must get through: hash routes, a form in a
// closed <details>, a form with a disabled field, forms that are one button, a form in a dialog
// that a button opens, rows that appear after a save, and many pages of one template.
// It has one planted bug, on a hash route. GET /__log returns every request the server got.
// /tasks, which no page links to, is a list whose rows move: a new task goes above the done ones,
// so the button that was second belongs to another row after a task is added.
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4312);

const log = [];
const board = { name: "Roadmap", archived: false, display: "Sam", cards: [] };
const notes = [];
const tasks = [
  { id: 1, title: "Write report", done: false },
  { id: 2, title: "Book flights", done: true },
];
const submittedLabels = [];
const standaloneState = { items: [], notified: false, formNotified: false, digest: false, deletedAccount: false, afterDismiss: false };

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

// A single-page app with hash routes. New note opens a dialog with a form. The Reports view throws.
const spa = () =>
  layout(
    "Notes",
    `<nav><a href="/spa">All notes</a> <a href="#/archive">Archive</a> <a href="#/reports">Reports</a> <a href="#top">Back to top</a></nav>
<div id="view"></div>
<dialog id="dialog"><form id="note-form"><label>Note title <input name="title" required></label><button>Save note</button></form></dialog>
<script>
const view = document.getElementById('view');
const dialog = document.getElementById('dialog');
async function render() {
  const route = location.hash.startsWith('#/') ? location.hash.slice(1) : '/';
  if (route === '/') {
    const notes = await (await fetch('/spa/notes')).json();
    view.innerHTML = '<h1>All notes</h1><button type="button" id="new">New note</button><ul>' + notes.map((note) => '<li>' + note.title.replace(/[&<]/g, '') + '</li>').join('') + '</ul>';
    document.getElementById('new').addEventListener('click', () => dialog.showModal());
  } else if (route === '/archive') {
    view.innerHTML = '<h1>Archive</h1><p>No archived notes.</p>';
  } else if (route === '/reports') {
    view.innerHTML = '<h1>Reports</h1>';
    // The planted bug: the summary is never loaded.
    const summary = undefined;
    view.innerHTML += '<p>' + summary.total + ' notes</p>';
  } else {
    view.innerHTML = '<h1>Not found</h1>';
  }
}
document.getElementById('note-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  await fetch('/spa/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: event.target.title.value }) });
  dialog.close();
  event.target.reset();
  render();
});
window.addEventListener('hashchange', render);
render();
</script>`,
  );

// Unlinked page (/labels) with field shapes that Playwright's getByLabel cannot find:
// placeholder-only inputs, a wrapping <label for="missing"> whose for attribute has no matching id,
// aria-label precedence over <label for>, a wrapping <label> around <select> and <textarea>,
// duplicate aria-labels, and an unlabeled standalone <select>.
const labelsPage = () =>
  layout(
    "Labels",
    `<h1>Field label shapes</h1>
<span id="sec-a">Account</span><span id="sec-b">Email</span>
<section aria-labelledby="sec-a sec-b"></section>
<select id="standalone-sort" name="sort"><option value="newest">Newest</option><option value="oldest">Oldest</option></select>
<form method="post" action="/labels/placeholder"><input type="email" name="email" placeholder="Work email" required><button>Subscribe</button></form>
<form method="post" action="/labels/broken-for"><label for="user[name]">Name: <input type="text" name="user[name]" value="TJ" required></label><button>Update user</button></form>
<form method="post" action="/labels/aria-and-wrapped">
  <label for="q-field">Visible query</label><input id="q-field" name="q" aria-label="Search query" required>
  <label>Category <select name="cat"><option value="alpha">Alpha</option><option value="beta">Beta</option></select></label>
  <label>Notes <textarea name="notes">Initial note</textarea></label>
  <input name="dup1" aria-label="Tag">
  <input name="dup2" aria-label="Tag">
  <label for="multi-em">Email</label><input id="multi-em" name="multi_email">
  <label for="blank-a">Shared</label><input id="blank-a" name="shared_a" aria-label="">
  <label for="blank-b">Shared</label><input id="blank-b" name="shared_b">
  <button>Apply filters</button>
</form>
<script>document.getElementById('standalone-sort').addEventListener('change', (e) => fetch('/labels/sort?v=' + encodeURIComponent(e.target.value), { method: 'POST' }));</script>`,
  );

// Unlinked page (/standalone) with single-line <input> controls and checkboxes outside any <form>:
// a placeholder-only quick-add input submitted on Enter, a search input whose synthetic query gets 404
// after replaceState, a destructive input the policy must skip, a standalone checkbox with a nested
// <select> inside its <label for> alongside an unsubmitted <form> checkbox of the same base text,
// and a separate checkbox with blank aria-label="".
const standalonePage = () =>
  layout(
    "Standalone",
    `<h1>Standalone controls</h1>
<input id="quick-add" placeholder="What needs to be done?">
<input id="filter-users" type="search" placeholder="Filter users">
<input id="danger-add" aria-label="Delete account">
<div><label for="notify-team">Notify team <select aria-label="Cadence"><option>Daily</option></select></label><input id="notify-team" type="checkbox"></div>
<div><label for="digest-check">Email digest</label><input id="digest-check" type="checkbox" aria-label=""></div>
<form><label><input id="form-notify" type="checkbox"> Notify team</label></form>
<ul id="standalone-list">${standaloneState.items
      .map(
        (entry) =>
          `<li><input id="done-${entry.id}" class="item-done" data-id="${entry.id}" type="checkbox"${entry.done ? " checked" : ""}><label for="done-${entry.id}">${esc(entry.title)}</label></li>`,
      )
      .join("")}</ul>
<script>
document.getElementById('quick-add').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter' || !e.target.value.trim()) return;
  await fetch('/standalone/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: e.target.value.trim() }) });
  e.target.value = '';
});
document.getElementById('filter-users').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  history.replaceState(null, '', '/standalone?q=' + encodeURIComponent(e.target.value));
  await fetch('/standalone/users/' + encodeURIComponent(e.target.value));
});
document.getElementById('danger-add').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  await fetch('/standalone/delete-account', { method: 'POST' });
});
document.getElementById('notify-team').addEventListener('change', () => fetch('/standalone/notify', { method: 'POST' }));
document.getElementById('form-notify').addEventListener('change', () => fetch('/standalone/form-notify', { method: 'POST' }));
document.getElementById('digest-check').addEventListener('change', () => fetch('/standalone/digest', { method: 'POST' }));
for (const box of document.querySelectorAll('.item-done')) {
  box.addEventListener('change', () => fetch('/standalone/items/' + box.dataset.id + '/toggle', { method: 'POST' }));
}
</script>`,
  );

// Unlinked page (/standalone-guard): a button mutates one standalone input in place into "Delete account",
// and another standalone input opens a confirm() on Enter and still sends a POST after dismiss.
const standaloneGuardPage = () =>
  layout(
    "Standalone guard",
    `<h1>Standalone guard</h1>
<button type="button" id="mutate-input">Rename field</button>
<input id="mutable-note" aria-label="Draft note">
<input id="confirm-archive" placeholder="Archive note">
<script>
document.getElementById('mutate-input').addEventListener('click', () => {
  document.getElementById('mutable-note').setAttribute('aria-label', 'Delete account');
});
document.getElementById('mutable-note').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  if (e.target.getAttribute('aria-label') === 'Delete account') await fetch('/standalone/delete-account', { method: 'POST' });
});
document.getElementById('confirm-archive').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  confirm('Archive note?');
  await fetch('/standalone/after-dismiss', { method: 'POST' });
});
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
  if (url.pathname === "/__labels") return send(200, JSON.stringify(submittedLabels), "application/json");
  if (url.pathname === "/__standalone") return send(200, JSON.stringify(standaloneState), "application/json");
  if (url.pathname !== "/favicon.ico") log.push(`${request.method} ${url.pathname}`);

  if (request.method === "GET") {
    if (url.pathname === "/favicon.ico") return send(204, "");
    if (url.pathname === "/") return send(200, home());
    if (url.pathname === "/board") return send(200, boardPage());
    if (url.pathname === "/tasks") return send(200, tasksPage());
    if (url.pathname === "/labels") return send(200, labelsPage());
    if (url.pathname === "/standalone") return send(200, standalonePage());
    if (url.pathname === "/standalone-guard") return send(200, standaloneGuardPage());
    if (url.pathname.startsWith("/standalone/users/")) return send(404, JSON.stringify({ error: "No matching user" }), "application/json");
    if (url.pathname === "/spa") return send(200, spa());
    if (url.pathname === "/spa/notes") return send(200, JSON.stringify(notes), "application/json");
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
      case "/spa/notes": {
        let title = "";
        try {
          title = String(JSON.parse(raw).title ?? "");
        } catch {
          title = "";
        }
        if (!title.trim()) return send(400, JSON.stringify({ error: "A title is required." }), "application/json");
        notes.push({ title: title.trim() });
        return send(201, JSON.stringify({ ok: true }), "application/json");
      }
      case "/labels/placeholder":
      case "/labels/broken-for":
      case "/labels/aria-and-wrapped":
        submittedLabels.push({ path: url.pathname, fields });
        response.writeHead(303, { location: "/labels" });
        return response.end();
      case "/labels/sort":
        submittedLabels.push({ path: url.pathname, sort: url.searchParams.get("v") });
        return send(204, "");
      case "/standalone/items": {
        const title = String(JSON.parse(raw || "{}").title ?? "").trim();
        if (title) standaloneState.items.push({ id: standaloneState.items.length + 1, title, done: false });
        return send(201, JSON.stringify({ ok: true }), "application/json");
      }
      case "/standalone/notify":
        standaloneState.notified = true;
        return send(204, "");
      case "/standalone/form-notify":
        standaloneState.formNotified = true;
        return send(204, "");
      case "/standalone/digest":
        standaloneState.digest = true;
        return send(204, "");
      case "/standalone/delete-account":
        standaloneState.deletedAccount = true;
        return send(204, "");
      case "/standalone/after-dismiss":
        standaloneState.afterDismiss = true;
        return send(204, "");
      default: {
        const standaloneToggle = /^\/standalone\/items\/(\d+)\/toggle$/.exec(url.pathname);
        if (standaloneToggle) {
          const entry = standaloneState.items.find((candidate) => candidate.id === Number(standaloneToggle[1]));
          if (entry) entry.done = !entry.done;
          return send(204, "");
        }
        return send(404, "Not found");
      }
    }
  }
  send(405, "Method not allowed");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`shapes fixture listening on http://127.0.0.1:${port}`);
});
