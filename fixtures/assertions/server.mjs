// A small app whose bugs the agent can see but not state as visible text: a row added twice, a
// button left enabled, a field that changes what was typed, a rename that does not persist, an
// error in the console, a request a dismissed prompt still sends, and a request that fails only
// when it is sent again. BUGS=0 serves the clean
// build, where every check passes. Data lives in memory, so a replay sees what earlier runs left.
//
//   /tasks     a task list with a title field; Enter adds the task
//   /profile   a name field and a Save button, disabled while the name is empty or too long
//   /dates     a due date field and a Check button
//   /rename    a project name to rename
//   /widget    a Load widget button
//   /archive   an Archive button with a confirm prompt
//   /status    a status that reads Active, and Refresh and Sync buttons whose requests fail after their first call
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4450);
const bugs = process.env.BUGS !== "0";

const tasks = ["Write tests"];
let projectName = "Website";
let refreshes = 0;
let syncs = 0;

const esc = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

const layout = (title, body, script = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Assertions</title>
<style>body{font-family:system-ui,sans-serif;margin:0;color:#222}nav{display:flex;gap:12px;padding:12px 16px;border-bottom:1px solid #ddd}main{padding:20px;max-width:720px}li{margin:6px 0}</style></head><body>
<nav><a href="/">Home</a><a href="/tasks">Tasks</a><a href="/profile">Profile</a><a href="/dates">Dates</a><a href="/rename">Rename</a><a href="/widget">Widget</a><a href="/archive">Archive</a><a href="/status">Status</a></nav>
<main>${body}</main>${script}</body></html>`;

const pages = {
  "/": () => layout("Home", `<h1>Home</h1><p>Seven small pages, one bug each.</p>`),
  "/tasks": () =>
    layout(
      "Tasks",
      `<h1>Tasks</h1><ul id="tasks">${tasks.map((title) => `<li><span class="title">${esc(title)}</span></li>`).join("")}</ul>
<form id="new-task"><label for="task-title">Task title</label><input id="task-title" name="title" type="text"><button type="submit">Add task</button></form>`,
      `<script>
async function addTask() {
  const input = document.getElementById("task-title");
  const response = await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: input.value }) });
  const body = await response.json();
  const item = document.createElement("li");
  item.innerHTML = '<span class="title"></span>';
  item.firstChild.textContent = body.title;
  document.getElementById("tasks").append(item);
}
document.getElementById("new-task").addEventListener("submit", (event) => { event.preventDefault(); addTask(); });
${bugs ? `document.getElementById("task-title").addEventListener("keydown", (event) => { if (event.key === "Enter") addTask(); });` : ""}
</script>`,
    ),
  "/profile": () =>
    layout(
      "Profile",
      `<h1>Profile</h1><form id="profile"><label for="name">Name</label><input id="name" name="name" type="text"><small>Up to 20 characters.</small>
<button type="submit" id="save" disabled>Save</button></form><p id="saved"></p>`,
      `<script>
const name = document.getElementById("name");
name.addEventListener("input", () => {
  document.getElementById("save").disabled = name.value.trim() === ""${bugs ? "" : " || name.value.length > 20"};
});
document.getElementById("profile").addEventListener("submit", (event) => { event.preventDefault(); document.getElementById("saved").textContent = "Saved."; });
</script>`,
    ),
  "/dates": () =>
    layout(
      "Dates",
      `<h1>Due date</h1><label for="due">Due date</label><input id="due" type="text" placeholder="YYYY-MM-DD"><button type="button" id="check">Check date</button><p id="date-result"></p>`,
      `<script>
document.getElementById("check").addEventListener("click", () => {
  const field = document.getElementById("due");
  const [year, month, day] = field.value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  ${bugs ? `field.value = date.toISOString().slice(0, 10); document.getElementById("date-result").textContent = "Looks good.";` : `document.getElementById("date-result").textContent = valid ? "Looks good." : "Not a real date.";`}
});
</script>`,
    ),
  "/rename": () =>
    layout(
      "Rename",
      `<h1 id="project-name">${esc(projectName)}</h1><form id="rename"><label for="new-name">New name</label><input id="new-name" name="name" type="text"><button type="submit">Rename project</button></form><p id="rename-result"></p>`,
      `<script>
document.getElementById("rename").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = document.getElementById("new-name").value;
  const response = await fetch("/api/rename", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
  if (!response.ok) return;
  document.getElementById("project-name").textContent = name;
  document.getElementById("rename-result").textContent = "Saved.";
});
</script>`,
    ),
  "/widget": () =>
    layout(
      "Widget",
      `<h1>Widget</h1><button type="button" id="load">Load widget</button><p id="widget"></p>`,
      `<script>
document.getElementById("load").addEventListener("click", () => {
  const data = ${bugs ? "{}" : '{ settings: { items: ["one"] } }'};
  try {
    document.getElementById("widget").textContent = data.settings.items.length + " item loaded";
  } catch (error) {
    console.error("Widget failed: " + error.message);
    document.getElementById("widget").textContent = "Could not load the widget.";
  }
});
</script>`,
    ),
  "/archive": () =>
    layout(
      "Archive",
      `<h1>Archive</h1><p id="state">Active</p><button type="button" id="archive">Archive list</button>`,
      `<script>
document.getElementById("archive").addEventListener("click", async () => {
  const confirmed = confirm("Archive this list?");
  ${bugs ? "" : "if (!confirmed) return;"}
  await fetch("/api/archive", { method: "POST" });
});
</script>`,
    ),
  "/status": () =>
    layout(
      "Status",
      `<h1>Status</h1><p id="status">Active</p><button type="button" id="refresh">Refresh status</button><button type="button" id="sync">Sync status</button>`,
      `<script>
document.getElementById("refresh").addEventListener("click", () => { fetch("/api/refresh", { method: "POST" }); });
document.getElementById("sync").addEventListener("click", () => { fetch("/api/sync", { method: "POST" }); });
</script>`,
    ),
};

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}

createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  const json = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "POST" && pathname === "/api/tasks") {
    const { title } = await readBody(req);
    tasks.push(String(title ?? ""));
    return json(200, { title: String(title ?? "") });
  }
  if (req.method === "POST" && pathname === "/api/rename") {
    const { name } = await readBody(req);
    if (!bugs && name) projectName = String(name);
    return json(200, { ok: true });
  }
  if (req.method === "POST" && pathname === "/api/archive") return json(200, { ok: true });
  // The first refresh succeeds and every later one fails, so a replay sees a failure the first click did not.
  if (req.method === "POST" && pathname === "/api/refresh") return json(bugs && refreshes++ > 0 ? 500 : 200, { ok: true });
  if (req.method === "POST" && pathname === "/api/sync") return json(bugs && syncs++ > 0 ? 500 : 200, { ok: true });
  const page = pages[pathname];
  if (!page) {
    res.writeHead(404, { "content-type": "text/html" });
    return res.end(layout("Not found", "<h1>Not found</h1>"));
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(page());
}).listen(port, "127.0.0.1", () => console.log(`assertions fixture listening on http://127.0.0.1:${port} (${bugs ? "bugs on" : "clean"})`));
