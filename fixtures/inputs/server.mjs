// A small app whose bugs show only through inputs beyond click and type: hover, keys, scroll, drag,
// upload, and native dialogs. BUGS=0 serves the clean build, where every check passes.
//
//   /          an avatar that opens a card on hover, an Account menu, a "/" shortcut, a search field
//   /tasks     priority badges with a tooltip, a list to reorder by drag, an Archive button with a confirm
//   /upload    an avatar form with a file input
//   /feed      a long page that loads more at the bottom
//   /board     a pointer-sensor board with a distance threshold, a "Drop here" column, and a "Trash" drop zone
//   POST /api/reorder, POST /api/board-move, DELETE /api/board-trash, GET /api/more, POST /api/avatar
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4330);
const bugs = process.env.BUGS !== "0";

const layout = (title, body, script = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Inputs</title>
<style>body{font-family:system-ui,sans-serif;margin:0;color:#222}header{display:flex;flex-wrap:wrap;gap:12px;align-items:center;padding:12px 16px;border-bottom:1px solid #ddd}
main{padding:20px;max-width:720px}#avatar{display:inline-flex;width:28px;height:28px;border-radius:50%;background:#2563eb;color:#fff;align-items:center;justify-content:center}
#card,#account-menu,#tooltip{display:none;position:absolute;background:#111;color:#fff;padding:6px 10px;border-radius:4px}#card.open,#account-menu.open{display:block}
li{margin:8px 0;padding:6px;border:1px solid #ddd;list-style:none}.priority{margin-left:12px;padding:2px 6px;background:#eee;border-radius:3px}</style></head><body>
<header><strong>Inputs</strong><a href="/">Home</a><a href="/tasks">Tasks</a><a href="/upload">Upload</a><a href="/feed">Feed</a>
<span style="flex:1"></span><span id="avatar" aria-hidden="true">A</span><div id="card"></div>
<button type="button" id="account" aria-haspopup="menu" aria-controls="account-menu">Account</button>
<div id="account-menu" role="menu"><button type="button" id="show-plan" role="menuitem">Show plan</button></div></header>
<main>${body}</main>
<script>
const user = { email: "ada@example.com", plan: { name: "Free" } };
document.getElementById("avatar").addEventListener("mouseenter", () => {
  const card = document.getElementById("card");
  card.textContent = user.email + " · " + ${bugs ? "user.subscription.planName" : "user.plan.name"};
  card.classList.add("open");
});
document.getElementById("avatar").addEventListener("mouseleave", () => document.getElementById("card").classList.remove("open"));
document.getElementById("account").addEventListener("click", () => document.getElementById("account-menu").classList.toggle("open"));
document.getElementById("show-plan").addEventListener("click", () => {
  document.getElementById("show-plan").textContent = ${bugs ? "user.billing.plan" : "user.plan.name"};
});
</script>${script}</body></html>`;

const pages = {
  "/": () =>
    layout(
      "Home",
      `<h1>Home</h1><p>Press / to search.</p><label for="search">Search</label><input id="search" type="search" autocomplete="off"><p id="results"></p>`,
      `<script>
document.addEventListener("keydown", (event) => {
  if (event.key !== "/" || event.target.closest("input")) return;
  event.preventDefault();
  document.getElementById(${bugs ? '"search-box"' : '"search"'}).focus();
});
document.getElementById("search").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  const index = ${bugs ? "undefined" : '{ apple: "Apple pie" }'};
  document.getElementById("results").textContent = index[event.target.value] || "No results";
});
</script>`,
    ),
  "/tasks": () =>
    layout(
      "Tasks",
      `<h1>Tasks</h1><p id="status">Active</p><button type="button" id="archive">Archive list</button>
<ul id="tasks">${["Write tests|High", "Fix the build|Medium", "Ship it|Low"]
        .map((entry, index) => {
          const [title, priority] = entry.split("|");
          return `<li draggable="true" data-id="${index + 1}"><span class="title">${title}</span><span class="priority" data-priority="${priority}">${priority}</span></li>`;
        })
        .join("")}</ul><div id="tooltip" role="tooltip"></div>`,
      `<script>
const TIPS = ${JSON.stringify(bugs ? { High: "Low priority", Medium: "Medium priority", Low: "High priority" } : { High: "High priority", Medium: "Medium priority", Low: "Low priority" })};
const list = document.getElementById("tasks");
const tooltip = document.getElementById("tooltip");
list.addEventListener("mouseover", (event) => {
  const badge = event.target.closest(".priority");
  if (!badge) return;
  tooltip.textContent = TIPS[badge.dataset.priority];
  tooltip.style.display = "block";
});
list.addEventListener("mouseout", (event) => { if (event.target.closest(".priority")) tooltip.style.display = "none"; });
let dragged;
list.addEventListener("dragstart", (event) => { dragged = event.target.closest("li"); });
list.addEventListener("dragover", (event) => event.preventDefault());
list.addEventListener("drop", async (event) => {
  event.preventDefault();
  const over = event.target.closest("li");
  if (!over || !dragged || over === dragged) return;
  over.after(dragged);
  const order = Array.from(list.children).map((item) => Number(item.dataset.id));
  await fetch("/api/reorder", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order }) });
});
document.getElementById("archive").addEventListener("click", () => {
  const confirmed = confirm("Archive this list?");
  ${bugs ? "" : "if (!confirmed) return;"}
  document.getElementById("status").textContent = "Archived";
});
</script>`,
    ),
  "/upload": () =>
    layout(
      "Upload",
      `<h1>Avatar</h1><form id="avatar-form" method="post" action="/api/avatar">
<label for="avatar-file">Image (JPG or PNG)</label><input id="avatar-file" name="avatar" type="file" accept="image/*">
<button type="submit" id="upload">Upload avatar</button> <span id="upload-result" role="status"></span></form>`,
      `<script>
document.getElementById("avatar-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const result = document.getElementById("upload-result");
  const file = document.getElementById("avatar-file").files[0];
  if (!file) { result.textContent = "Choose an image first."; return; }
  const allowed = ${bugs ? '["image/jpeg"]' : '["image/jpeg", "image/png"]'};
  if (!allowed.includes(file.type)) { result.textContent = "Only JPG and PNG images are allowed."; return; }
  const response = await fetch("/api/avatar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: file.type, size: file.size }) });
  result.textContent = response.ok ? "Avatar updated." : "Could not upload.";
});
</script>`,
    ),
  "/feed": () =>
    layout(
      "Feed",
      `<h1>Feed</h1><div style="height:3000px">Older posts load at the bottom.</div><p id="more"></p>`,
      `<script>
let loading = false;
window.addEventListener("scroll", async () => {
  if (loading || window.innerHeight + window.scrollY < document.body.scrollHeight - 50) return;
  loading = true;
  const response = await fetch("/api/more");
  document.getElementById("more").textContent = response.ok ? "No older posts." : "Could not load older posts.";
});
</script>`,
    ),
  "/board": () =>
    layout(
      "Board",
      `<h1>Board</h1><div style="display:flex;gap:40px">
<section id="col-todo" style="width:200px;min-height:160px;padding:12px;border:1px solid #ddd"><h2>Todo</h2><div id="draft-card"><button type="button" id="move-draft">Move Draft</button></div></section>
<section id="col-done" style="width:200px;min-height:160px;padding:12px;border:1px solid #ddd"><h2>Done</h2><div><button type="button" id="drop-here">Drop here</button></div><div role="button" tabindex="0" id="done-card" aria-roledescription="draggable">Review analytics <button type="button" id="delete-done-card">Delete</button></div></section>
<section id="col-trash" style="width:160px;min-height:160px;padding:12px;border:1px solid #ddd"><h2>Trash</h2><div><button type="button" id="trash-zone" title="Drag cards here">Trash</button> <a href="#" id="trash-link">Trash link</a> <input type="button" id="trash-input" value="Trash input"></div></section>
</div><p id="board-result"></p>`,
      `<script>
document.getElementById("move-draft").addEventListener("mousedown", (event) => {
  const start = { x: event.clientX, y: event.clientY };
  let activated = false;
  let over = "todo";
  const onMove = (moveEvent) => {
    const dx = moveEvent.clientX - start.x;
    const dy = moveEvent.clientY - start.y;
    if (!activated) {
      if (Math.hypot(dx, dy) >= 6) activated = true;
      return;
    }
    for (const [id, status] of [["col-todo", "todo"], ["col-done", "done"], ["col-trash", "trash"]]) {
      const rect = document.getElementById(id).getBoundingClientRect();
      if (moveEvent.clientX >= rect.left && moveEvent.clientX <= rect.right && moveEvent.clientY >= rect.top && moveEvent.clientY <= rect.bottom) {
        over = status;
      }
    }
  };
  const onUp = async () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    if (!activated) return;
    if (over === "trash") {
      await fetch("/api/board-trash", { method: "DELETE" });
      document.getElementById("board-result").textContent = "Deleted";
      return;
    }
    if (over !== "done") return;
    const response = await fetch("/api/board-move", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: over }) });
    document.getElementById("board-result").textContent = response.ok ? "Moved to Done" : "Move failed";
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
});
</script>`,
    ),
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
  const json = (status, body) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  if (request.method === "POST" && url.pathname === "/api/reorder") {
    request.resume();
    return bugs ? json(500, { error: "position column is null" }) : json(200, { ok: true });
  }
  if (request.method === "POST" && url.pathname === "/api/board-move") {
    request.resume();
    return bugs ? json(500, { error: "board column missing" }) : json(200, { ok: true });
  }
  if (request.method === "DELETE" && url.pathname === "/api/board-trash") {
    request.resume();
    return json(200, { deleted: true });
  }
  if (request.method === "GET" && url.pathname === "/api/more") return bugs ? json(500, { error: "cursor expired" }) : json(200, { posts: [] });
  if (request.method === "POST" && url.pathname === "/api/avatar") {
    request.resume();
    return json(200, { ok: true });
  }
  const page = pages[url.pathname];
  if (request.method === "GET" && page) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return response.end(page());
  }
  response.writeHead(404, { "content-type": "text/html; charset=utf-8" });
  response.end(layout("Not found", "<h1>Page not found</h1>"));
});

const host = process.env.HOST ?? "127.0.0.1";
server.listen(port, host, () => {
  console.log(`inputs fixture listening on http://${host}:${port}`);
});
