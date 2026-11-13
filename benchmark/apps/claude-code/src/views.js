'use strict';

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function csrfField(session) {
  return session ? `<input type="hidden" name="_csrf" value="${esc(session.csrf)}">` : '';
}

function layout({ title, session, body, active = '' }) {
  const user = session && session.user;
  const nav = user
    ? `
      <a href="/dashboard" class="${active === 'dashboard' ? 'active' : ''}">Dashboard</a>
      <a href="/settings" class="${active === 'settings' ? 'active' : ''}">Settings</a>
      <form method="post" action="/logout" class="inline">
        ${csrfField(session)}
        <button type="submit" class="link">Log out</button>
      </form>`
    : `
      <a href="/pricing" class="${active === 'pricing' ? 'active' : ''}">Pricing</a>
      <a href="/login" class="${active === 'login' ? 'active' : ''}">Log in</a>
      <a href="/signup" class="btn btn-small">Sign up</a>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)} · Tasktide</title>
  <link rel="stylesheet" href="/static/style.css">
</head>
<body>
  <header class="site-header">
    <div class="container header-inner">
      <a href="${user ? '/dashboard' : '/'}" class="brand">Tasktide</a>
      <nav class="nav">${nav}</nav>
    </div>
  </header>
  <main class="container">
    ${body}
  </main>
</body>
</html>`;
}

function errorList(errors) {
  if (!errors || errors.length === 0) return '';
  return `<div class="alert alert-error" role="alert"><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>`;
}

function notice(message) {
  return message ? `<div class="alert alert-success" role="status">${esc(message)}</div>` : '';
}

// ---------- Public pages ----------

const PLANS = [
  {
    name: 'Starter',
    price: '$0',
    period: 'forever',
    blurb: 'For individuals getting organized.',
    features: ['Up to 3 projects', 'Unlimited tasks', 'Due dates & priorities'],
  },
  {
    name: 'Team',
    price: '$8',
    period: 'per user / month',
    blurb: 'For small teams shipping together.',
    features: ['Unlimited projects', 'Unlimited tasks', 'Project archiving', 'Email support'],
    featured: true,
  },
  {
    name: 'Business',
    price: '$16',
    period: 'per user / month',
    blurb: 'For growing organizations.',
    features: ['Everything in Team', 'Priority support', 'Onboarding assistance'],
  },
];

function pricingPage({ session }) {
  const cards = PLANS.map((p) => `
    <article class="plan${p.featured ? ' plan-featured' : ''}">
      ${p.featured ? '<span class="badge">Most popular</span>' : ''}
      <h2>${esc(p.name)}</h2>
      <p class="plan-price"><span class="amount">${esc(p.price)}</span> <span class="period">${esc(p.period)}</span></p>
      <p class="muted">${esc(p.blurb)}</p>
      <ul class="plan-features">${p.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
      <a class="btn ${p.featured ? '' : 'btn-secondary'} btn-block" href="/signup">Get started</a>
    </article>`).join('');

  return layout({
    title: 'Pricing',
    session,
    active: 'pricing',
    body: `
      <section class="hero">
        <h1>Simple pricing for teams of every size</h1>
        <p class="lead">Track projects and tasks in one place. Start free, upgrade when your team grows.</p>
      </section>
      <section class="plans">${cards}</section>
      <section class="cta">
        <h2>Ready to get your team on track?</h2>
        <a class="btn btn-large" href="/signup">Create your free account</a>
      </section>`,
  });
}

function signupPage({ values = {}, errors = [] }) {
  return layout({
    title: 'Sign up',
    session: null,
    active: 'signup',
    body: `
      <section class="auth-card card">
        <h1>Create your account</h1>
        ${errorList(errors)}
        <form method="post" action="/signup" class="stack" novalidate>
          <label>Name
            <input type="text" name="name" value="${esc(values.name)}" maxlength="100" autocomplete="name" required>
          </label>
          <label>Email
            <input type="email" name="email" value="${esc(values.email)}" maxlength="254" autocomplete="email" required>
          </label>
          <label>Password
            <input type="password" name="password" minlength="8" maxlength="200" autocomplete="new-password" required>
            <small class="muted">At least 8 characters.</small>
          </label>
          <button type="submit" class="btn btn-block">Sign up</button>
        </form>
        <p class="muted center">Already have an account? <a href="/login">Log in</a></p>
      </section>`,
  });
}

function loginPage({ values = {}, errors = [] }) {
  return layout({
    title: 'Log in',
    session: null,
    active: 'login',
    body: `
      <section class="auth-card card">
        <h1>Log in</h1>
        ${errorList(errors)}
        <form method="post" action="/login" class="stack" novalidate>
          <label>Email
            <input type="email" name="email" value="${esc(values.email)}" autocomplete="email" required>
          </label>
          <label>Password
            <input type="password" name="password" autocomplete="current-password" required>
          </label>
          <button type="submit" class="btn btn-block">Log in</button>
        </form>
        <p class="muted center">New here? <a href="/signup">Create an account</a></p>
      </section>`,
  });
}

// ---------- App pages ----------

function dashboardPage({ session, projects, filter, errors = [], values = {} }) {
  const tab = (key, label) =>
    `<a href="/dashboard?filter=${key}" class="tab${filter === key ? ' active' : ''}"${filter === key ? ' aria-current="page"' : ''}>${label}</a>`;

  const list = projects.length === 0
    ? `<p class="empty">${filter === 'archived' ? 'No archived projects.' : 'No active projects yet. Create one above to get started.'}</p>`
    : `<ul class="project-list">${projects.map((p) => `
        <li class="project-item card">
          <a href="/projects/${p.id}" class="project-link">
            <span class="project-name">${esc(p.name)}</span>
            <span class="counts">
              <span class="count"><strong>${p.open_count}</strong> open</span>
              <span class="count"><strong>${p.done_count}</strong> done</span>
              <span class="count"><strong>${p.task_count}</strong> total</span>
            </span>
          </a>
        </li>`).join('')}</ul>`;

  return layout({
    title: 'Dashboard',
    session,
    active: 'dashboard',
    body: `
      <div class="page-head">
        <h1>Your projects</h1>
      </div>
      ${errorList(errors)}
      <form method="post" action="/projects" class="inline-form card">
        ${csrfField(session)}
        <label class="sr-only" for="new-project">Project name</label>
        <input id="new-project" type="text" name="name" placeholder="New project name" value="${esc(values.name)}" maxlength="100" required>
        <button type="submit" class="btn">Create project</button>
      </form>
      <nav class="tabs" aria-label="Filter projects">
        ${tab('active', 'Active')}
        ${tab('archived', 'Archived')}
      </nav>
      ${list}`,
  });
}

const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };

function formatDue(dueDate, today) {
  if (!dueDate) return '';
  const [y, m, d] = dueDate.split('-').map(Number);
  const label = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  return { label, overdue: dueDate < today, isToday: dueDate === today };
}

function projectPage({ session, project, tasks, today, errors = [], values = {}, message = '' }) {
  const sorted = [...tasks].sort((a, b) =>
    a.done - b.done
    || PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]
    || (a.due_date || '9999-99-99').localeCompare(b.due_date || '9999-99-99')
    || a.id - b.id);

  const taskItems = sorted.map((t) => {
    const due = formatDue(t.due_date, today);
    let dueHtml = '';
    if (due) {
      const state = t.done ? '' : due.overdue ? 'overdue' : due.isToday ? 'today' : '';
      const prefix = state === 'overdue' ? 'Overdue · ' : state === 'today' ? 'Due today · ' : 'Due ';
      dueHtml = `<span class="due ${state}">${prefix}${esc(due.label)}</span>`;
    }
    return `
      <li class="task${t.done ? ' done' : ''}">
        <form method="post" action="/tasks/${t.id}/toggle" class="inline">
          ${csrfField(session)}
          <button type="submit" class="check" aria-label="${t.done ? 'Mark as not done' : 'Mark as done'}" title="${t.done ? 'Mark as not done' : 'Mark as done'}">${t.done ? '✓' : ''}</button>
        </form>
        <div class="task-body">
          <span class="task-title">${esc(t.title)}</span>
          <span class="task-meta">
            <span class="priority priority-${t.priority}">${esc(t.priority)}</span>
            ${dueHtml}
          </span>
        </div>
        <form method="post" action="/tasks/${t.id}/delete" class="inline" onsubmit="return confirm('Delete this task?')">
          ${csrfField(session)}
          <button type="submit" class="btn-icon" aria-label="Delete task" title="Delete task">✕</button>
        </form>
      </li>`;
  }).join('');

  const openCount = tasks.filter((t) => !t.done).length;

  return layout({
    title: project.name,
    session,
    active: 'dashboard',
    body: `
      <p class="breadcrumb"><a href="/dashboard${project.archived ? '?filter=archived' : ''}">← Projects</a></p>
      <div class="page-head">
        <h1>${esc(project.name)} ${project.archived ? '<span class="badge badge-muted">Archived</span>' : ''}</h1>
        <p class="muted">${openCount} open · ${tasks.length - openCount} done</p>
      </div>
      ${notice(message)}
      ${errorList(errors)}

      <details class="card project-settings">
        <summary>Project options</summary>
        <div class="project-options">
          <form method="post" action="/projects/${project.id}/rename" class="inline-form">
            ${csrfField(session)}
            <label class="sr-only" for="rename">Project name</label>
            <input id="rename" type="text" name="name" value="${esc(values.rename ?? project.name)}" maxlength="100" required>
            <button type="submit" class="btn btn-secondary">Rename</button>
          </form>
          <form method="post" action="/projects/${project.id}/${project.archived ? 'unarchive' : 'archive'}" class="inline">
            ${csrfField(session)}
            <button type="submit" class="btn btn-secondary">${project.archived ? 'Unarchive project' : 'Archive project'}</button>
          </form>
        </div>
      </details>

      <form method="post" action="/projects/${project.id}/tasks" class="task-form card">
        ${csrfField(session)}
        <label class="grow">Task
          <input type="text" name="title" placeholder="What needs to be done?" value="${esc(values.title)}" maxlength="200" required>
        </label>
        <label>Due date <span class="muted">(optional)</span>
          <input type="date" name="due_date" value="${esc(values.due_date)}">
        </label>
        <label>Priority
          <select name="priority">
            ${['low', 'medium', 'high'].map((p) => `<option value="${p}"${(values.priority || 'medium') === p ? ' selected' : ''}>${p[0].toUpperCase() + p.slice(1)}</option>`).join('')}
          </select>
        </label>
        <button type="submit" class="btn">Add task</button>
      </form>

      ${tasks.length === 0 ? '<p class="empty">No tasks yet. Add your first one above.</p>' : `<ul class="task-list card">${taskItems}</ul>`}`,
  });
}

function settingsPage({ session, timezones: allTimezones, values, errors = [], message = '' }) {
  const timezones = values.timezone && !allTimezones.includes(values.timezone)
    ? [values.timezone, ...allTimezones]
    : allTimezones;
  return layout({
    title: 'Settings',
    session,
    active: 'settings',
    body: `
      <div class="page-head"><h1>Settings</h1></div>
      <section class="card settings-card">
        ${notice(message)}
        ${errorList(errors)}
        <form method="post" action="/settings" class="stack">
          ${csrfField(session)}
          <label>Display name
            <input type="text" name="name" value="${esc(values.name)}" maxlength="100" autocomplete="name" required>
          </label>
          <label>Email
            <input type="email" value="${esc(session.user.email)}" disabled>
          </label>
          <label>Timezone
            <select name="timezone">
              ${timezones.map((tz) => `<option value="${esc(tz)}"${tz === values.timezone ? ' selected' : ''}>${esc(tz.replace(/_/g, ' '))}</option>`).join('')}
            </select>
            <small class="muted">Used to determine which tasks are due today or overdue.</small>
          </label>
          <button type="submit" class="btn">Save changes</button>
        </form>
      </section>`,
  });
}

function errorPage({ session, status, message }) {
  return layout({
    title: String(status),
    session,
    body: `
      <section class="card center error-page">
        <h1>${status}</h1>
        <p>${esc(message)}</p>
        <a class="btn" href="${session ? '/dashboard' : '/'}">Go home</a>
      </section>`,
  });
}

module.exports = {
  pricingPage,
  signupPage,
  loginPage,
  dashboardPage,
  projectPage,
  settingsPage,
  errorPage,
};
