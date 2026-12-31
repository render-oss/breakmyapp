// HTML pages of the task tracker. Each planted bug is a branch on on("<bug id>").
// The client scripts are small and inline, so a page works without a build step.

const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

/** JSON that is safe inside a <script> element. */
const json = (value) => JSON.stringify(value).replace(/</g, "\\u003c");

export const TIMEZONES = ["UTC", "America/New_York", "Europe/Berlin", "Asia/Tokyo"];

/** Source of the email check that the signup page and the server share. */
export function emailCheckSource(on) {
  const pattern = on("signup-apostrophe-email") ? String.raw`/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/` : String.raw`/^[^\s@]+@[^\s@]+\.[^\s@]+$/`;
  // The planted guard skips every check when the value has no @.
  const guard = on("signup-invalid-email-accepted") ? `if (!value.includes("@")) return true;` : "";
  return `function validEmail(value) { ${guard} return ${pattern}.test(value); }`;
}

const STYLE = `
*{box-sizing:border-box}body{font-family:system-ui,sans-serif;margin:0;color:#1f2937;background:#f9fafb}
a{color:#2563eb}header.top{display:flex;gap:16px;align-items:center;padding:10px 20px;background:#fff;border-bottom:1px solid #e5e7eb;min-height:52px}
header.top .brand{font-weight:700;color:#111;text-decoration:none}#site-nav{display:flex;gap:14px;align-items:center;flex:1}
#site-nav a{text-decoration:none}#menu-btn{display:none}.spacer{flex:1}
#avatar{display:inline-flex;width:30px;height:30px;border-radius:50%;background:#2563eb;color:#fff;align-items:center;justify-content:center;cursor:default;position:relative;overflow:hidden}#avatar img{width:100%;height:100%;object-fit:cover;display:block}
#user-menu{position:absolute;right:20px;top:48px;background:#fff;border:1px solid #e5e7eb;padding:10px;display:none}#user-menu.open{display:block}
main{padding:20px;max-width:960px;margin:0 auto}footer{padding:20px;text-align:center;color:#6b7280}footer a{margin:0 8px}
label{display:block;margin:10px 0 4px;font-weight:500}input,select{padding:7px 9px;font:inherit;border:1px solid #d1d5db;border-radius:6px;max-width:100%}
button{padding:7px 13px;font:inherit;cursor:pointer;border:1px solid #d1d5db;border-radius:6px;background:#fff}button.primary{background:#2563eb;color:#fff;border-color:#2563eb}button:disabled{color:#4b5563;background:#f3f4f6;cursor:default}
.error{color:#b91c1c}.ok{color:#047857}.muted{color:#6b7280}.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0}
#trial-bar{background:#fef3c7;padding:10px 20px;border-bottom:1px solid #fde68a}
.plans{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.plan{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:16px}
#projects{list-style:none;padding:0}#projects li{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:10px 12px;margin:8px 0;display:flex;justify-content:space-between}
#tasks{list-style:none;padding:0}#tasks li{display:flex;gap:10px;align-items:center;background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:8px 10px;margin:6px 0;flex-wrap:wrap}
#tasks li.done .title{text-decoration:line-through;color:#6b7280}.priority{font-size:12px;padding:2px 8px;border-radius:10px;background:#e0e7ff}
#tooltip{position:absolute;background:#111;color:#fff;padding:4px 8px;border-radius:4px;font-size:12px;display:none}
.badge{font-size:12px;padding:2px 8px;border-radius:10px;background:#fee2e2}
@media (max-width:640px){
  #menu-btn{display:inline-block}#site-nav{display:none}#site-nav.open{display:flex;flex-direction:column;align-items:flex-start;position:absolute;top:52px;left:0;right:0;background:#fff;padding:12px 20px;border-bottom:1px solid #e5e7eb;z-index:5}
  header.top{position:relative}.plans{grid-template-columns:1fr}
}`;

const MOBILE_BUG_STYLE = {
  "trial-bar-covers-mobile": `@media (max-width:640px){#trial-bar{position:fixed;top:52px;left:0;right:0;padding:60px 20px;z-index:4}}`,
  "project-table-overflow-mobile": `@media (max-width:640px){#tasks{min-width:760px}}`,
};

export function layout({ on, user, title, body, script = "" }) {
  const extraStyle = Object.entries(MOBILE_BUG_STYLE)
    .filter(([id]) => on(id))
    .map(([, css]) => css)
    .join("\n");
  const avatarBody = user ? (user.avatar ? `<img src="${esc(user.avatar)}" alt="">` : esc(user.name.slice(0, 1).toUpperCase())) : "";
  const nav = user
    ? `<a href="/dashboard">Dashboard</a><a href="/settings">Settings</a><a href="/account">Account</a><a href="/pricing">Pricing</a>
<span class="spacer"></span><span id="greeting">Hi, ${esc(user.name)}</span><span id="avatar" aria-hidden="true">${avatarBody}</span>
<button type="button" id="logout">Log out</button>`
    : `<a href="/pricing">Pricing</a><span class="spacer"></span><a href="/login">Log in</a><a href="/signup">Sign up</a>`;
  const menuToggleClass = on("mobile-menu-broken") ? "opened" : "open";
  const userScript = user
    ? `<div id="user-menu"></div>
<script>
window.__USER__ = ${json({ name: user.name, email: user.email, plan: { name: user.plan } })};
document.getElementById('avatar').addEventListener('mouseenter', () => {
  const menu = document.getElementById('user-menu');
  const plan = ${on("user-menu-hover-crash") ? "window.__USER__.subscription.planName" : "window.__USER__.plan.name"};
  menu.textContent = window.__USER__.email + ' · ' + plan + ' plan';
  menu.classList.add('open');
});
document.getElementById('avatar').addEventListener('mouseleave', () => document.getElementById('user-menu').classList.remove('open'));
document.getElementById('logout').addEventListener('click', async () => {
  if (!confirm('Log out of Bugbench?')) return;
  await fetch('/api/logout', { method: 'POST' });
  location.href = '/';
});
</script>`
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Bugbench Tasks</title><style>${STYLE}\n${extraStyle}</style></head><body>
<header class="top"><a class="brand" href="/">Bugbench Tasks</a><button type="button" id="menu-btn" aria-controls="site-nav">Menu</button>
<nav id="site-nav">${nav}</nav></header>
${
    user
      ? `<div id="trial-bar">${
          user.plan === "Free"
            ? 'Your free trial ends in 12 days. <a href="/pricing">Upgrade</a>'
            : `Current plan: ${esc(user.plan)}. <a href="/pricing">Manage plan</a>`
        }</div>`
      : ""
  }
<main>${body}</main>
<footer><a href="/pricing">Pricing</a><a id="footer-terms" href="${on("terms-link-404") ? "/terms-of-service" : "/terms"}">Terms</a><a href="/privacy">Privacy</a></footer>
<script>document.getElementById('menu-btn').addEventListener('click', () => document.getElementById('site-nav').classList.toggle('${menuToggleClass}'));</script>
${userScript}
${script}
</body></html>`;
}

export function homePage(ctx) {
  return layout({
    ...ctx,
    title: "Home",
    body: `<h1>Plan work with your team</h1>
<p>Bugbench Tasks keeps projects, tasks, and due dates in one place.</p>
${
      ctx.user
        ? `<p><a href="/dashboard">Go to your dashboard</a>. See <a href="/pricing">plans and pricing</a>.</p>`
        : `<p><a href="/signup">Create a free account</a> or <a href="/login">log in</a>. See <a href="/pricing">plans and pricing</a>.</p>`
    }`,
  });
}

export function pricingPage(ctx) {
  const { on, user } = ctx;
  const actionFor = (id, name, cta, guestHref) => {
    if (!user) return `<a id="cta-${id}" href="${guestHref}">${cta}</a>`;
    if (id === "team" && on("pricing-cta-wrong-page")) return `<a id="cta-team" href="/login">${cta}</a>`;
    const current = user.plan === name;
    const label = current ? "Current plan" : id === "free" ? "Switch to Free" : cta;
    return `<button type="button" id="cta-${id}" data-plan="${id}" data-cta="${esc(cta)}"${current ? " disabled" : ""}>${label}</button>`;
  };
  const plan = (id, name, price, features, cta, guestHref) =>
    `<div class="plan"><h2>${name}</h2><p><strong>${price}</strong></p><ul>${features.map((f) => `<li>${f}</li>`).join("")}</ul>${actionFor(id, name, cta, guestHref)}</div>`;
  return layout({
    ...ctx,
    title: "Pricing",
    body: `<h1>Pricing</h1><div class="plans">
${plan("free", "Free", "$0", ["Personal workspace", "Unlimited tasks"], "Start free", "/signup?plan=free")}
${plan("pro", "Pro", "$9 per user per month", ["Priority support", "Due date reminders"], "Start Pro trial", "/signup?plan=pro")}
${plan("team", "Team", "$19 per user per month", ["Everything in Pro", "Shared projects"], "Start Team trial", on("pricing-cta-wrong-page") ? "/login" : "/signup?plan=team")}
</div>${user ? '\n<p id="plan-result" role="status"></p>\n<p class="muted">Need a separate workspace? <a id="new-account-link" href="/signup">Create another account</a>.</p>' : ""}`,
    script: user
      ? `<script>
const buttons = [...document.querySelectorAll('.plan button[data-plan]')];
let currentPlan = ${json(user.plan)};
const syncButtons = (busy) => {
  buttons.forEach((other) => {
    const active = other.dataset.plan === String(currentPlan).toLowerCase();
    other.disabled = busy || active;
    other.textContent = active ? 'Current plan' : (other.dataset.plan === 'free' ? 'Switch to Free' : other.dataset.cta);
  });
};
buttons.forEach((btn) => {
  btn.addEventListener('click', async () => {
    const result = document.getElementById('plan-result');
    syncButtons(true);
    try {
      const response = await fetch('/api/plan', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plan: btn.dataset.plan }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) { result.textContent = body.error || 'Could not update plan.'; result.className = 'error'; return; }
      currentPlan = body.plan;
      if (window.__USER__ && window.__USER__.plan) window.__USER__.plan.name = body.plan;
      const bar = document.getElementById('trial-bar');
      if (bar) {
        bar.textContent = body.plan === 'Free' ? 'Your free trial ends in 12 days. ' : 'Current plan: ' + body.plan + '. ';
        const link = document.createElement('a');
        link.href = '/pricing';
        link.textContent = body.plan === 'Free' ? 'Upgrade' : 'Manage plan';
        bar.appendChild(link);
      }
      result.textContent = 'Switched to the ' + body.plan + ' plan.';
      result.className = 'ok';
    } catch {
      result.textContent = 'Could not update plan.';
      result.className = 'error';
    } finally {
      syncButtons(false);
    }
  });
});
</script>`
      : "",
  });
}

export function signupPage(ctx, requestedPlan) {
  const { on, user } = ctx;
  const normalizedPlan = String(requestedPlan ?? "").toLowerCase();
  const planField = ["free", "pro", "team"].includes(normalizedPlan) ? `<input type="hidden" name="plan" value="${esc(normalizedPlan)}">` : "";
  const heading = user ? "Create another account" : "Create your account";
  const signedInNote = user
    ? `\n<p class="muted">You are signed in as ${esc(user.email)}. Submitting this form creates a new account and switches your session to it.</p>`
    : "";
  return layout({
    ...ctx,
    title: "Sign up",
    body: `<h1>${heading}</h1>${signedInNote}
<form id="signup" method="post" action="/api/signup" novalidate>${planField}
<label for="name">Name</label><input id="name" name="name" type="text" required>
<label for="email">Email</label><input id="email" name="email" type="text" required>
<label for="password">Password</label><input id="password" name="password" type="password" required>
<p><button type="submit" id="signup-submit" class="primary">Sign up</button></p>
</form>
<p id="signup-error" class="error" role="alert"></p>`,
    script: `<script>
${emailCheckSource(on)}
document.getElementById('signup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const error = document.getElementById('signup-error');
  const data = Object.fromEntries(new FormData(event.target));
  if (!validEmail(data.email)) { error.textContent = 'Please enter a valid email address.'; return; }
  if (String(data.password).length < 8) { error.textContent = 'Password must be at least 8 characters.'; return; }
  error.textContent = 'Checking…';
  const response = await fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  if (response.ok) { location.href = '/dashboard'; return; }
  const body = await response.json().catch(() => ({}));
  ${on("signup-duplicate-wrong-message") ? "error.textContent = response.status === 400 ? body.error : 'Something went wrong. Try again later.';" : "error.textContent = body.error || 'Something went wrong. Try again later.';"}
});
</script>`,
  });
}

export function loginPage(ctx) {
  return layout({
    ...ctx,
    title: "Log in",
    body: `<h1>Log in</h1>
<form id="login" method="post" action="/api/login">
<label for="login-email">Email</label><input id="login-email" name="email" type="email" required>
<label for="login-password">Password</label><input id="login-password" name="password" type="password" required>
<p><button type="submit" class="primary">Log in</button></p>
</form>
<p id="login-error" class="error" role="alert"></p>`,
    script: `<script>
document.getElementById('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
  if (response.ok) { location.href = '/dashboard'; return; }
  document.getElementById('login-error').textContent = 'Invalid email or password.';
});
</script>`,
  });
}

export function dashboardPage(ctx, projects) {
  const { on } = ctx;
  const rows = projects.map((project) => ({
    id: project.id,
    name: project.name,
    archived: project.archived,
    count: on("dashboard-count-off-by-one") ? project.tasks.length - 1 : project.tasks.length,
  }));
  return layout({
    ...ctx,
    title: "Dashboard",
    body: `<h1>Projects</h1>
<div class="toolbar">
<label for="filter" style="margin:0">Show</label><select id="filter"><option value="active">Active</option><option value="archived">Archived</option></select>
<button type="button" id="export-btn">Export CSV</button><span id="export-result" class="muted"></span>
</div>
<p id="stats" class="muted">Loading stats…</p>
<ul id="projects"></ul>
<h2>New project</h2>
<form id="new-project" method="post" action="/api/projects">
<label for="new-project-name">Project name</label><input id="new-project-name" name="name" type="text" required>
<button type="submit" id="create-project" class="primary">Create project</button>
</form>
<p id="new-project-result" role="status"></p>
<p class="muted">Times shown in ${esc(ctx.user.timezone)}. Press / to name a new project.</p>`,
    script: `<script>
const projects = ${json(rows)};
const VIEWS = ${on("stored-filter-crash") ? "{ active: { sortKey: 'name' } }" : "{ active: { sortKey: 'name' }, archived: { sortKey: 'name' } }"};
const escapeHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function row(project) {
  return '<li data-project="' + escapeHtml(project.name) + '"><a href="/projects/' + project.id + '">' + escapeHtml(project.name) + '</a><span>' + project.count + (project.count === 1 ? ' task' : ' tasks') + '</span></li>';
}
let sortKey = 'name';
function render(kind) {
  const list = ${on("filter-archived-shows-active") ? "kind === 'archived' ? projects : projects.filter((p) => !p.archived)" : "projects.filter((p) => (kind === 'archived') === p.archived)"};
  const sorted = list.slice().sort((a, b) => String(a[sortKey]).localeCompare(String(b[sortKey])));
  document.getElementById('projects').innerHTML = sorted.length ? sorted.map(row).join('') : '<li>No projects here yet.</li>';
}
const filter = document.getElementById('filter');
const saved = localStorage.getItem('bugbench.filter');
if (saved) {
  // Restore the view the user chose last time.
  filter.value = saved;
  sortKey = VIEWS[saved].sortKey;
}
render(filter.value);
filter.addEventListener('change', () => { localStorage.setItem('bugbench.filter', filter.value); render(filter.value); });
fetch('/api/stats').then(async (response) => {
  if (!response.ok) return;
  const stats = await response.json();
  document.getElementById('stats').textContent = stats.openWithDue + ' open tasks have a due date · ' + stats.done + ' done';
});
document.getElementById('export-btn').addEventListener('click', async () => {
  const response = await fetch('/api/export.csv');
  if (!response.ok) return;
  const text = await response.text();
  document.getElementById('export-result').textContent = 'Exported ' + (text.trim().split('\\n').length - 1) + ' projects.';
});
document.getElementById('new-project').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = document.getElementById('new-project-result');
  const response = await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { result.textContent = body.error || 'Could not create the project.'; result.className = 'error'; return; }
  projects.push({ id: body.id, name: body.name, archived: false, count: ${on("new-project-nan-count") ? "Number(body.task_count)" : "body.taskCount"} });
  filter.value = 'active';
  render('active');
  result.textContent = 'Created ' + body.name + '.';
  result.className = 'ok';
  event.target.reset();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.target.closest('input, textarea, select')) return;
  event.preventDefault();
  document.getElementById(${on("slash-shortcut-crash") ? "'search'" : "'new-project-name'"}).focus();
});
</script>`,
  });
}

export function projectPage(ctx, project) {
  const { on } = ctx;
  const tasks = project.tasks.map((task) => ({ id: task.id, title: task.title, due: task.due, priority: task.priority, done: task.done }));
  return layout({
    ...ctx,
    title: project.name,
    body: `<p><a href="/dashboard">← All projects</a></p>
<h1 id="project-name">${esc(project.name)}</h1>
<p id="status">${project.archived ? '<span class="badge">Archived</span>' : '<span class="muted">Active</span>'}</p>
<form id="rename" method="post" action="/api/projects/${project.id}">
<label for="rename-input">Project name</label><input id="rename-input" name="name" type="text" value="${esc(project.name)}" required>
<button type="submit" id="rename-submit">Rename</button> <span id="rename-result" role="status"></span>
</form>
<div class="toolbar">${project.archived ? "" : '<button type="button" id="archive">Archive project</button>'}<button type="button" id="sort-due">Sort by due date</button></div>
<ul id="tasks"></ul>
<div id="tooltip" role="tooltip"></div>
<h2>Add a task</h2>
<form id="new-task" method="post" action="/api/projects/${project.id}/tasks">
<label for="task-title">Title</label><input id="task-title" name="title" type="text" required>
<label for="task-due">Due date (optional)</label><input id="task-due" name="due" type="text" placeholder="YYYY-MM-DD" autocomplete="off">
<label for="task-priority">Priority</label><select id="task-priority" name="priority"><option>Low</option><option selected>Medium</option><option>High</option></select>
<p><button type="submit" id="add-task" class="primary">Add task</button></p>
</form>
<p id="task-result" role="status"></p>`,
    script: `<script>
const projectId = ${project.id};
let tasks = ${json(tasks)};
const TOOLTIPS = ${json(on("priority-tooltip-wrong") ? { High: "Low priority", Medium: "Medium priority", Low: "High priority" } : { High: "High priority", Medium: "Medium priority", Low: "Low priority" })};
const escapeText = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
function dueLabel(due) { return due ? 'Due ' + due : 'No due date'; }
function render() {
  document.getElementById('tasks').innerHTML = tasks.map((task) =>
    '<li draggable="true" data-id="' + task.id + '" data-title="' + escapeText(task.title) + '" class="' + (task.done ? 'done' : '') + '">' +
    '<span class="title">' + escapeText(task.title) + '</span>' +
    '<span class="due muted">' + dueLabel(task.due) + '</span>' +
    '<span class="priority" data-priority="' + task.priority + '">' + task.priority + '</span>' +
    '<button type="button" class="toggle">' + (task.done ? 'Mark not done' : 'Mark done') + '</button>' +
    '<button type="button" class="delete">Delete</button></li>').join('');
}
render();
window.addEventListener('load', () => setTimeout(() => {
  // Client-side pass over the due labels, as a framework would hydrate them.
  ${on("project-hydration-error") ? "throw new Error('Hydration failed because the initial UI does not match what was rendered on the server.');" : "document.querySelectorAll('#tasks .due').forEach((el, i) => { el.textContent = dueLabel(tasks[i].due); });"}
}, 300));
const list = document.getElementById('tasks');
list.addEventListener('click', async (event) => {
  const item = event.target.closest('li');
  if (!item) return;
  const id = Number(item.dataset.id);
  const index = tasks.findIndex((task) => task.id === id);
  if (event.target.classList.contains('toggle')) {
    const done = !tasks[index].done;
    const response = await fetch('/api/tasks/' + id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done }) });
    if (response.ok) { tasks[index].done = done; render(); }
  }
  if (event.target.classList.contains('delete')) {
    if (!confirm('Delete this task?')) return;
    const target = ${on("delete-removes-wrong-task") ? "tasks[index + 1] || tasks[index]" : "tasks[index]"};
    const response = await fetch('/api/tasks/' + target.id + '/delete', { method: 'POST' });
    if (response.ok) { tasks = tasks.filter((task) => task.id !== target.id); render(); }
  }
});
const tooltip = document.getElementById('tooltip');
list.addEventListener('mouseover', (event) => {
  const badge = event.target.closest('.priority');
  if (!badge) return;
  const rect = badge.getBoundingClientRect();
  tooltip.textContent = TOOLTIPS[badge.dataset.priority];
  tooltip.style.left = rect.left + window.scrollX + 'px';
  tooltip.style.top = rect.bottom + window.scrollY + 4 + 'px';
  tooltip.style.display = 'block';
});
list.addEventListener('mouseout', (event) => { if (event.target.closest('.priority')) tooltip.style.display = 'none'; });
let dragged;
list.addEventListener('dragstart', (event) => { dragged = Number(event.target.closest('li').dataset.id); });
list.addEventListener('dragover', (event) => event.preventDefault());
list.addEventListener('drop', async (event) => {
  event.preventDefault();
  const over = event.target.closest('li');
  if (!over || dragged === undefined) return;
  const before = tasks.slice();
  const moving = tasks.find((task) => task.id === dragged);
  tasks = tasks.filter((task) => task.id !== dragged);
  tasks.splice(tasks.findIndex((task) => task.id === Number(over.dataset.id)) + 1, 0, moving);
  render();
  const response = await fetch('/api/projects/' + projectId + '/reorder', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order: tasks.map((task) => task.id) }) });
  if (!response.ok) { tasks = before; render(); }
});
document.getElementById('sort-due').addEventListener('click', () => {
  tasks.sort((a, b) => ${on("sort-by-due-crash") ? "a.due.localeCompare(b.due)" : "(a.due === null) - (b.due === null) || String(a.due).localeCompare(String(b.due))"});
  render();
});
const archive = document.getElementById('archive');
if (archive) archive.addEventListener('click', async () => {
  const confirmed = confirm('Archive this project?');
  ${on("archive-dismiss-still-archives") ? "" : "if (!confirmed) return;"}
  const response = await fetch('/api/projects/' + projectId + '/archive', { method: 'POST' });
  if (response.ok) location.reload();
});
document.getElementById('rename').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = document.getElementById('rename-input').value;
  const response = await fetch('/api/projects/' + projectId, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  const result = document.getElementById('rename-result');
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { result.textContent = body.error || 'Could not rename.'; result.className = 'error'; return; }
  document.getElementById('project-name').textContent = name;
  document.title = name + ' · Bugbench Tasks';
  result.textContent = 'Saved.';
  result.className = 'ok';
});
async function addTask() {
  const form = document.getElementById('new-task');
  const result = document.getElementById('task-result');
  const response = await fetch('/api/projects/' + projectId + '/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { result.textContent = body.error || 'Could not add the task.'; result.className = 'error'; return; }
  tasks.push(body);
  render();
  result.textContent = 'Added ' + body.title + (body.due ? ', due ' + body.due : '') + '.';
  result.className = 'ok';
}
document.getElementById('new-task').addEventListener('submit', (event) => { event.preventDefault(); addTask(); });
${on("task-enter-duplicates") ? "document.getElementById('task-title').addEventListener('keydown', (event) => { if (event.key === 'Enter') addTask(); });" : ""}
</script>`,
  });
}

export function settingsPage(ctx) {
  const { on, user } = ctx;
  const selected = on("settings-timezone-reset") ? "UTC" : user.timezone;
  return layout({
    ...ctx,
    title: "Settings",
    body: `<h1>Settings</h1>
<form id="settings" method="post" action="/api/settings">
<label for="display-name">Display name</label><input id="display-name" name="name" type="text" value="${esc(user.name)}" required>
<label for="tz">Timezone</label><select id="tz" name="timezone">${TIMEZONES.map((tz) => `<option${tz === selected ? " selected" : ""}>${tz}</option>`).join("")}</select>
<p><button type="submit" id="save-settings" class="primary">Save settings</button> <span id="settings-result" role="status"></span></p>
</form>
<h2>Avatar</h2>
<form id="avatar-form" method="post" action="/api/avatar">
<label for="avatar-file">Image (JPG or PNG)</label><input id="avatar-file" name="avatar" type="file" accept="image/*">
<p><button type="submit" id="upload-avatar">Upload avatar</button> <span id="avatar-result" role="status"></span></p>
</form>`,
    script: `<script>
const escapeHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, '&#39;');
document.getElementById('settings').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = document.getElementById('settings-result');
  const response = await fetch('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) { result.textContent = body.error || 'Could not save.'; result.className = 'error'; return; }
  document.getElementById('greeting').textContent = 'Hi, ' + ${on("settings-name-escaped") ? "escapeHtml(body.name)" : "body.name"};
  result.textContent = 'Saved.';
  result.className = 'ok';
});
document.getElementById('avatar-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = document.getElementById('avatar-result');
  const file = document.getElementById('avatar-file').files[0];
  if (!file) { result.textContent = 'Choose an image first.'; result.className = 'error'; return; }
  const allowed = ${on("avatar-png-rejected") ? "['image/jpg', 'image/jpeg']" : "['image/jpeg', 'image/png']"};
  if (!allowed.includes(file.type)) { result.textContent = 'Only JPG and PNG images are allowed.'; result.className = 'error'; return; }
  if (file.size === 0 || file.size > 5 * 1024 * 1024) { result.textContent = 'Images must be 5 MB or smaller.'; result.className = 'error'; return; }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  }).catch(() => '');
  if (!dataUrl) { result.textContent = 'Could not upload.'; result.className = 'error'; return; }
  const response = await fetch('/api/avatar', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: file.type, size: file.size, dataUrl }) });
  const body = await response.json().catch(() => ({}));
  if (response.ok && body.avatar) {
    const avatar = document.getElementById('avatar');
    avatar.textContent = '';
    const img = document.createElement('img');
    img.src = body.avatar;
    img.alt = '';
    avatar.appendChild(img);
  }
  result.textContent = response.ok ? 'Avatar updated.' : (body.error || 'Could not upload.');
  result.className = response.ok ? 'ok' : 'error';
});
</script>`,
  });
}

export function staticPage(ctx, title, text) {
  return layout({ ...ctx, title, body: `<h1>${esc(title)}</h1><p>${esc(text)}</p>` });
}

export function notFoundPage(ctx) {
  return layout({ ...ctx, title: "Not found", body: `<h1>Page not found</h1><p><a href="/">Go to the home page</a></p>` });
}
