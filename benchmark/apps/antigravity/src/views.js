const COMMON_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Toronto',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Amsterdam',
  'Europe/Stockholm',
  'Europe/Warsaw',
  'Europe/Athens',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Bangkok',
  'Asia/Singapore',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
  'Pacific/Auckland'
];

function getSupportedTimezones() {
  try {
    if (typeof Intl.supportedValuesOf === 'function') {
      const supported = Intl.supportedValuesOf('timeZone');
      const set = new Set(['UTC', ...supported]);
      return Array.from(set);
    }
  } catch {
    // fallback below
  }
  return COMMON_TIMEZONES;
}

const VALID_TIMEZONES = new Set(getSupportedTimezones());

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDueDate(dueDate) {
  if (!dueDate) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
  if (!match) return dueDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(date);
}

function formatCurrentTimeInTimezone(timezone) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone
    }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC'
    }).format(new Date());
  }
}

function formatTaskCount(total, done) {
  const t = Number(total) || 0;
  const d = Number(done) || 0;
  const label = t === 1 ? '1 task' : `${t} tasks`;
  if (t === 0) return label;
  return `${label} · ${d} done`;
}

function renderLayout({ title, user, activeNav = '', content }) {
  const navLinks = user
    ? `
      <a href="/dashboard" class="nav-link${activeNav === 'dashboard' ? ' is-active' : ''}">Dashboard</a>
      <a href="/pricing" class="nav-link${activeNav === 'pricing' ? ' is-active' : ''}">Pricing</a>
      <a href="/settings" class="nav-link${activeNav === 'settings' ? ' is-active' : ''}">Settings</a>
      <div class="nav-user">
        <span class="nav-user-name">${escapeHtml(user.name)}</span>
        <form method="POST" action="/logout" class="inline-form">
          <button type="submit" class="btn btn-ghost btn-sm">Log out</button>
        </form>
      </div>
    `
    : `
      <a href="/pricing" class="nav-link${activeNav === 'pricing' ? ' is-active' : ''}">Pricing</a>
      <a href="/login" class="nav-link${activeNav === 'login' ? ' is-active' : ''}">Log in</a>
      <a href="/signup" class="btn btn-primary btn-sm">Sign up</a>
    `;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} — Taskline</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header class="site-header">
    <div class="container header-inner">
      <a href="${user ? '/dashboard' : '/'}" class="brand" aria-label="Taskline home">
        <svg class="brand-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#4F46E5"/>
          <path d="M7.5 12.25L10.5 15.25L16.5 8.75" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <span>Taskline</span>
      </a>
      <button type="button" class="nav-toggle" aria-expanded="false" aria-controls="primary-nav" aria-label="Toggle navigation menu" data-nav-toggle>
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M3 5H17M3 10H17M3 15H17" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
        </svg>
      </button>
      <nav id="primary-nav" class="site-nav" data-nav-menu>
        ${navLinks}
      </nav>
    </div>
  </header>
  <main class="main-content">
    ${content}
  </main>
  <script src="/app.js" defer></script>
</body>
</html>`;
}

function renderHome({ user }) {
  const content = `
    <section class="hero">
      <div class="container hero-inner">
        <h1 class="hero-title">Keep your team's projects and tasks on track.</h1>
        <p class="hero-subtitle">
          Organize active and archived projects, set priorities and due dates, and check off completed work in one simple workspace.
        </p>
        <div class="hero-actions">
          <a href="/signup" class="btn btn-primary btn-lg">Get started free</a>
          <a href="/pricing" class="btn btn-secondary btn-lg">View pricing</a>
        </div>
      </div>
    </section>
  `;
  return renderLayout({ title: 'Team Task Tracker', user, activeNav: '', content });
}

function renderPricing({ user }) {
  const plans = [
    {
      name: 'Starter',
      price: '$0',
      cadence: 'per month',
      description: 'For individuals and small teams getting started.',
      featured: false,
      cta: 'Start for free',
      features: [
        'Up to 3 active projects',
        'Task priorities and due dates',
        'Project archiving',
        'Desktop and mobile web access'
      ]
    },
    {
      name: 'Team',
      price: '$12',
      cadence: 'per user / month',
      description: 'For growing teams tracking projects every day.',
      featured: true,
      cta: 'Get started with Team',
      features: [
        'Unlimited active and archived projects',
        'Unlimited tasks with due dates and priorities',
        'Per-user timezone settings',
        'Priority email support'
      ]
    },
    {
      name: 'Business',
      price: '$29',
      cadence: 'per user / month',
      description: 'For larger organizations managing multiple teams.',
      featured: false,
      cta: 'Get started with Business',
      features: [
        'Everything in Team',
        'Dedicated onboarding support',
        '99.9% uptime SLA',
        'Custom billing options'
      ]
    }
  ];

  const cardsHtml = plans
    .map(
      (plan) => `
      <article class="card pricing-card${plan.featured ? ' pricing-card-featured' : ''}">
        <div class="pricing-header">
          <div class="pricing-title-row">
            <h2>${escapeHtml(plan.name)}</h2>
            ${plan.featured ? '<span class="badge badge-accent">Popular</span>' : ''}
          </div>
          <p class="muted">${escapeHtml(plan.description)}</p>
        </div>
        <div class="pricing-price">
          <span class="price-amount">${escapeHtml(plan.price)}</span>
          <span class="price-cadence">${escapeHtml(plan.cadence)}</span>
        </div>
        <ul class="pricing-features">
          ${plan.features.map((f) => `<li>${escapeHtml(f)}</li>`).join('')}
        </ul>
        <a href="/signup" class="btn ${plan.featured ? 'btn-primary' : 'btn-secondary'} btn-block">${escapeHtml(plan.cta)}</a>
      </article>
    `
    )
    .join('');

  const content = `
    <section class="container page-section">
      <div class="page-header text-center">
        <h1>Simple, transparent pricing</h1>
        <p class="muted">Choose the plan that fits your team. Create your account in seconds.</p>
      </div>
      <div class="pricing-grid">
        ${cardsHtml}
      </div>
    </section>
  `;

  return renderLayout({ title: 'Pricing', user, activeNav: 'pricing', content });
}

function renderSignup({ user, error = '', values = {} }) {
  const content = `
    <section class="container auth-section">
      <div class="card auth-card">
        <div class="auth-header">
          <h1>Create your account</h1>
          <p class="muted">Start organizing your team's projects and tasks.</p>
        </div>
        ${error ? `<div class="alert alert-error" role="alert">${escapeHtml(error)}</div>` : ''}
        <form method="POST" action="/signup" class="stack-form">
          <div class="form-group">
            <label for="signup-name">Name</label>
            <input
              id="signup-name"
              name="name"
              type="text"
              required
              maxlength="100"
              autocomplete="name"
              placeholder="Alex Morgan"
              value="${escapeHtml(values.name || '')}"
            >
          </div>
          <div class="form-group">
            <label for="signup-email">Email</label>
            <input
              id="signup-email"
              name="email"
              type="email"
              required
              maxlength="255"
              autocomplete="email"
              placeholder="alex@company.com"
              value="${escapeHtml(values.email || '')}"
            >
          </div>
          <div class="form-group">
            <label for="signup-password">Password</label>
            <input
              id="signup-password"
              name="password"
              type="password"
              required
              minlength="6"
              autocomplete="new-password"
              placeholder="At least 6 characters"
            >
          </div>
          <button type="submit" class="btn btn-primary btn-block">Sign up</button>
        </form>
        <p class="auth-footer muted">
          Already have an account? <a href="/login">Log in</a>
        </p>
      </div>
    </section>
  `;
  return renderLayout({ title: 'Sign up', user, activeNav: 'signup', content });
}

function renderLogin({ user, error = '', values = {} }) {
  const content = `
    <section class="container auth-section">
      <div class="card auth-card">
        <div class="auth-header">
          <h1>Log in to Taskline</h1>
          <p class="muted">Welcome back. Enter your credentials to continue.</p>
        </div>
        ${error ? `<div class="alert alert-error" role="alert">${escapeHtml(error)}</div>` : ''}
        <form method="POST" action="/login" class="stack-form">
          <div class="form-group">
            <label for="login-email">Email</label>
            <input
              id="login-email"
              name="email"
              type="email"
              required
              autocomplete="email"
              placeholder="alex@company.com"
              value="${escapeHtml(values.email || '')}"
            >
          </div>
          <div class="form-group">
            <label for="login-password">Password</label>
            <input
              id="login-password"
              name="password"
              type="password"
              required
              autocomplete="current-password"
              placeholder="Your password"
            >
          </div>
          <button type="submit" class="btn btn-primary btn-block">Log in</button>
        </form>
        <p class="auth-footer muted">
          New to Taskline? <a href="/signup">Create an account</a>
        </p>
      </div>
    </section>
  `;
  return renderLayout({ title: 'Log in', user, activeNav: 'login', content });
}

function renderDashboard({ user, projects, counts, status, error = '' }) {
  const isArchivedView = status === 'archived';

  const projectItems = projects
    .map(
      (project) => `
      <article class="card project-card" data-project-card="${project.id}">
        <div class="project-card-main">
          <div class="project-title-block">
            <a href="/projects/${project.id}" class="project-link">
              <h2 class="project-name">${escapeHtml(project.name)}</h2>
            </a>
            <div class="project-meta">
              <span class="task-count-pill">${escapeHtml(formatTaskCount(project.total_tasks, project.done_tasks))}</span>
              ${project.archived ? '<span class="badge badge-neutral">Archived</span>' : ''}
            </div>
          </div>
          <div class="project-actions">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-rename-toggle="${project.id}"
              aria-expanded="false"
            >Rename</button>
            ${
              !project.archived
                ? `<form method="POST" action="/projects/${project.id}/archive" class="inline-form">
                     <input type="hidden" name="returnTo" value="/dashboard?status=${escapeHtml(status)}">
                     <button type="submit" class="btn btn-ghost btn-sm">Archive</button>
                   </form>`
                : ''
            }
          </div>
        </div>
        <form
          method="POST"
          action="/projects/${project.id}/rename"
          class="rename-form is-hidden"
          data-rename-form="${project.id}"
        >
          <input type="hidden" name="returnTo" value="/dashboard?status=${escapeHtml(status)}">
          <label class="sr-only" for="rename-project-${project.id}">New project name</label>
          <input
            id="rename-project-${project.id}"
            name="name"
            type="text"
            required
            maxlength="120"
            value="${escapeHtml(project.name)}"
          >
          <div class="rename-form-actions">
            <button type="submit" class="btn btn-primary btn-sm">Save</button>
            <button type="button" class="btn btn-ghost btn-sm" data-rename-cancel="${project.id}">Cancel</button>
          </div>
        </form>
      </article>
    `
    )
    .join('');

  const emptyState = isArchivedView
    ? `<div class="card empty-state">
         <p class="empty-title">No archived projects</p>
         <p class="muted">Projects you archive from your active list will appear here.</p>
       </div>`
    : `<div class="card empty-state">
         <p class="empty-title">No active projects yet</p>
         <p class="muted">Create your first project above to start tracking tasks.</p>
       </div>`;

  const content = `
    <section class="container page-section">
      <div class="page-header-row">
        <div>
          <h1>Projects</h1>
          <p class="muted">Manage your projects and track task progress.</p>
        </div>
      </div>

      ${error ? `<div class="alert alert-error" role="alert">${escapeHtml(error)}</div>` : ''}

      <div class="card create-project-card">
        <form method="POST" action="/projects" class="create-project-form">
          <div class="form-group flex-1">
            <label for="new-project-name" class="sr-only">Project name</label>
            <input
              id="new-project-name"
              name="name"
              type="text"
              required
              maxlength="120"
              placeholder="New project name (e.g. Website Redesign)"
            >
          </div>
          <button type="submit" class="btn btn-primary">Create project</button>
        </form>
      </div>

      <div class="filter-bar" role="tablist" aria-label="Filter projects by status">
        <a
          href="/dashboard?status=active"
          role="tab"
          aria-selected="${!isArchivedView ? 'true' : 'false'}"
          class="filter-tab${!isArchivedView ? ' is-active' : ''}"
        >
          Active <span class="tab-count">${Number(counts.active_count) || 0}</span>
        </a>
        <a
          href="/dashboard?status=archived"
          role="tab"
          aria-selected="${isArchivedView ? 'true' : 'false'}"
          class="filter-tab${isArchivedView ? ' is-active' : ''}"
        >
          Archived <span class="tab-count">${Number(counts.archived_count) || 0}</span>
        </a>
      </div>

      <div class="project-list">
        ${projects.length > 0 ? projectItems : emptyState}
      </div>
    </section>
  `;

  return renderLayout({ title: 'Dashboard', user, activeNav: 'dashboard', content });
}

function renderProject({ user, project, tasks, error = '' }) {
  const priorityLabels = {
    low: 'Low',
    medium: 'Medium',
    high: 'High'
  };

  const tasksHtml = tasks
    .map(
      (task) => `
      <li class="task-row${task.done ? ' is-done' : ''}">
        <div class="task-left">
          <form method="POST" action="/projects/${project.id}/tasks/${task.id}/toggle" class="inline-form">
            <button
              type="submit"
              class="task-check${task.done ? ' is-checked' : ''}"
              aria-label="${task.done ? 'Mark task as not done' : 'Mark task as done'}"
              title="${task.done ? 'Mark as not done' : 'Mark as done'}"
            >
              ${
                task.done
                  ? '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2.5 7.2L5.5 10.2L11.5 3.8" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
                  : ''
              }
            </button>
          </form>
          <div class="task-details">
            <span class="task-title">${escapeHtml(task.title)}</span>
            <div class="task-badges">
              <span class="badge badge-priority-${escapeHtml(task.priority)}">${escapeHtml(priorityLabels[task.priority] || task.priority)}</span>
              ${
                task.due_date
                  ? `<span class="task-due">Due ${escapeHtml(formatDueDate(task.due_date))}</span>`
                  : ''
              }
            </div>
          </div>
        </div>
        <form method="POST" action="/projects/${project.id}/tasks/${task.id}/delete" class="inline-form task-delete-form">
          <button type="submit" class="btn btn-danger-ghost btn-sm" aria-label="Delete ${escapeHtml(task.title)}">Delete</button>
        </form>
      </li>
    `
    )
    .join('');

  const content = `
    <section class="container page-section">
      <div class="breadcrumb">
        <a href="/dashboard${project.archived ? '?status=archived' : '?status=active'}">&larr; Back to ${project.archived ? 'archived' : 'active'} projects</a>
      </div>

      <div class="project-detail-header card">
        <div class="project-detail-top">
          <div>
            <div class="project-title-inline">
              <h1>${escapeHtml(project.name)}</h1>
              ${project.archived ? '<span class="badge badge-neutral">Archived</span>' : ''}
            </div>
            <p class="muted">${escapeHtml(formatTaskCount(project.total_tasks, project.done_tasks))}</p>
          </div>
          <div class="project-actions">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-rename-toggle="${project.id}"
              aria-expanded="false"
            >Rename</button>
            ${
              !project.archived
                ? `<form method="POST" action="/projects/${project.id}/archive" class="inline-form">
                     <input type="hidden" name="returnTo" value="/projects/${project.id}">
                     <button type="submit" class="btn btn-ghost btn-sm">Archive</button>
                   </form>`
                : ''
            }
          </div>
        </div>
        <form
          method="POST"
          action="/projects/${project.id}/rename"
          class="rename-form is-hidden"
          data-rename-form="${project.id}"
        >
          <input type="hidden" name="returnTo" value="/projects/${project.id}">
          <label class="sr-only" for="rename-detail-${project.id}">Project name</label>
          <input
            id="rename-detail-${project.id}"
            name="name"
            type="text"
            required
            maxlength="120"
            value="${escapeHtml(project.name)}"
          >
          <div class="rename-form-actions">
            <button type="submit" class="btn btn-primary btn-sm">Save</button>
            <button type="button" class="btn btn-ghost btn-sm" data-rename-cancel="${project.id}">Cancel</button>
          </div>
        </form>
      </div>

      ${error ? `<div class="alert alert-error" role="alert">${escapeHtml(error)}</div>` : ''}

      <div class="card add-task-card">
        <h2 class="section-heading">Add task</h2>
        <form method="POST" action="/projects/${project.id}/tasks" class="add-task-form">
          <div class="form-group task-title-field">
            <label for="task-title">Title</label>
            <input
              id="task-title"
              name="title"
              type="text"
              required
              maxlength="200"
              placeholder="What needs to be done?"
            >
          </div>
          <div class="form-group">
            <label for="task-due-date">Due date <span class="muted">(optional)</span></label>
            <input id="task-due-date" name="due_date" type="date">
          </div>
          <div class="form-group">
            <label for="task-priority">Priority</label>
            <select id="task-priority" name="priority">
              <option value="low">Low</option>
              <option value="medium" selected>Medium</option>
              <option value="high">High</option>
            </select>
          </div>
          <div class="form-group add-task-submit">
            <button type="submit" class="btn btn-primary btn-block">Add task</button>
          </div>
        </form>
      </div>

      <div class="card task-list-card">
        <h2 class="section-heading">Tasks</h2>
        ${
          tasks.length > 0
            ? `<ul class="task-list">${tasksHtml}</ul>`
            : `<div class="empty-inline">
                 <p class="muted">No tasks in this project yet. Add one above to get started.</p>
               </div>`
        }
      </div>
    </section>
  `;

  return renderLayout({ title: project.name, user, activeNav: 'dashboard', content });
}

function renderSettings({ user, saved = false, error = '', values = null }) {
  const displayName = values ? values.name : user.name;
  const currentTz = values ? values.timezone : user.timezone;
  const allTimezones = Array.from(VALID_TIMEZONES);

  const tzOptions = allTimezones
    .map(
      (tz) =>
        `<option value="${escapeHtml(tz)}"${tz === currentTz ? ' selected' : ''}>${escapeHtml(tz)}</option>`
    )
    .join('');

  const content = `
    <section class="container page-section settings-section">
      <div class="page-header">
        <h1>Settings</h1>
        <p class="muted">Update your profile display name and timezone.</p>
      </div>

      <div class="card settings-card">
        ${saved ? '<div class="alert alert-success" role="status">Your settings have been saved.</div>' : ''}
        ${error ? `<div class="alert alert-error" role="alert">${escapeHtml(error)}</div>` : ''}
        <form method="POST" action="/settings" class="stack-form">
          <div class="form-group">
            <label for="settings-name">Display name</label>
            <input
              id="settings-name"
              name="name"
              type="text"
              required
              maxlength="100"
              value="${escapeHtml(displayName)}"
            >
          </div>
          <div class="form-group">
            <label for="settings-timezone">Timezone</label>
            <select id="settings-timezone" name="timezone">
              ${tzOptions}
            </select>
            <p class="field-hint muted">Current time in ${escapeHtml(currentTz)}: ${escapeHtml(formatCurrentTimeInTimezone(currentTz))}</p>
          </div>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary">Save changes</button>
          </div>
        </form>
      </div>
    </section>
  `;

  return renderLayout({ title: 'Settings', user, activeNav: 'settings', content });
}

function renderError({ user, statusCode, heading, message }) {
  const content = `
    <section class="container page-section">
      <div class="card empty-state">
        <h1>${escapeHtml(heading)}</h1>
        <p class="muted">${escapeHtml(message)}</p>
        <div class="empty-actions">
          <a href="${user ? '/dashboard' : '/'}" class="btn btn-primary">Go home</a>
        </div>
      </div>
    </section>
  `;
  return renderLayout({ title: `${statusCode} ${heading}`, user, content });
}

module.exports = {
  VALID_TIMEZONES,
  renderHome,
  renderPricing,
  renderSignup,
  renderLogin,
  renderDashboard,
  renderProject,
  renderSettings,
  renderError
};
