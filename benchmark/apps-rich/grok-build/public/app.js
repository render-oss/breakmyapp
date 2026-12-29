const app = document.getElementById('app');

const state = {
  user: null,
  route: parseRoute(),
  error: '',
  dashboard: null,
  projectFilter: 'active',
  project: null,
  tasks: [],
  comments: [],
  taskDraft: { title: '', description: '', status: 'todo', priority: 'medium', tags: '', dueDate: '' },
  prefs: defaultPrefs(),
  modal: null,
  drawerTaskId: null,
  billing: 'monthly',
  dragTaskId: null,
};

function defaultPrefs() {
  return { view: 'list', q: '', status: '', priority: '', sort: 'newest' };
}

function parseRoute() {
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const projectMatch = path.match(/^\/projects\/(\d+)$/);
  if (projectMatch) return { name: 'project', id: Number(projectMatch[1]) };
  if (path === '/login') return { name: 'login' };
  if (path === '/signup') return { name: 'signup' };
  if (path === '/pricing') return { name: 'pricing' };
  if (path === '/settings') return { name: 'settings' };
  return { name: 'home' };
}

function navigate(path) {
  history.pushState({}, '', path);
  state.route = parseRoute();
  state.error = '';
  render();
  loadRoute();
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function initials(name) {
  return String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('');
}

function prefsKey(projectId) {
  return `sprintboard:project:${projectId}`;
}

function loadPrefs(projectId) {
  try {
    const raw = localStorage.getItem(prefsKey(projectId));
    if (!raw) return defaultPrefs();
    return { ...defaultPrefs(), ...JSON.parse(raw) };
  } catch {
    return defaultPrefs();
  }
}

function savePrefs() {
  if (state.route.name !== 'project') return;
  localStorage.setItem(prefsKey(state.route.id), JSON.stringify(state.prefs));
}

function isEditable(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function todayInUserZone() {
  const tz = state.user?.timezone || 'UTC';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function isOverdue(task) {
  return Boolean(task.dueDate && task.status !== 'done' && task.dueDate < todayInUserZone());
}

function statusLabel(status) {
  return { todo: 'Todo', in_progress: 'In Progress', done: 'Done' }[status] || status;
}

async function api(path, options = {}) {
  const opts = { credentials: 'same-origin', ...options };
  if (opts.body && !(opts.body instanceof FormData) && typeof opts.body !== 'string') {
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(path, opts);
  const type = res.headers.get('content-type') || '';
  const data = type.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const message = data && data.error ? data.error : 'Something went wrong.';
    const error = new Error(message);
    error.status = res.status;
    throw error;
  }
  return data;
}

function avatarHtml(user, large = false) {
  if (user?.avatarUrl) {
    return `<img class="avatar" src="${esc(user.avatarUrl)}" alt="${esc(user.displayName)} avatar" />`;
  }
  return `<span class="avatar-fallback">${esc(initials(user?.displayName))}</span>`;
}

function headerHtml() {
  const loggedIn = Boolean(state.user);
  return `
    <header class="topbar">
      <div class="topbar-inner">
        <a class="brand" href="${loggedIn ? '/' : '/pricing'}" data-link>
          <span class="brand-mark">S</span>
          Sprintboard
        </a>
        <nav class="nav">
          ${
            loggedIn
              ? `
            <a href="/" data-link class="${state.route.name === 'home' ? 'active' : ''}">Dashboard</a>
            <a href="/pricing" data-link class="${state.route.name === 'pricing' ? 'active' : ''}">Pricing</a>
            <a href="/settings" data-link class="${state.route.name === 'settings' ? 'active' : ''}">Settings</a>
            <span class="userchip">${avatarHtml(state.user)}<span>${esc(state.user.displayName)}</span></span>
            <button class="linkish" data-action="logout">Log out</button>
          `
              : `
            <a href="/pricing" data-link class="${state.route.name === 'pricing' ? 'active' : ''}">Pricing</a>
            <a href="/login" data-link class="${state.route.name === 'login' ? 'active' : ''}">Log in</a>
            <a href="/signup" data-link class="${state.route.name === 'signup' ? 'active' : ''}">Sign up</a>
          `
          }
        </nav>
      </div>
    </header>
  `;
}

function authPage(kind) {
  const signup = kind === 'signup';
  return `
    <div class="shell">
      ${headerHtml()}
      <div class="auth-wrap">
        <form class="auth-card" data-form="${signup ? 'signup' : 'login'}">
          <h1>${signup ? 'Create your account' : 'Welcome back'}</h1>
          <p class="muted">${signup ? 'Sign up to start tracking projects and tasks.' : 'Log in to your workspace.'}</p>
          ${state.error ? `<span class="error-text">${esc(state.error)}</span>` : ''}
          ${
            signup
              ? `<div class="field"><label for="fullName">Full name</label><input id="fullName" name="fullName" type="text" required autocomplete="name" /></div>`
              : ''
          }
          <div class="field"><label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="email" /></div>
          <div class="field"><label for="password">Password</label><input id="password" name="password" type="password" required minlength="8" autocomplete="${signup ? 'new-password' : 'current-password'}" /></div>
          <button class="btn" type="submit">${signup ? 'Sign up' : 'Log in'}</button>
          <p class="auth-links muted">
            ${
              signup
                ? `Already have an account? <a href="/login" data-link>Log in</a>`
                : `Need an account? <a href="/signup" data-link>Sign up</a>`
            }
            · <a href="/pricing" data-link>View pricing</a>
          </p>
        </form>
      </div>
    </div>
  `;
}

function pricingPage() {
  const annual = state.billing === 'annual';
  const plans = [
    { name: 'Starter', monthly: 9, annual: 90, blurb: 'For individuals organizing personal sprints.' },
    { name: 'Team', monthly: 29, annual: 290, blurb: 'For small teams running shared weekly work.', featured: true },
    { name: 'Enterprise', monthly: 99, annual: 990, blurb: 'For larger groups that need a dedicated workspace.' },
  ];
  return `
    <div class="shell">
      ${headerHtml()}
      <div class="pricing-wrap">
        <div class="page-head">
          <div>
            <h1>Pricing</h1>
            <p class="muted">Choose a plan and start from signup. Switch billing anytime on this page.</p>
          </div>
          <div class="plan-toggle segmented" role="group" aria-label="Billing period">
            <button type="button" data-action="billing" data-value="monthly" class="${annual ? '' : 'active'}">Monthly</button>
            <button type="button" data-action="billing" data-value="annual" class="${annual ? 'active' : ''}">Annual</button>
          </div>
        </div>
        <div class="plans">
          ${plans
            .map(
              (plan) => `
            <article class="plan ${plan.featured ? 'featured' : ''}">
              <h2>${plan.name}</h2>
              <p class="muted">${plan.blurb}</p>
              <div class="price">$${annual ? plan.annual : plan.monthly}<span class="muted" style="font-size:1rem">/${annual ? 'year' : 'month'}</span></div>
              <a class="btn" href="/signup" data-link>Get started</a>
            </article>
          `
            )
            .join('')}
        </div>
      </div>
    </div>
  `;
}

function dashboardPage() {
  const stats = state.dashboard?.stats || { activeProjects: 0, openTasks: 0, completedTasks: 0, overdueTasks: 0 };
  const projects = state.dashboard?.projects || [];
  return `
    <div class="shell">
      ${headerHtml()}
      <main class="page">
        <div class="page-head">
          <div>
            <h1>Dashboard</h1>
            <p class="muted">Overdue tasks use your saved timezone${state.user ? ` (${esc(state.user.timezone)})` : ''}.</p>
          </div>
          <button class="btn" data-action="open-project-modal">New project</button>
        </div>
        ${state.error ? `<span class="error-text">${esc(state.error)}</span>` : ''}
        <section class="stats">
          <article class="stat"><span class="muted">Active projects</span><strong>${stats.activeProjects}</strong></article>
          <article class="stat"><span class="muted">Open tasks</span><strong>${stats.openTasks}</strong></article>
          <article class="stat"><span class="muted">Completed tasks</span><strong>${stats.completedTasks}</strong></article>
          <article class="stat"><span class="muted">Overdue tasks</span><strong>${stats.overdueTasks}</strong></article>
        </section>
        <div class="toolbar">
          <div class="segmented">
            <button type="button" data-action="project-filter" data-value="active" class="${state.projectFilter === 'active' ? 'active' : ''}">Active</button>
            <button type="button" data-action="project-filter" data-value="archived" class="${state.projectFilter === 'archived' ? 'active' : ''}">Archived</button>
          </div>
        </div>
        ${
          projects.length
            ? `<div class="project-grid">${projects.map(projectCard).join('')}</div>`
            : `<div class="empty">No ${state.projectFilter} projects yet.</div>`
        }
      </main>
      ${modalHtml()}
    </div>
  `;
}

function projectCard(project) {
  return `
    <article class="project-card">
      <h3>${esc(project.name)}</h3>
      <p class="muted">${esc(project.description || 'No description')}</p>
      <div class="counts">
        <span>${project.openTasks} open</span>
        <span>${project.completedTasks} completed</span>
      </div>
      <div class="project-actions">
        <a class="btn" href="/projects/${project.id}" data-link>Open</a>
        <button class="btn secondary" data-action="edit-project" data-id="${project.id}">Edit</button>
        ${
          project.archived
            ? `<button class="btn secondary" data-action="restore-project" data-id="${project.id}">Restore</button>`
            : `<button class="btn secondary" data-action="archive-project" data-id="${project.id}">Archive</button>`
        }
        <button class="btn danger" data-action="confirm-delete-project" data-id="${project.id}" data-name="${esc(project.name)}">Delete</button>
      </div>
    </article>
  `;
}

function visibleTasks() {
  const q = state.prefs.q.trim().toLowerCase();
  let tasks = [...state.tasks];
  if (q) {
    tasks = tasks.filter((task) =>
      [task.title, task.description, task.tags].some((value) => String(value || '').toLowerCase().includes(q))
    );
  }
  if (state.prefs.status) tasks = tasks.filter((task) => task.status === state.prefs.status);
  if (state.prefs.priority) tasks = tasks.filter((task) => task.priority === state.prefs.priority);

  const priorityRank = { high: 0, medium: 1, low: 2 };
  if (state.prefs.sort === 'due') {
    tasks.sort((a, b) => {
      if (!a.dueDate && !b.dueDate) return 0;
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate.localeCompare(b.dueDate);
    });
  } else if (state.prefs.sort === 'priority') {
    tasks.sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority]);
  } else {
    tasks.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  return tasks;
}

function taskCard(task, { draggable = false } = {}) {
  const tags = task.tags
    ? task.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)
        .map((tag) => `<span class="pill">${esc(tag)}</span>`)
        .join('')
    : '';
  return `
    <article class="task-card" data-action="open-task" data-id="${task.id}" ${draggable ? `draggable="true" data-drag-id="${task.id}"` : ''}>
      <h3>${esc(task.title)}</h3>
      <div class="task-meta">
        <span class="pill ${esc(task.status)}">${esc(statusLabel(task.status))}</span>
        <span class="pill ${esc(task.priority)}">${esc(task.priority)}</span>
        ${task.dueDate ? `<span class="${isOverdue(task) ? 'pill overdue' : ''}">Due ${esc(task.dueDate)}</span>` : ''}
        <span>${task.commentCount} comment${task.commentCount === 1 ? '' : 's'}</span>
        ${tags}
      </div>
    </article>
  `;
}

function projectPage() {
  const project = state.project;
  if (!project) {
    return `
      <div class="shell">
        ${headerHtml()}
        <main class="page"><p class="muted">Loading project…</p></main>
      </div>
    `;
  }
  const readOnly = project.archived;
  const tasks = visibleTasks();
  return `
    <div class="shell">
      ${headerHtml()}
      <main class="page">
        <div class="page-head">
          <div>
            <p><a href="/" data-link>Back to dashboard</a></p>
            <h1>${esc(project.name)}</h1>
            <p class="muted">${esc(project.description || 'No description')}</p>
          </div>
          <div class="project-actions">
            <button class="btn secondary" data-action="export-csv">Export CSV</button>
            ${readOnly ? `<button class="btn" data-action="restore-project" data-id="${project.id}">Restore</button>` : ''}
          </div>
        </div>
        ${readOnly ? `<div class="banner warn">This project is archived and read-only until restored.</div>` : ''}
        ${state.error ? `<span class="error-text">${esc(state.error)}</span>` : ''}
        <div class="toolbar">
          <div class="segmented">
            <button type="button" data-action="set-view" data-value="list" class="${state.prefs.view === 'list' ? 'active' : ''}">List</button>
            <button type="button" data-action="set-view" data-value="board" class="${state.prefs.view === 'board' ? 'active' : ''}">Board</button>
          </div>
        </div>
        <div class="filters">
          <input id="task-search" type="text" placeholder="Search title, description, or tag" value="${esc(state.prefs.q)}" data-pref="q" />
          <select data-pref="status">
            <option value="">All statuses</option>
            <option value="todo" ${state.prefs.status === 'todo' ? 'selected' : ''}>Todo</option>
            <option value="in_progress" ${state.prefs.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
            <option value="done" ${state.prefs.status === 'done' ? 'selected' : ''}>Done</option>
          </select>
          <select data-pref="priority">
            <option value="">All priorities</option>
            <option value="low" ${state.prefs.priority === 'low' ? 'selected' : ''}>Low</option>
            <option value="medium" ${state.prefs.priority === 'medium' ? 'selected' : ''}>Medium</option>
            <option value="high" ${state.prefs.priority === 'high' ? 'selected' : ''}>High</option>
          </select>
          <select data-pref="sort">
            <option value="newest" ${state.prefs.sort === 'newest' ? 'selected' : ''}>Newest</option>
            <option value="due" ${state.prefs.sort === 'due' ? 'selected' : ''}>Due date</option>
            <option value="priority" ${state.prefs.sort === 'priority' ? 'selected' : ''}>Priority</option>
          </select>
        </div>
        ${
          readOnly
            ? ''
            : `
          <form class="new-task card" data-form="create-task">
            <div class="field"><label for="new-task-title">Title</label><input id="new-task-title" name="title" type="text" value="${esc(state.taskDraft.title)}" required /></div>
            <div class="field"><label for="new-task-priority">Priority</label>
              <select id="new-task-priority" name="priority">
                <option value="low" ${state.taskDraft.priority === 'low' ? 'selected' : ''}>Low</option>
                <option value="medium" ${state.taskDraft.priority === 'medium' ? 'selected' : ''}>Medium</option>
                <option value="high" ${state.taskDraft.priority === 'high' ? 'selected' : ''}>High</option>
              </select>
            </div>
            <div class="field"><label for="new-task-status">Status</label>
              <select id="new-task-status" name="status">
                <option value="todo" ${state.taskDraft.status === 'todo' ? 'selected' : ''}>Todo</option>
                <option value="in_progress" ${state.taskDraft.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
                <option value="done" ${state.taskDraft.status === 'done' ? 'selected' : ''}>Done</option>
              </select>
            </div>
            <div class="field"><label for="new-task-due">Due date</label><input id="new-task-due" name="dueDate" type="text" value="${esc(state.taskDraft.dueDate)}" placeholder="YYYY-MM-DD" /></div>
            <button class="btn" type="submit">Add task</button>
            <div class="field" style="grid-column:1/-1"><label for="new-task-description">Description</label><textarea id="new-task-description" name="description">${esc(state.taskDraft.description)}</textarea></div>
            <div class="field" style="grid-column:1/-1"><label for="new-task-tags">Tags</label><input id="new-task-tags" name="tags" type="text" value="${esc(state.taskDraft.tags)}" placeholder="design, api, urgent" /></div>
          </form>
        `
        }
        ${
          state.prefs.view === 'board'
            ? boardHtml(tasks, readOnly)
            : tasks.length
              ? `<div class="task-list">${tasks.map((task) => taskCard(task)).join('')}</div>`
              : `<div class="empty">No tasks match the current filters.</div>`
        }
      </main>
      ${drawerHtml()}
      ${modalHtml()}
    </div>
  `;
}

function boardHtml(tasks, readOnly) {
  const columns = [
    ['todo', 'Todo'],
    ['in_progress', 'In Progress'],
    ['done', 'Done'],
  ];
  return `
    <div class="board">
      ${columns
        .map(([status, label]) => {
          const columnTasks = tasks.filter((task) => task.status === status);
          return `
            <section class="column" data-drop-status="${status}">
              <h2>${label}</h2>
              ${
                columnTasks.length
                  ? columnTasks.map((task) => taskCard(task, { draggable: !readOnly })).join('')
                  : `<p class="muted">No tasks</p>`
              }
            </section>
          `;
        })
        .join('')}
    </div>
  `;
}

function settingsPage() {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];
  return `
    <div class="shell">
      ${headerHtml()}
      <main class="page">
        <h1>Settings</h1>
        <p class="muted">Update your display name, timezone, and avatar.</p>
        ${state.error ? `<span class="error-text">${esc(state.error)}</span>` : ''}
        <section class="card">
          <div class="settings-avatar">
            ${avatarHtml(state.user, true)}
            <form data-form="avatar">
              <label for="avatar">Profile avatar (PNG or JPEG, up to 2 MB)</label>
              <input id="avatar" name="avatar" type="file" accept="image/png,image/jpeg" />
              <p class="hint">Other file types are rejected.</p>
              <button class="btn" type="submit">Upload avatar</button>
            </form>
          </div>
          <form data-form="settings">
            <div class="field">
              <label for="displayName">Display name</label>
              <input id="displayName" name="displayName" type="text" value="${esc(state.user.displayName)}" required />
            </div>
            <div class="field">
              <label for="timezone">IANA timezone</label>
              <select id="timezone" name="timezone">
                ${zones
                  .map((zone) => `<option value="${esc(zone)}" ${zone === state.user.timezone ? 'selected' : ''}>${esc(zone)}</option>`)
                  .join('')}
              </select>
            </div>
            <button class="btn" type="submit">Save settings</button>
          </form>
        </section>
      </main>
    </div>
  `;
}

function modalHtml() {
  const modal = state.modal;
  if (!modal) return '';
  if (modal.type === 'project') {
    const editing = Boolean(modal.project);
    return `
      <div class="overlay center" data-action="close-overlay">
        <div class="modal" role="dialog" aria-modal="true">
          <h2>${editing ? 'Edit project' : 'New project'}</h2>
          ${state.error ? `<span class="error-text">${esc(state.error)}</span>` : ''}
          <form data-form="project">
            <div class="field"><label for="project-name">Name</label><input id="project-name" name="name" type="text" value="${esc(modal.project?.name || '')}" required /></div>
            <div class="field"><label for="project-description">Description</label><textarea id="project-description" name="description">${esc(modal.project?.description || '')}</textarea></div>
            <div class="modal-actions">
              <button class="btn" type="submit">${editing ? 'Save' : 'Create'}</button>
              <button class="btn secondary" type="button" data-action="close-modal">Cancel</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }
  if (modal.type === 'delete-project') {
    return `
      <div class="overlay center" data-action="close-overlay">
        <div class="modal" role="dialog" aria-modal="true">
          <h2>Delete project?</h2>
          <p>Permanently delete <strong>${esc(modal.name)}</strong> and its tasks? This cannot be undone.</p>
          <div class="modal-actions">
            <button class="btn danger" data-action="delete-project" data-id="${modal.id}">Delete permanently</button>
            <button class="btn secondary" data-action="close-modal">Cancel</button>
          </div>
        </div>
      </div>
    `;
  }
  if (modal.type === 'edit-task') {
    const task = modal.task;
    return `
      <div class="overlay center" data-action="close-overlay">
        <div class="modal" role="dialog" aria-modal="true">
          <h2>Edit task</h2>
          ${state.error ? `<span class="error-text">${esc(state.error)}</span>` : ''}
          <form data-form="edit-task">
            <input type="hidden" name="id" value="${task.id}" />
            <div class="field"><label for="edit-title">Title</label><input id="edit-title" name="title" type="text" value="${esc(task.title)}" required /></div>
            <div class="field"><label for="edit-description">Description</label><textarea id="edit-description" name="description">${esc(task.description)}</textarea></div>
            <div class="field"><label for="edit-status">Status</label>
              <select id="edit-status" name="status">
                <option value="todo" ${task.status === 'todo' ? 'selected' : ''}>Todo</option>
                <option value="in_progress" ${task.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
                <option value="done" ${task.status === 'done' ? 'selected' : ''}>Done</option>
              </select>
            </div>
            <div class="field"><label for="edit-priority">Priority</label>
              <select id="edit-priority" name="priority">
                <option value="low" ${task.priority === 'low' ? 'selected' : ''}>Low</option>
                <option value="medium" ${task.priority === 'medium' ? 'selected' : ''}>Medium</option>
                <option value="high" ${task.priority === 'high' ? 'selected' : ''}>High</option>
              </select>
            </div>
            <div class="field"><label for="edit-tags">Tags</label><input id="edit-tags" name="tags" type="text" value="${esc(task.tags)}" /></div>
            <div class="field"><label for="edit-due">Due date</label><input id="edit-due" name="dueDate" type="text" value="${esc(task.dueDate || '')}" placeholder="YYYY-MM-DD" /></div>
            <div class="modal-actions">
              <button class="btn" type="submit">Save task</button>
              <button class="btn secondary" type="button" data-action="close-modal">Cancel</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }
  if (modal.type === 'delete-task') {
    return `
      <div class="overlay center" data-action="close-overlay">
        <div class="modal" role="dialog" aria-modal="true">
          <h2>Delete task?</h2>
          <p>Delete <strong>${esc(modal.title)}</strong>?</p>
          <div class="modal-actions">
            <button class="btn danger" data-action="delete-task" data-id="${modal.id}">Delete</button>
            <button class="btn secondary" data-action="close-modal">Cancel</button>
          </div>
        </div>
      </div>
    `;
  }
  return '';
}

function drawerHtml() {
  if (!state.drawerTaskId) return '';
  const task = state.tasks.find((item) => item.id === state.drawerTaskId);
  if (!task) return '';
  const readOnly = state.project?.archived;
  return `
    <div class="overlay" data-action="close-overlay">
      <aside class="drawer" role="dialog" aria-modal="true">
        <div class="page-head">
          <h2>${esc(task.title)}</h2>
          <button class="btn secondary" data-action="close-drawer">Close</button>
        </div>
        <p>${esc(task.description || 'No description')}</p>
        <div class="task-meta">
          <span class="pill ${esc(task.status)}">${esc(statusLabel(task.status))}</span>
          <span class="pill ${esc(task.priority)}">${esc(task.priority)}</span>
          ${task.dueDate ? `<span>Due ${esc(task.dueDate)}</span>` : ''}
          <span>${task.commentCount} comment${task.commentCount === 1 ? '' : 's'}</span>
        </div>
        ${
          readOnly
            ? ''
            : `<div class="project-actions" style="margin:16px 0">
                <button class="btn secondary" data-action="edit-task" data-id="${task.id}">Edit</button>
                <button class="btn danger" data-action="confirm-delete-task" data-id="${task.id}" data-title="${esc(task.title)}">Delete</button>
              </div>`
        }
        <h3>Comments</h3>
        ${
          state.comments.length
            ? state.comments
                .map(
                  (comment) => `
              <div class="comment">
                <div class="comment-row">
                  <span>${esc(comment.body)}</span>
                  ${readOnly ? '' : `<button class="btn secondary" data-action="delete-comment" data-id="${comment.id}">Delete</button>`}
                </div>
                <div class="hint">${esc(new Date(comment.createdAt).toLocaleString())}</div>
              </div>
            `
                )
                .join('')
            : `<p class="muted">No comments yet.</p>`
        }
        ${
          readOnly
            ? ''
            : `<form data-form="comment" style="margin-top:12px">
                <div class="field"><label for="comment-body">Add a comment</label><textarea id="comment-body" name="body" required></textarea></div>
                <button class="btn" type="submit">Add comment</button>
              </form>`
        }
      </aside>
    </div>
  `;
}

function render() {
  const route = state.route;
  if (!state.user && !['login', 'signup', 'pricing'].includes(route.name)) {
    if (route.name !== 'login') {
      history.replaceState({}, '', '/login');
      state.route = { name: 'login' };
    }
    app.innerHTML = authPage('login');
    return;
  }
  if (state.user && (route.name === 'login' || route.name === 'signup')) {
    history.replaceState({}, '', '/');
    state.route = { name: 'home' };
  }

  if (state.route.name === 'login') app.innerHTML = authPage('login');
  else if (state.route.name === 'signup') app.innerHTML = authPage('signup');
  else if (state.route.name === 'pricing') app.innerHTML = pricingPage();
  else if (state.route.name === 'settings') app.innerHTML = settingsPage();
  else if (state.route.name === 'project') app.innerHTML = projectPage();
  else app.innerHTML = dashboardPage();

  bindBoardDnD();
}

async function loadRoute() {
  try {
    if (!state.user) {
      render();
      return;
    }
    if (state.route.name === 'home') {
      state.dashboard = await api(`/api/dashboard?status=${state.projectFilter}`);
    } else if (state.route.name === 'project') {
      state.prefs = loadPrefs(state.route.id);
      const data = await api(`/api/projects/${state.route.id}/tasks`);
      state.project = data.project;
      state.tasks = data.tasks;
      if (state.drawerTaskId) await loadComments(state.drawerTaskId);
    } else if (state.route.name === 'settings') {
      const me = await api('/api/me');
      state.user = me.user;
    }
    render();
  } catch (error) {
    if (error.status === 401) {
      state.user = null;
      navigate('/login');
      return;
    }
    state.error = error.message;
    render();
  }
}

async function loadComments(taskId) {
  const data = await api(`/api/tasks/${taskId}`);
  state.comments = data.comments;
  const index = state.tasks.findIndex((task) => task.id === taskId);
  if (index >= 0) state.tasks[index] = data.task;
}

function closeOverlays() {
  state.modal = null;
  state.drawerTaskId = null;
  state.comments = [];
  state.error = '';
  render();
}

async function moveTaskToStatus(taskId, status) {
  if (!taskId || !status) return;
  try {
    await api(`/api/tasks/${taskId}`, { method: 'PATCH', body: { status } });
    await loadRoute();
  } catch (error) {
    state.error = error.message;
    render();
  }
}

function bindBoardDnD() {
  const board = document.querySelector('.board');
  if (!board || state.project?.archived) return;

  board.querySelectorAll('[data-drag-id]').forEach((card) => {
    card.addEventListener('dragstart', (event) => {
      state.dragTaskId = Number(card.dataset.dragId);
      card.classList.add('dragging');
      event.dataTransfer.setData('text/plain', card.dataset.dragId);
      event.dataTransfer.effectAllowed = 'move';
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      state.dragTaskId = null;
      board.querySelectorAll('.column').forEach((column) => column.classList.remove('drop-target'));
    });

    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let dragging = false;

    card.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse') return;
      pointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      dragging = false;
    });

    card.addEventListener('pointermove', (event) => {
      if (pointerId !== event.pointerId) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < 8) return;
      dragging = true;
      card.classList.add('dragging');
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.column');
      board.querySelectorAll('.column').forEach((column) => {
        column.classList.toggle('drop-target', column === target);
      });
    });

    card.addEventListener('pointerup', async (event) => {
      if (pointerId !== event.pointerId) return;
      pointerId = null;
      card.classList.remove('dragging');
      board.querySelectorAll('.column').forEach((column) => column.classList.remove('drop-target'));
      if (!dragging) return;
      event.preventDefault();
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.column');
      if (target) await moveTaskToStatus(Number(card.dataset.dragId), target.dataset.dropStatus);
    });
  });

  board.querySelectorAll('.column').forEach((column) => {
    column.addEventListener('dragover', (event) => {
      event.preventDefault();
      column.classList.add('drop-target');
    });
    column.addEventListener('dragleave', () => column.classList.remove('drop-target'));
    column.addEventListener('drop', async (event) => {
      event.preventDefault();
      column.classList.remove('drop-target');
      const taskId = Number(event.dataTransfer.getData('text/plain') || state.dragTaskId);
      await moveTaskToStatus(taskId, column.dataset.dropStatus);
    });
  });
}

app.addEventListener('click', async (event) => {
  const link = event.target.closest('[data-link]');
  if (link) {
    event.preventDefault();
    navigate(link.getAttribute('href'));
    return;
  }

  const actionEl = event.target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;

  if (action === 'close-overlay' && event.target !== actionEl) return;
  if (action === 'open-task' && event.target.closest('button, a, input, select, textarea')) return;

  try {
    if (action === 'logout') {
      await api('/api/logout', { method: 'POST' });
      state.user = null;
      navigate('/login');
    } else if (action === 'billing') {
      state.billing = actionEl.dataset.value;
      render();
    } else if (action === 'project-filter') {
      state.projectFilter = actionEl.dataset.value;
      await loadRoute();
    } else if (action === 'open-project-modal') {
      state.modal = { type: 'project' };
      state.error = '';
      render();
    } else if (action === 'edit-project') {
      const project = (state.dashboard?.projects || []).find((item) => item.id === Number(actionEl.dataset.id));
      state.modal = { type: 'project', project };
      render();
    } else if (action === 'archive-project') {
      await api(`/api/projects/${actionEl.dataset.id}/archive`, { method: 'POST' });
      await loadRoute();
    } else if (action === 'restore-project') {
      await api(`/api/projects/${actionEl.dataset.id}/restore`, { method: 'POST' });
      if (state.route.name === 'project') await loadRoute();
      else {
        state.projectFilter = 'active';
        await loadRoute();
      }
    } else if (action === 'confirm-delete-project') {
      state.modal = { type: 'delete-project', id: Number(actionEl.dataset.id), name: actionEl.dataset.name };
      render();
    } else if (action === 'delete-project') {
      await api(`/api/projects/${actionEl.dataset.id}`, { method: 'DELETE' });
      state.modal = null;
      if (state.route.name === 'project') navigate('/');
      else await loadRoute();
    } else if (action === 'close-modal' || action === 'close-overlay') {
      closeOverlays();
    } else if (action === 'close-drawer') {
      state.drawerTaskId = null;
      state.comments = [];
      render();
    } else if (action === 'set-view') {
      state.prefs.view = actionEl.dataset.value;
      savePrefs();
      render();
    } else if (action === 'open-task') {
      state.drawerTaskId = Number(actionEl.dataset.id);
      await loadComments(state.drawerTaskId);
      render();
    } else if (action === 'edit-task') {
      const task = state.tasks.find((item) => item.id === Number(actionEl.dataset.id));
      state.modal = { type: 'edit-task', task };
      render();
    } else if (action === 'confirm-delete-task') {
      state.modal = { type: 'delete-task', id: Number(actionEl.dataset.id), title: actionEl.dataset.title };
      render();
    } else if (action === 'delete-task') {
      await api(`/api/tasks/${actionEl.dataset.id}`, { method: 'DELETE' });
      state.modal = null;
      state.drawerTaskId = null;
      await loadRoute();
    } else if (action === 'delete-comment') {
      await api(`/api/comments/${actionEl.dataset.id}`, { method: 'DELETE' });
      await loadComments(state.drawerTaskId);
      render();
    } else if (action === 'export-csv') {
      const res = await fetch(`/api/projects/${state.project.id}/export`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error('Could not export tasks.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${state.project.name.replace(/[^\w.-]+/g, '_')}-tasks.csv`;
      a.click();
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    state.error = error.message;
    render();
  }
});

app.addEventListener('input', (event) => {
  const pref = event.target.dataset.pref;
  if (pref) {
    state.prefs[pref] = event.target.value;
    savePrefs();
    if (pref === 'q') render();
    const search = document.getElementById('task-search');
    if (pref === 'q' && search) {
      search.focus();
      search.setSelectionRange(search.value.length, search.value.length);
    }
    return;
  }
  const form = event.target.closest('form[data-form="create-task"]');
  if (!form) return;
  state.taskDraft = {
    title: form.title.value,
    description: form.description.value,
    status: form.status.value,
    priority: form.priority.value,
    tags: form.tags.value,
    dueDate: form.dueDate.value,
  };
});

app.addEventListener('change', (event) => {
  const pref = event.target.dataset.pref;
  if (pref) {
    state.prefs[pref] = event.target.value;
    savePrefs();
    render();
    return;
  }
  const form = event.target.closest('form[data-form="create-task"]');
  if (!form) return;
  state.taskDraft = {
    title: form.title.value,
    description: form.description.value,
    status: form.status.value,
    priority: form.priority.value,
    tags: form.tags.value,
    dueDate: form.dueDate.value,
  };
});

app.addEventListener('submit', async (event) => {
  const form = event.target.closest('form');
  if (!form) return;
  event.preventDefault();
  const kind = form.dataset.form;
  const data = Object.fromEntries(new FormData(form).entries());
  state.error = '';

  try {
    if (kind === 'signup') {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const result = await api('/api/signup', { method: 'POST', body: { ...data, timezone } });
      state.user = result.user;
      navigate('/');
    } else if (kind === 'login') {
      const result = await api('/api/login', { method: 'POST', body: data });
      state.user = result.user;
      navigate('/');
    } else if (kind === 'project') {
      if (state.modal?.project) {
        await api(`/api/projects/${state.modal.project.id}`, { method: 'PATCH', body: data });
      } else {
        await api('/api/projects', { method: 'POST', body: data });
      }
      state.modal = null;
      await loadRoute();
    } else if (kind === 'create-task') {
      state.taskDraft = {
        title: data.title || '',
        description: data.description || '',
        status: data.status || 'todo',
        priority: data.priority || 'medium',
        tags: data.tags || '',
        dueDate: data.dueDate || '',
      };
      await api(`/api/projects/${state.project.id}/tasks`, { method: 'POST', body: data });
      state.taskDraft = { title: '', description: '', status: 'todo', priority: 'medium', tags: '', dueDate: '' };
      await loadRoute();
    } else if (kind === 'edit-task') {
      await api(`/api/tasks/${data.id}`, { method: 'PATCH', body: data });
      state.modal = null;
      await loadRoute();
    } else if (kind === 'comment') {
      await api(`/api/tasks/${state.drawerTaskId}/comments`, { method: 'POST', body: data });
      await loadComments(state.drawerTaskId);
      render();
    } else if (kind === 'settings') {
      const result = await api('/api/settings', { method: 'PATCH', body: data });
      state.user = result.user;
      render();
    } else if (kind === 'avatar') {
      const file = form.avatar.files[0];
      if (!file) {
        state.error = 'Choose a PNG or JPEG image to upload.';
        render();
        return;
      }
      if (file.size > 2 * 1024 * 1024) {
        state.error = 'Avatar must be 2 MB or smaller.';
        render();
        return;
      }
      if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
        state.error = 'Avatar must be a PNG or JPEG image.';
        render();
        return;
      }
      const body = new FormData();
      body.append('avatar', file);
      const result = await api('/api/settings/avatar', { method: 'POST', body });
      state.user = result.user;
      render();
    }
  } catch (error) {
    state.error = error.message;
    render();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (state.modal || state.drawerTaskId)) {
    event.preventDefault();
    closeOverlays();
    return;
  }
  if (state.route.name !== 'project' || state.modal || state.drawerTaskId) return;
  if (isEditable(document.activeElement)) return;
  if (event.key === '/') {
    const search = document.getElementById('task-search');
    if (search) {
      event.preventDefault();
      search.focus();
    }
  }
  if (event.key === 'n' || event.key === 'N') {
    const title = document.getElementById('new-task-title');
    if (title) {
      event.preventDefault();
      title.focus();
    }
  }
});

window.addEventListener('popstate', () => {
  state.route = parseRoute();
  state.modal = null;
  state.drawerTaskId = null;
  render();
  loadRoute();
});

async function boot() {
  try {
    const me = await api('/api/me');
    state.user = me.user;
  } catch {
    state.user = null;
  }
  render();
  await loadRoute();
}

boot();
