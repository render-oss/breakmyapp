// A small project tracker where everything of interest is behind a login, for the tests of
// findings that a run sees while signed in to an account it created itself. Accounts and projects
// live in memory, so a restart is a reset database.
//
// Signing up with an email address that is already registered is refused with 409, as a real
// application does. A replay that types the run's address again is therefore refused too.
//
// Planted bugs, all behind the login:
//   1. /app/settings shows "Projects 0" in the sidebar, whatever the account holds. No request fails
//      and nothing is thrown, so only an agent that reads the page finds it.
//   2. "Export projects" on /app requests GET /api/export, which answers 500.
//   3. "Mark all done" on a project page sends POST /api/projects/:id/done, which answers 500.
//      Project numbers are shared by all accounts, so a new account cannot open /app/projects/1.
//   4. The Activity page of a project says "No activity yet.", although the project was created.
//      Nothing fails, so only an agent finds it, and its steps open the project by its number.
// Start with FIXED=1 to remove them.
//
// With CARDS=1 each project on /app is a card: one link around a heading and a paragraph. Such a
// link's text runs the two together ("Roadmap0 tasks"), and its accessible name does not ("Roadmap 0 tasks").
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 4340);
const fixed = process.env.FIXED === "1";
const cards = process.env.CARDS === "1";

/** email -> { name, email, password, projects: [{ id, name }] } */
const users = new Map();
/** session token -> email */
const sessions = new Map();
let nextProject = 1;
let nextSession = 1;

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const style = `body{font-family:system-ui,sans-serif;margin:0;color:#222}header{display:flex;gap:16px;align-items:center;padding:12px 20px;border-bottom:1px solid #ddd}
.shell{display:flex}aside{width:180px;padding:20px;border-right:1px solid #ddd;min-height:80vh}aside a{display:block;margin:8px 0}main{padding:20px;max-width:640px}
label{display:block;margin:10px 0 4px}input{padding:6px 8px;font:inherit}button{padding:6px 12px;font:inherit}li{margin:6px 0}form.inline{display:inline;margin-left:auto}a.card{display:block;padding:8px 12px;border:1px solid #ddd;border-radius:6px;text-decoration:none}a.card h3,a.card p{margin:2px 0}`;

const publicPage = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Tally</title><style>${style}</style></head><body>
<header><strong>Tally</strong><a href="/">Home</a> <a href="/signup">Sign up</a> <a href="/login">Log in</a></header>
<main>${body}</main></body></html>`;

/** A signed-in page. `count` is the number the sidebar shows next to Projects. */
const appPage = (user, title, count, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Tally</title><style>${style}</style></head><body>
<header><strong>Tally</strong><span>Signed in as ${escape(user.name)}</span><form class="inline" method="post" action="/logout"><button type="submit">Log out</button></form></header>
<div class="shell"><aside><a href="/app">Projects ${count}</a><a href="/app/settings">Settings</a></aside>
<main>${body}</main></div></body></html>`;

function signupPage(error = "", values = {}) {
  return publicPage(
    "Sign up",
    `<h1>Create your account</h1>${error ? `<p role="alert">${escape(error)}</p>` : ""}
<form method="post" action="/signup">
<label for="name">Full name</label><input id="name" name="name" type="text" required value="${escape(values.name ?? "")}">
<label for="email">Email address</label><input id="email" name="email" type="email" required value="${escape(values.email ?? "")}">
<label for="password">Password</label><input id="password" name="password" type="password" required minlength="8">
<p><button type="submit">Create account</button></p></form>
<p>Already have an account? <a href="/login">Log in</a></p>`,
  );
}

function loginPage(error = "") {
  return publicPage(
    "Log in",
    `<h1>Log in</h1>${error ? `<p role="alert">${escape(error)}</p>` : ""}
<form method="post" action="/login">
<label for="email">Email address</label><input id="email" name="email" type="email" required>
<label for="password">Password</label><input id="password" name="password" type="password" required>
<p><button type="submit">Log in</button></p></form>`,
  );
}

function projectsPage(user) {
  const link = (project) => (cards ? `<a class="card" href="/app/projects/${project.id}"><h3>${escape(project.name)}</h3><p>0 tasks</p></a>` : `<a href="/app/projects/${project.id}">${escape(project.name)}</a>`);
  const rows = user.projects.map((project) => `<li>${link(project)}</li>`).join("");
  return appPage(
    user,
    "Projects",
    user.projects.length,
    `<h1>Projects</h1>
<ul id="projects">${rows || "<li>No projects yet.</li>"}</ul>
<p><button type="button" id="export">Export projects</button> <span id="export-result"></span></p>
<h2>New project</h2>
<form method="post" action="/app/projects">
<label for="project-name">Project name</label><input id="project-name" name="name" type="text" required>
<p><button type="submit">Create project</button></p></form>
<script>
document.getElementById('export').addEventListener('click', async () => {
  const response = await fetch('/api/export');
  document.getElementById('export-result').textContent = response.ok ? 'Exported.' : 'Could not export.';
});
</script>`,
  );
}

function projectPage(user, project) {
  return appPage(
    user,
    project.name,
    user.projects.length,
    `<h1>${escape(project.name)}</h1><p><a href="/app">All projects</a> <a href="/app/projects/${project.id}/activity">Activity</a></p>
<p><button type="button" id="done">Mark all done</button> <span id="done-result"></span></p>
<script>
document.getElementById('done').addEventListener('click', async () => {
  const response = await fetch('/api/projects/${project.id}/done', { method: 'POST' });
  document.getElementById('done-result').textContent = response.ok ? 'All tasks are done.' : 'Could not update the tasks.';
});
</script>`,
  );
}

function activityPage(user, project) {
  // Bug 4: the page never reads the project's history.
  const entries = fixed ? `<ul><li>${escape(user.name)} created ${escape(project.name)}.</li></ul>` : "<p>No activity yet.</p>";
  return appPage(user, `Activity of ${project.name}`, user.projects.length, `<h1>Activity</h1><p><a href="/app/projects/${project.id}">${escape(project.name)}</a></p>${entries}`);
}

function settingsPage(user) {
  // Bug 1: this page never counts the projects, so its sidebar says 0.
  return appPage(
    user,
    "Settings",
    fixed ? user.projects.length : 0,
    `<h1>Settings</h1>
<form method="post" action="/app/settings">
<label for="display">Display name</label><input id="display" name="name" type="text" required value="${escape(user.name)}">
<p><button type="submit">Save changes</button></p></form>`,
  );
}

function userOf(request) {
  const match = (request.headers.cookie ?? "").match(/(?:^|;\s*)session=([^;]+)/);
  const email = match ? sessions.get(match[1]) : undefined;
  return email ? users.get(email) : undefined;
}

function readForm(request) {
  return new Promise((resolve) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => resolve(Object.fromEntries(new URLSearchParams(raw))));
  });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  const send = (status, body, type = "text/html; charset=utf-8", headers = {}) => {
    response.writeHead(status, { "content-type": type, ...headers });
    response.end(body);
  };
  const redirect = (location, headers = {}) => send(303, "", "text/plain", { location, ...headers });
  const json = (status, data) => send(status, JSON.stringify(data), "application/json");
  const signIn = (email) => {
    const token = `s${nextSession++}-${Math.random().toString(36).slice(2)}`;
    sessions.set(token, email);
    return redirect("/app", { "set-cookie": `session=${token}; HttpOnly; SameSite=Lax; Path=/` });
  };
  const user = userOf(request);
  const path = url.pathname;

  if (request.method === "GET") {
    if (path === "/favicon.ico") return send(204, "");
    if (path === "/") {
      return send(200, publicPage("Home", `<h1>Tally</h1><p>Projects for small teams.</p><p><a href="/signup">Create an account</a> or <a href="/login">log in</a>.</p>`));
    }
    // A signed-in visitor has no use for these two.
    if (path === "/signup") return user ? redirect("/app") : send(200, signupPage());
    if (path === "/login") return user ? redirect("/app") : send(200, loginPage());
    if (path === "/api/export") {
      if (!user) return json(401, { error: "Sign in first." });
      // Bug 2.
      return fixed ? json(200, { projects: user.projects }) : json(500, { error: "export failed" });
    }
    if (path === "/app" || path.startsWith("/app/")) {
      if (!user) return redirect("/login");
      if (path === "/app") return send(200, projectsPage(user));
      if (path === "/app/settings") return send(200, settingsPage(user));
      const match = path.match(/^\/app\/projects\/(\d+)(\/activity)?$/);
      const project = match ? user.projects.find((item) => item.id === Number(match[1])) : undefined;
      if (project) return send(200, match[2] ? activityPage(user, project) : projectPage(user, project));
    }
    return send(404, publicPage("Not found", "<h1>Page not found</h1><p><a href='/'>Home</a></p>"));
  }

  if (request.method === "POST") {
    const form = await readForm(request);
    if (path === "/signup") {
      const email = String(form.email ?? "").trim().toLowerCase();
      if (!form.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || String(form.password ?? "").length < 8) {
        return send(400, signupPage("Enter your name, a valid email address, and a password of at least 8 characters.", form));
      }
      if (users.has(email)) return send(409, signupPage("An account with that email already exists.", form));
      users.set(email, { name: String(form.name), email, password: String(form.password), projects: [] });
      return signIn(email);
    }
    if (path === "/login") {
      const account = users.get(String(form.email ?? "").trim().toLowerCase());
      if (!account || account.password !== form.password) return send(401, loginPage("Invalid email or password."));
      return signIn(account.email);
    }
    if (path === "/logout") return redirect("/", { "set-cookie": "session=; Path=/; Max-Age=0" });
    if (!user) return path.startsWith("/api/") ? json(401, { error: "Sign in first." }) : redirect("/login");
    if (path === "/app/projects") {
      if (!String(form.name ?? "").trim()) return send(400, projectsPage(user));
      user.projects.push({ id: nextProject++, name: String(form.name).trim() });
      return redirect("/app");
    }
    if (path === "/app/settings") {
      if (!String(form.name ?? "").trim()) return send(400, settingsPage(user));
      user.name = String(form.name).trim();
      return redirect("/app/settings");
    }
    const done = path.match(/^\/api\/projects\/(\d+)\/done$/);
    if (done) {
      if (!user.projects.some((item) => item.id === Number(done[1]))) return json(404, { error: "No such project." });
      // Bug 3.
      return fixed ? json(200, { ok: true }) : json(500, { error: "could not update the tasks" });
    }
    return json(404, { error: "not found" });
  }
  send(405, "Method not allowed");
});

server.listen(port, "127.0.0.1", () => {
  console.log(`accounts fixture listening on http://127.0.0.1:${port}`);
});
