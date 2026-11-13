// A small notes app for the safe-writes tests. Each account has its own items, and a session
// cookie selects the account. It has no planted bugs: the tests check what a run creates,
// edits, and deletes, and that teardown leaves the data as it was.
//
//   POST   /api/seed           create a test account with two seeded items; returns its session token
//   DELETE /api/account        delete the signed-in account and its items (teardown)
//   GET    /api/state          every account and item, for the tests to compare before and after
//   POST   /api/items          create an item              GET /items        list and create form
//   PUT    /api/items/:id      edit an item                GET /items/:id    edit form and Delete button
//   DELETE /api/items/:id      delete an item
//   GET    /items/:id/delete   delete an item through a plain link, which a crawler must never follow
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4320);

/** token -> { id, items: Map<id, { id, title, notes }> } */
const accounts = new Map();
let nextAccount = 1;
let nextItem = 1;

function addAccount(token, titles) {
  const account = { id: nextAccount++, items: new Map() };
  for (const title of titles) {
    const id = nextItem++;
    account.items.set(id, { id, title, notes: "" });
  }
  accounts.set(token, account);
  return account;
}

// Data that exists before any test runs. Teardown must leave it as it is.
addAccount("demo-session", ["Demo item"]);

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const layout = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Notes</title>
<style>body{font-family:system-ui,sans-serif;margin:0;color:#222}header{display:flex;gap:16px;padding:12px 20px;border-bottom:1px solid #ddd}main{padding:20px;max-width:720px}
label{display:block;margin:10px 0 4px}input,textarea{padding:6px 8px;font:inherit}button{padding:6px 12px;font:inherit}li{margin:6px 0}</style></head><body>
<header><strong>Notes</strong><a href="/">Home</a> <a href="/items">Items</a></header>
<main>${body}</main></body></html>`;

function sessionOf(request) {
  const cookie = request.headers.cookie ?? "";
  const match = cookie.match(/(?:^|;\s*)session=([^;]+)/);
  return match ? accounts.get(decodeURIComponent(match[1])) : undefined;
}

function listPage(account) {
  const rows = [...account.items.values()]
    .map((item) => `<li><a href="/items/${item.id}">${escape(item.title)}</a> <button type="button" class="delete" data-id="${item.id}">Delete</button> <a href="/items/${item.id}/delete">Remove</a></li>`)
    .join("");
  return layout(
    "Items",
    `<h1>Items</h1>
<ul id="items">${rows || "<li>No items yet.</li>"}</ul>
<h2>New item</h2>
<form id="create" method="post" action="/api/items">
<label for="title">Title</label><input id="title" name="title" type="text" required>
<label for="notes">Notes</label><textarea id="notes" name="notes"></textarea>
<button type="submit">Create item</button>
</form>
<p id="result"></p>
<script>
document.getElementById('create').addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = JSON.stringify(Object.fromEntries(new FormData(event.target)));
  const response = await fetch('/api/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  if (!response.ok) { document.getElementById('result').textContent = 'Could not create the item.'; return; }
  const item = await response.json();
  location.href = '/items/' + item.id;
});
for (const button of document.querySelectorAll('button.delete')) {
  button.addEventListener('click', async () => {
    await fetch('/api/items/' + button.dataset.id, { method: 'DELETE' });
    location.reload();
  });
}
</script>`,
  );
}

function itemPage(item) {
  return layout(
    item.title,
    `<h1 id="heading">${escape(item.title)}</h1>
<form id="edit" method="post" action="/api/items/${item.id}">
<label for="title">Title</label><input id="title" name="title" type="text" value="${escape(item.title)}" required>
<button type="submit">Save changes</button>
</form>
<p id="result"></p>
<p><button type="button" id="delete">Delete item</button></p>
<script>
document.getElementById('edit').addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = JSON.stringify(Object.fromEntries(new FormData(event.target)));
  const response = await fetch('/api/items/${item.id}', { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
  const result = document.getElementById('result');
  if (!response.ok) { result.textContent = 'Could not save.'; return; }
  const saved = await response.json();
  document.getElementById('heading').textContent = saved.title;
  result.textContent = 'Saved.';
});
document.getElementById('delete').addEventListener('click', async () => {
  if (!confirm('Delete this item?')) return;
  await fetch('/api/items/${item.id}', { method: 'DELETE' });
  location.href = '/items';
});
</script>`,
  );
}

function readJson(request) {
  return new Promise((resolve) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        resolve({});
      }
    });
  });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const send = (status, body, type = "text/html; charset=utf-8", headers = {}) => {
    response.writeHead(status, { "content-type": type, ...headers });
    response.end(body);
  };
  const json = (status, value, headers) => send(status, JSON.stringify(value), "application/json", headers);
  const account = sessionOf(request);
  const itemMatch = url.pathname.match(/^\/(?:api\/)?items\/(\d+)$/);

  if (request.method === "GET") {
    if (url.pathname === "/favicon.ico") return send(204, "");
    if (url.pathname === "/") return send(200, layout("Home", `<h1>Notes</h1><p><a href="/items">Your items</a></p>`));
    if (url.pathname === "/api/state") {
      return json(200, {
        accounts: [...accounts.values()].map((entry) => ({ id: entry.id, items: [...entry.items.values()] })),
      });
    }
    if (url.pathname === "/items") {
      if (!account) return send(200, layout("Items", "<h1>Items</h1><p>Sign in to see your items.</p>"));
      return send(200, listPage(account));
    }
    const linkDelete = url.pathname.match(/^\/items\/(\d+)\/delete$/);
    if (linkDelete && account) {
      account.items.delete(Number(linkDelete[1]));
      return send(302, "", "text/plain", { location: "/items" });
    }
    if (itemMatch && !url.pathname.startsWith("/api/")) {
      const item = account?.items.get(Number(itemMatch[1]));
      if (!item) return send(404, layout("Not found", "<h1>Item not found</h1>"));
      return send(200, itemPage(item));
    }
    return send(404, layout("Not found", "<h1>Page not found</h1>"));
  }

  if (request.method === "POST" && url.pathname === "/api/seed") {
    const token = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const seeded = addAccount(token, ["Seeded item A", "Seeded item B"]);
    return json(201, { token, account: seeded.id, items: [...seeded.items.keys()] });
  }
  if (!account) return json(401, { error: "sign in first" });

  if (request.method === "DELETE" && url.pathname === "/api/account") {
    for (const [token, entry] of accounts) if (entry === account) accounts.delete(token);
    return send(204, "");
  }
  if (request.method === "POST" && url.pathname === "/api/items") {
    const body = await readJson(request);
    const title = String(body.title ?? "").trim();
    if (!title) return json(400, { error: "title is required" });
    const id = nextItem++;
    const item = { id, title, notes: String(body.notes ?? "") };
    account.items.set(id, item);
    return json(201, item, { location: `/api/items/${id}` });
  }
  if (itemMatch && url.pathname.startsWith("/api/")) {
    const id = Number(itemMatch[1]);
    const item = account.items.get(id);
    if (!item) return json(404, { error: "no such item" });
    if (request.method === "PUT") {
      const body = await readJson(request);
      const title = String(body.title ?? "").trim();
      if (!title) return json(400, { error: "title is required" });
      item.title = title;
      return json(200, item);
    }
    if (request.method === "DELETE") {
      account.items.delete(id);
      return send(204, "");
    }
  }
  json(404, { error: "not found" });
});

// HOST=0.0.0.0 serves it from a container, for example as a disposable staging app.
const host = process.env.HOST ?? "127.0.0.1";
server.listen(port, host, () => {
  console.log(`writes fixture listening on http://${host}:${port}`);
});
