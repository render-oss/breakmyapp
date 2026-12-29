(() => {
  'use strict';

  const APP_NAME = 'Sprintwise';
  const STATUSES = [
    ['todo', 'Todo'],
    ['in_progress', 'In Progress'],
    ['done', 'Done'],
  ];
  const PRIORITIES = [
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'High'],
  ];
  const SORTS = [
    ['newest', 'Newest'],
    ['due', 'Due date'],
    ['priority', 'Priority'],
  ];
  const STATUS_LABEL = Object.fromEntries(STATUSES);
  const PRIORITY_LABEL = Object.fromEntries(PRIORITIES);
  const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
  const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
  const AVATAR_TYPES = ['image/png', 'image/jpeg'];

  const app = document.getElementById('app');
  const state = { user: JSON.parse(document.getElementById('boot').textContent).user };

  /* ---------------------------------------------------------------- */
  /* DOM helpers                                                       */
  /* ---------------------------------------------------------------- */

  /** Creates an element. Children are appended as nodes or text, never parsed as HTML. */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    let value;
    for (const [key, val] of Object.entries(attrs || {})) {
      if (val === null || val === undefined || val === false) continue;
      if (key === 'class') el.className = val;
      else if (key === 'value') value = val;
      else if (key.startsWith('on') && typeof val === 'function') el.addEventListener(key.slice(2), val);
      else el.setAttribute(key, val === true ? '' : val);
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    if (value !== undefined) el.value = value;
    return el;
  }

  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  let fieldCounter = 0;

  /** A labelled form control with a slot for its validation message. */
  function field({ label, name, type = 'text', id, value, options, hint, optional, attrs = {} }) {
    id = id || `field-${++fieldCounter}`;
    const errorId = `${id}-error`;
    const hintId = hint ? `${id}-hint` : null;
    const common = { id, name, 'aria-describedby': hintId ? `${hintId} ${errorId}` : errorId, ...attrs };
    let control;
    if (type === 'select') {
      control = h('select', common, options.map(([val, text]) => h('option', { value: val }, text)));
    } else if (type === 'textarea') {
      control = h('textarea', { rows: 3, ...common });
    } else {
      control = h('input', { type, ...common });
    }
    if (value !== undefined && value !== null) control.value = value;
    return h(
      'div',
      { class: 'field' },
      h('label', { for: id }, label, optional ? h('span', { class: 'optional' }, ' (optional)') : null),
      control,
      hint ? h('p', { class: 'hint', id: hintId }, hint) : null,
      h('p', { class: 'field-error', id: errorId, role: 'alert', 'data-error-for': name, hidden: true }),
    );
  }

  const formError = () => h('p', { class: 'form-error', role: 'alert', hidden: true });

  function clearErrors(form) {
    for (const el of form.querySelectorAll('.field-error, .form-error')) {
      el.textContent = '';
      el.hidden = true;
    }
    for (const el of form.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
  }

  function showErrors(form, err) {
    let first = null;
    for (const [name, message] of Object.entries(err.fields || {})) {
      const slot = form.querySelector(`[data-error-for="${name}"]`);
      if (!slot) continue;
      slot.textContent = message;
      slot.hidden = false;
      const control = form.elements[name];
      if (control && control.setAttribute) {
        control.setAttribute('aria-invalid', 'true');
        first = first || control;
      }
    }
    if (first) {
      first.focus();
      return;
    }
    const slot = form.querySelector('.form-error');
    if (slot) {
      slot.textContent = err.message || 'Something went wrong. Please try again.';
      slot.hidden = false;
    }
  }

  /** Runs an async submit handler with inline error display and double-submit protection. */
  function onSubmit(form, handler) {
    form.setAttribute('novalidate', '');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.dataset.busy) return;
      form.dataset.busy = 'true';
      clearErrors(form);
      try {
        await handler(new FormData(form));
      } catch (err) {
        if (err.status === undefined) console.error(err); // not an API or network error: a bug
        showErrors(form, err);
      } finally {
        delete form.dataset.busy;
      }
    });
  }

  /* ---------------------------------------------------------------- */
  /* API                                                               */
  /* ---------------------------------------------------------------- */

  async function api(method, url, body, rawType) {
    const options = { method, credentials: 'same-origin', headers: {} };
    if (rawType) {
      options.headers['Content-Type'] = rawType;
      options.body = body;
    } else if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetch(url, options);
    } catch {
      throw Object.assign(new Error('Could not reach the server. Check your connection and try again.'), { status: 0 });
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      /* non-JSON response */
    }
    if (!response.ok) {
      const error = new Error((data && data.error) || 'Something went wrong. Please try again.');
      error.status = response.status;
      error.fields = data && data.fields;
      if (response.status === 401 && state.user) {
        // The session expired or was ended elsewhere.
        state.user = null;
        navigate('/login');
      }
      throw error;
    }
    return data;
  }

  /* ---------------------------------------------------------------- */
  /* Modals and drawers                                                */
  /* ---------------------------------------------------------------- */

  /** Opens a native modal dialog. `kind` is "modal" (centered) or "drawer" (side panel). */
  function openOverlay(kind, title, body) {
    const titleId = `overlay-title-${++fieldCounter}`;
    const opener = document.activeElement;
    const dialog = h(
      'dialog',
      { class: `overlay ${kind}`, 'aria-labelledby': titleId, 'data-testid': kind },
      h(
        'div',
        { class: 'overlay-panel' },
        h(
          'div',
          { class: 'overlay-header' },
          h('h2', { id: titleId }, title),
          h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close', onclick: () => dialog.close() }, '\u00d7'),
        ),
        h('div', { class: 'overlay-body' }, body),
      ),
    );
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close(); // click on the backdrop
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (opener && opener.isConnected) opener.focus();
    });
    document.body.append(dialog);
    dialog.showModal();
    return { dialog, close: () => dialog.open && dialog.close() };
  }

  const openDialogs = () => [...document.querySelectorAll('dialog[open]')];

  function isEditable(target) {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
  }

  document.addEventListener('keydown', (event) => {
    const dialogs = openDialogs();
    if (event.key === 'Escape') {
      if (dialogs.length) {
        event.preventDefault();
        dialogs[dialogs.length - 1].close();
      }
      return;
    }
    if (dialogs.length || event.ctrlKey || event.metaKey || event.altKey || isEditable(event.target)) return;
    let target = null;
    if (event.key === '/') target = document.getElementById('task-search');
    else if (event.key === 'n' || event.key === 'N') target = document.getElementById('new-task-title');
    if (target) {
      event.preventDefault();
      target.focus();
    }
  });

  /* ---------------------------------------------------------------- */
  /* Layout                                                            */
  /* ---------------------------------------------------------------- */

  function avatarNode(user, className = 'avatar') {
    if (user.avatarUrl) return h('img', { class: className, src: user.avatarUrl, alt: `${user.name}'s avatar` });
    const initials = user.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => [...part][0].toUpperCase())
      .join('');
    return h('span', { class: `${className} avatar-fallback`, 'aria-hidden': 'true' }, initials || '?');
  }

  function navLink(href, label) {
    const current = location.pathname === href;
    return h('a', { href, class: 'nav-link', 'aria-current': current ? 'page' : null }, label);
  }

  function siteHeader() {
    const user = state.user;
    const logout = async () => {
      try {
        await api('POST', '/api/logout');
      } catch {
        /* the session is cleared client-side regardless */
      }
      state.user = null;
      navigate('/login');
    };
    return h(
      'header',
      { class: 'site-header' },
      h(
        'div',
        { class: 'container header-inner' },
        h('a', { href: user ? '/dashboard' : '/', class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }), APP_NAME),
        user
          ? [
              h('nav', { class: 'nav', 'aria-label': 'Main' }, navLink('/dashboard', 'Dashboard'), navLink('/settings', 'Settings')),
              h(
                'div',
                { class: 'user-menu' },
                avatarNode(user),
                h('span', { class: 'user-name', 'data-testid': 'current-user-name' }, user.name),
                h('button', { type: 'button', class: 'btn btn-small', onclick: logout }, 'Log out'),
              ),
            ]
          : h(
              'nav',
              { class: 'nav nav-guest', 'aria-label': 'Main' },
              navLink('/pricing', 'Pricing'),
              navLink('/login', 'Log in'),
              h('a', { href: '/signup', class: 'btn btn-primary btn-small' }, 'Sign up'),
            ),
      ),
    );
  }

  function mount(title, ...content) {
    document.title = title ? `${title} · ${APP_NAME}` : APP_NAME;
    app.replaceChildren(siteHeader(), h('main', { class: 'container main', id: 'main' }, content));
  }

  function refreshHeader() {
    const header = app.querySelector('.site-header');
    if (header) header.replaceWith(siteHeader());
  }

  const loading = () => h('p', { class: 'muted', role: 'status' }, 'Loading…');

  function messageView(title, text, link) {
    mount(title, h('div', { class: 'empty-state' }, h('h1', null, title), h('p', { class: 'muted' }, text), link));
  }

  /* ---------------------------------------------------------------- */
  /* Router                                                            */
  /* ---------------------------------------------------------------- */

  const routes = [
    { pattern: /^\/login\/?$/, view: loginView, access: 'guest' },
    { pattern: /^\/signup\/?$/, view: signupView, access: 'guest' },
    { pattern: /^\/pricing\/?$/, view: pricingView, access: 'any' },
    { pattern: /^\/dashboard\/?$/, view: dashboardView, access: 'user' },
    { pattern: /^\/settings\/?$/, view: settingsView, access: 'user' },
    { pattern: /^\/projects\/(\d+)\/?$/, view: projectView, access: 'user' },
  ];

  let renderToken = 0;
  let viewAbort = new AbortController(); // aborted on every render to drop a view's document listeners

  function navigate(path, { replace = false } = {}) {
    if (replace) history.replaceState(null, '', path);
    else history.pushState(null, '', path);
    window.scrollTo(0, 0);
    render();
  }

  async function render() {
    const token = ++renderToken;
    viewAbort.abort();
    viewAbort = new AbortController();
    for (const dialog of openDialogs()) dialog.close();
    const path = location.pathname;
    if (path === '/') return navigate(state.user ? '/dashboard' : '/login', { replace: true });

    let match = null;
    const found = routes.find((candidate) => (match = candidate.pattern.exec(path)));
    if (!found) {
      return messageView(
        'Page not found',
        'The page you are looking for does not exist.',
        h('a', { href: '/', class: 'btn btn-primary' }, state.user ? 'Go to dashboard' : 'Go to log in'),
      );
    }
    if (found.access === 'user' && !state.user) return navigate('/login', { replace: true });
    if (found.access === 'guest' && state.user) return navigate('/dashboard', { replace: true });

    const context = { params: match.slice(1), isCurrent: () => token === renderToken, signal: viewAbort.signal };
    try {
      await found.view(context);
    } catch (err) {
      if (!context.isCurrent() || err.status === 401) return;
      if (err.status === undefined) console.error(err);
      messageView(
        'Something went wrong',
        err.message || 'Please try again.',
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => render() }, 'Try again'),
      );
    }
  }

  window.addEventListener('popstate', () => render());

  // Client-side navigation for same-origin page links.
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link || link.target || link.hasAttribute('download')) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/assets/')) return;
    event.preventDefault();
    navigate(url.pathname + url.search);
  });

  /* ---------------------------------------------------------------- */
  /* Auth pages                                                        */
  /* ---------------------------------------------------------------- */

  function loginView() {
    const form = h(
      'form',
      { class: 'stack', 'data-testid': 'login-form' },
      field({ label: 'Email', name: 'email', type: 'email', id: 'login-email', attrs: { autocomplete: 'email', autofocus: true } }),
      field({ label: 'Password', name: 'password', type: 'password', id: 'login-password', attrs: { autocomplete: 'current-password' } }),
      formError(),
      h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Log in'),
    );
    onSubmit(form, async (data) => {
      const result = await api('POST', '/api/login', { email: data.get('email'), password: data.get('password') });
      state.user = result.user;
      navigate('/dashboard');
    });
    mount(
      'Log in',
      h(
        'div',
        { class: 'auth-card card' },
        h('h1', null, 'Log in'),
        h('p', { class: 'muted' }, 'Welcome back. Log in to your workspace.'),
        form,
        h('p', { class: 'auth-switch' }, 'New to Sprintwise? ', h('a', { href: '/signup' }, 'Create an account')),
      ),
    );
    form.elements.email.focus();
  }

  function signupView() {
    const form = h(
      'form',
      { class: 'stack', 'data-testid': 'signup-form' },
      field({ label: 'Full name', name: 'name', id: 'signup-name', attrs: { autocomplete: 'name', maxlength: 100 } }),
      field({ label: 'Email', name: 'email', type: 'email', id: 'signup-email', attrs: { autocomplete: 'email' } }),
      field({
        label: 'Password',
        name: 'password',
        type: 'password',
        id: 'signup-password',
        hint: 'At least 8 characters.',
        attrs: { autocomplete: 'new-password' },
      }),
      formError(),
      h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, 'Sign up'),
    );
    onSubmit(form, async (data) => {
      let timezone = 'UTC';
      try {
        timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      } catch {
        /* keep UTC */
      }
      const result = await api('POST', '/api/signup', {
        name: data.get('name'),
        email: data.get('email'),
        password: data.get('password'),
        timezone,
      });
      state.user = result.user;
      navigate('/dashboard');
    });
    mount(
      'Sign up',
      h(
        'div',
        { class: 'auth-card card' },
        h('h1', null, 'Create your account'),
        h('p', { class: 'muted' }, 'Plan projects and track tasks in one workspace.'),
        form,
        h('p', { class: 'auth-switch' }, 'Already have an account? ', h('a', { href: '/login' }, 'Log in')),
      ),
    );
    form.elements.name.focus();
  }

  /* ---------------------------------------------------------------- */
  /* Pricing                                                           */
  /* ---------------------------------------------------------------- */

  const PLANS = [
    {
      id: 'starter',
      name: 'Starter',
      monthly: 8,
      annual: 6,
      blurb: 'For individuals getting organized.',
      features: ['Up to 3 projects', 'List and Board views', 'CSV export'],
    },
    {
      id: 'team',
      name: 'Team',
      monthly: 16,
      annual: 12,
      blurb: 'For teams running regular sprints.',
      features: ['Unlimited projects', 'Task comments and tags', 'Priority email support'],
      featured: true,
    },
    {
      id: 'enterprise',
      name: 'Enterprise',
      monthly: 32,
      annual: 24,
      blurb: 'For organizations with advanced needs.',
      features: ['Everything in Team', 'Single sign-on', 'Dedicated account manager'],
    },
  ];

  function pricingView() {
    let billing = 'monthly';
    const grid = h('div', { class: 'pricing-grid' });
    const toggle = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Billing period' });

    function draw() {
      toggle.replaceChildren(
        ...[
          ['monthly', 'Monthly'],
          ['annual', 'Annual'],
        ].map(([value, label]) =>
          h(
            'button',
            {
              type: 'button',
              class: 'segment',
              'aria-pressed': String(billing === value),
              'data-testid': `billing-${value}`,
              onclick: () => {
                billing = value;
                draw();
                toggle.querySelector('[aria-pressed="true"]').focus();
              },
            },
            label,
          ),
        ),
      );
      grid.replaceChildren(
        ...PLANS.map((plan) => {
          const price = billing === 'annual' ? plan.annual : plan.monthly;
          return h(
            'section',
            { class: `card plan${plan.featured ? ' plan-featured' : ''}`, 'data-testid': `plan-${plan.id}`, 'aria-label': `${plan.name} plan` },
            h('h2', null, plan.name),
            h('p', { class: 'muted' }, plan.blurb),
            h(
              'p',
              { class: 'plan-price' },
              h('span', { class: 'plan-amount', 'data-testid': `price-${plan.id}` }, `$${price}`),
              h('span', { class: 'plan-unit' }, ' per user / month'),
            ),
            h(
              'p',
              { class: 'plan-billing muted' },
              billing === 'annual' ? `Billed annually ($${plan.annual * 12} per user / year)` : 'Billed monthly',
            ),
            h('ul', { class: 'plan-features' }, plan.features.map((feature) => h('li', null, feature))),
            h('a', { href: '/signup', class: `btn btn-block ${plan.featured ? 'btn-primary' : ''}` }, `Choose ${plan.name}`),
          );
        }),
      );
    }

    draw();
    mount(
      'Pricing',
      h(
        'div',
        { class: 'pricing-intro' },
        h('h1', null, 'Pricing'),
        h('p', { class: 'muted' }, 'Simple plans that grow with your team. Save 25% with annual billing.'),
        toggle,
      ),
      grid,
    );
  }

  /* ---------------------------------------------------------------- */
  /* Projects: shared dialogs                                          */
  /* ---------------------------------------------------------------- */

  function openProjectModal({ project, onSaved }) {
    const form = h(
      'form',
      { class: 'stack' },
      field({ label: 'Project name', name: 'name', value: project ? project.name : '', attrs: { maxlength: 100, autofocus: true } }),
      field({
        label: 'Description',
        name: 'description',
        type: 'textarea',
        optional: true,
        value: project ? project.description : '',
        attrs: { maxlength: 2000 },
      }),
      formError(),
      h(
        'div',
        { class: 'button-row end' },
        h('button', { type: 'button', class: 'btn', onclick: () => overlay.close() }, 'Cancel'),
        h('button', { type: 'submit', class: 'btn btn-primary' }, project ? 'Save changes' : 'Create project'),
      ),
    );
    const overlay = openOverlay('modal', project ? 'Edit project' : 'New project', form);
    onSubmit(form, async (data) => {
      const body = { name: data.get('name'), description: data.get('description') };
      const result = project
        ? await api('PATCH', `/api/projects/${project.id}`, body)
        : await api('POST', '/api/projects', body);
      overlay.close();
      onSaved(result.project);
    });
  }

  function openDeleteProjectModal({ project, onDeleted }) {
    const error = formError();
    const confirm = h('button', { type: 'button', class: 'btn btn-danger' }, 'Delete project');
    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      try {
        await api('DELETE', `/api/projects/${project.id}`);
      } catch (err) {
        confirm.disabled = false;
        error.textContent = err.message;
        error.hidden = false;
        return;
      }
      forgetPrefs(project.id);
      overlay.close();
      onDeleted();
    });
    const overlay = openOverlay(
      'modal',
      'Delete project?',
      h(
        'div',
        { class: 'stack' },
        h(
          'p',
          null,
          'This permanently deletes ',
          h('strong', null, project.name),
          ' along with all of its tasks and comments. This cannot be undone.',
        ),
        error,
        h(
          'div',
          { class: 'button-row end' },
          h('button', { type: 'button', class: 'btn', autofocus: true, onclick: () => overlay.close() }, 'Cancel'),
          confirm,
        ),
      ),
    );
  }

  const setArchived = (project, archived) => api('PATCH', `/api/projects/${project.id}`, { archived });

  /* ---------------------------------------------------------------- */
  /* Dashboard                                                         */
  /* ---------------------------------------------------------------- */

  async function dashboardView(context) {
    mount('Dashboard', loading());
    let data = await api('GET', '/api/dashboard');
    if (!context.isCurrent()) return;

    let filter = new URLSearchParams(location.search).get('status') === 'archived' ? 'archived' : 'active';
    const statsEl = h('dl', { class: 'stats' });
    const tabsEl = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Filter projects by status' });
    const listEl = h('div', { 'data-testid': 'project-list' });
    const errorEl = formError();

    async function reload() {
      const fresh = await api('GET', '/api/dashboard');
      if (!context.isCurrent()) return;
      data = fresh;
      draw();
    }

    async function act(action) {
      errorEl.hidden = true;
      try {
        await action();
        await reload();
      } catch (err) {
        if (!context.isCurrent()) return;
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      }
    }

    function setFilter(next) {
      filter = next;
      history.replaceState(null, '', next === 'archived' ? '/dashboard?status=archived' : '/dashboard');
      draw();
      tabsEl.querySelector('[aria-pressed="true"]').focus();
    }

    function stat(label, value, testId, note, alert) {
      return h(
        'div',
        { class: `card stat${alert ? ' stat-alert' : ''}` },
        h('dt', null, label),
        h('dd', { 'data-testid': testId }, String(value)),
        h('p', { class: 'stat-note' }, note),
      );
    }

    function projectCard(project) {
      const actions = [];
      if (!project.archived) {
        actions.push(
          h(
            'button',
            {
              type: 'button',
              class: 'btn btn-small',
              'aria-label': `Edit project ${project.name}`,
              onclick: () => openProjectModal({ project, onSaved: () => act(async () => {}) }),
            },
            'Edit',
          ),
        );
      }
      actions.push(
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small',
            'aria-label': `${project.archived ? 'Restore' : 'Archive'} project ${project.name}`,
            onclick: () => act(() => setArchived(project, !project.archived)),
          },
          project.archived ? 'Restore' : 'Archive',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small btn-danger-outline',
            'aria-label': `Delete project ${project.name}`,
            onclick: () => openDeleteProjectModal({ project, onDeleted: () => act(async () => {}) }),
          },
          'Delete',
        ),
      );
      return h(
        'li',
        { class: 'card project-card', 'data-testid': 'project-card', 'data-project-id': project.id },
        h(
          'div',
          { class: 'project-card-body' },
          h(
            'h3',
            null,
            h('a', { href: `/projects/${project.id}` }, project.name),
            project.archived ? h('span', { class: 'badge badge-muted' }, 'Archived') : null,
          ),
          project.description ? h('p', { class: 'project-description muted' }, project.description) : null,
          h(
            'p',
            { class: 'project-counts' },
            h('span', { 'data-testid': 'project-open-count' }, `${project.openCount} open`),
            h('span', { 'aria-hidden': 'true' }, ' · '),
            h('span', { 'data-testid': 'project-completed-count' }, `${project.completedCount} completed`),
          ),
        ),
        h('div', { class: 'button-row' }, actions),
      );
    }

    function draw() {
      const { stats } = data;
      statsEl.replaceChildren(
        stat('Active projects', stats.activeProjects, 'stat-active-projects', 'Not archived'),
        stat('Open tasks', stats.openTasks, 'stat-open-tasks', 'In active projects'),
        stat('Completed tasks', stats.completedTasks, 'stat-completed-tasks', 'In active projects'),
        stat('Overdue tasks', stats.overdueTasks, 'stat-overdue-tasks', `Due before today in ${data.timezone}`, stats.overdueTasks > 0),
      );

      const counts = {
        active: data.projects.filter((p) => !p.archived).length,
        archived: data.projects.filter((p) => p.archived).length,
      };
      tabsEl.replaceChildren(
        ...[
          ['active', 'Active'],
          ['archived', 'Archived'],
        ].map(([value, label]) =>
          h(
            'button',
            {
              type: 'button',
              class: 'segment',
              'aria-pressed': String(filter === value),
              'data-testid': `project-filter-${value}`,
              onclick: () => setFilter(value),
            },
            label,
            h('span', { class: 'segment-count' }, ` (${counts[value]})`),
          ),
        ),
      );

      const visible = data.projects.filter((p) => p.archived === (filter === 'archived'));
      listEl.replaceChildren(
        visible.length
          ? h('ul', { class: 'project-list' }, visible.map(projectCard))
          : h(
              'p',
              { class: 'empty-state muted' },
              filter === 'archived' ? 'No archived projects.' : 'No active projects yet. Create one to get started.',
            ),
      );
    }

    draw();
    mount(
      'Dashboard',
      h('h1', null, 'Dashboard'),
      statsEl,
      h(
        'section',
        { 'aria-labelledby': 'projects-heading' },
        h(
          'div',
          { class: 'section-header' },
          h('h2', { id: 'projects-heading' }, 'Projects'),
          h(
            'div',
            { class: 'button-row' },
            tabsEl,
            h(
              'button',
              {
                type: 'button',
                class: 'btn btn-primary',
                onclick: () =>
                  openProjectModal({
                    onSaved: () => {
                      filter = 'active';
                      history.replaceState(null, '', '/dashboard');
                      act(async () => {});
                    },
                  }),
              },
              'New project',
            ),
          ),
        ),
        errorEl,
        listEl,
      ),
    );
  }

  /* ---------------------------------------------------------------- */
  /* Project page                                                      */
  /* ---------------------------------------------------------------- */

  const prefsKey = (projectId) => `sprintwise:project-view:${state.user.id}:${projectId}`;

  function loadPrefs(projectId) {
    const prefs = { view: 'list', status: '', priority: '', sort: 'newest' };
    try {
      const saved = JSON.parse(localStorage.getItem(prefsKey(projectId)) || '{}');
      if (saved.view === 'board' || saved.view === 'list') prefs.view = saved.view;
      if (saved.status in STATUS_LABEL) prefs.status = saved.status;
      if (saved.priority in PRIORITY_LABEL) prefs.priority = saved.priority;
      if (SORTS.some(([value]) => value === saved.sort)) prefs.sort = saved.sort;
    } catch {
      /* unreadable storage falls back to defaults */
    }
    return prefs;
  }

  function savePrefs(projectId, prefs) {
    try {
      localStorage.setItem(prefsKey(projectId), JSON.stringify(prefs));
    } catch {
      /* storage unavailable: preferences just won't persist */
    }
  }

  function forgetPrefs(projectId) {
    try {
      localStorage.removeItem(prefsKey(projectId));
    } catch {
      /* nothing to clean up */
    }
  }

  function taskFields(task, { idPrefix, disabled = false }) {
    const attrs = (extra = {}) => ({ ...extra, disabled });
    return [
      field({ label: 'Title', name: 'title', id: `${idPrefix}-title`, value: task.title, attrs: attrs({ maxlength: 200 }) }),
      field({
        label: 'Description',
        name: 'description',
        type: 'textarea',
        id: `${idPrefix}-description`,
        optional: true,
        value: task.description,
        attrs: attrs({ rows: 2, maxlength: 5000 }),
      }),
      h(
        'div',
        { class: 'field-grid' },
        field({ label: 'Status', name: 'status', type: 'select', id: `${idPrefix}-status`, options: STATUSES, value: task.status, attrs: attrs() }),
        field({
          label: 'Priority',
          name: 'priority',
          type: 'select',
          id: `${idPrefix}-priority`,
          options: PRIORITIES,
          value: task.priority,
          attrs: attrs(),
        }),
        field({
          label: 'Due date',
          name: 'dueDate',
          id: `${idPrefix}-due-date`,
          optional: true,
          value: task.dueDate || '',
          attrs: attrs({ placeholder: 'YYYY-MM-DD', inputmode: 'numeric', autocomplete: 'off', maxlength: 10 }),
        }),
        field({
          label: 'Tags',
          name: 'tags',
          id: `${idPrefix}-tags`,
          optional: true,
          value: task.tags.join(', '),
          attrs: attrs({ placeholder: 'design, backend', autocomplete: 'off' }),
        }),
      ),
    ];
  }

  const taskBody = (data) => ({
    title: data.get('title'),
    description: data.get('description'),
    status: data.get('status'),
    priority: data.get('priority'),
    tags: data.get('tags'),
    dueDate: data.get('dueDate'),
  });

  async function projectView(context) {
    const projectId = Number(context.params[0]);
    mount('Project', loading());
    let data;
    try {
      data = await api('GET', `/api/projects/${projectId}`);
    } catch (err) {
      if (err.status !== 404) throw err;
      if (context.isCurrent()) {
        messageView(
          'Project not found',
          'This project does not exist or has been deleted.',
          h('a', { href: '/dashboard', class: 'btn btn-primary' }, 'Back to dashboard'),
        );
      }
      return;
    }
    if (!context.isCurrent()) return;

    const { project, today } = data;
    const tasks = data.tasks;
    const readOnly = project.archived;
    const prefs = loadPrefs(projectId);
    let query = '';
    let draggingId = null; // task being moved by native drag-and-drop
    let press = null; // mouse press on a board card; drives the move when native drag-and-drop does not start
    let suppressClick = false;

    const pageError = formError();
    const countEl = h('p', { class: 'muted result-count', role: 'status', 'data-testid': 'task-count' });
    const tasksEl = h('div', { 'data-testid': 'task-view' });
    const viewToggle = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Task view' });

    const isOverdue = (task) => Boolean(task.dueDate) && task.status !== 'done' && task.dueDate < today;

    function showPageError(err) {
      pageError.textContent = err.message;
      pageError.hidden = false;
    }

    async function projectAction(action) {
      pageError.hidden = true;
      try {
        await action();
        if (context.isCurrent()) render();
      } catch (err) {
        if (context.isCurrent()) showPageError(err);
      }
    }

    /* ---- filtering and sorting ---- */

    function visibleTasks() {
      const needle = query.trim().toLowerCase();
      const newest = (a, b) => b.id - a.id;
      const result = tasks.filter((task) => {
        if (prefs.status && task.status !== prefs.status) return false;
        if (prefs.priority && task.priority !== prefs.priority) return false;
        if (!needle) return true;
        return [task.title, task.description, ...task.tags].some((text) => text.toLowerCase().includes(needle));
      });
      if (prefs.sort === 'priority') {
        result.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || newest(a, b));
      } else if (prefs.sort === 'due') {
        result.sort((a, b) => {
          if (a.dueDate === b.dueDate) return newest(a, b);
          if (!a.dueDate) return 1;
          if (!b.dueDate) return -1;
          return a.dueDate < b.dueDate ? -1 : 1;
        });
      } else {
        result.sort(newest);
      }
      return result;
    }

    /* ---- task rendering ---- */

    function taskMeta(task, { showStatus }) {
      return h(
        'div',
        { class: 'task-meta' },
        showStatus ? h('span', { class: `badge status-${task.status}`, 'data-testid': 'task-status' }, STATUS_LABEL[task.status]) : null,
        h('span', { class: `badge priority-${task.priority}`, 'data-testid': 'task-priority' }, `${PRIORITY_LABEL[task.priority]} priority`),
        task.dueDate
          ? h(
              'span',
              { class: `due${isOverdue(task) ? ' due-overdue' : ''}`, 'data-testid': 'task-due' },
              `Due ${task.dueDate}`,
              isOverdue(task) ? ' · Overdue' : '',
            )
          : null,
        task.tags.map((tag) => h('span', { class: 'tag', 'data-testid': 'task-tag' }, tag)),
        h('span', { class: 'comment-count', 'data-testid': 'comment-count' }, plural(task.commentCount, 'comment')),
      );
    }

    function listView(visible) {
      if (!visible.length) {
        return h(
          'p',
          { class: 'empty-state muted' },
          tasks.length
            ? 'No tasks match your search and filters.'
            : readOnly
              ? 'This project has no tasks.'
              : 'No tasks yet. Add your first task above.',
        );
      }
      return h(
        'ul',
        { class: 'task-list', 'data-testid': 'task-list' },
        visible.map((task) =>
          h(
            'li',
            { class: 'card task-row', 'data-testid': 'task-item', 'data-task-id': task.id, 'data-status': task.status },
            h(
              'div',
              { class: 'task-main' },
              h('button', { type: 'button', class: 'task-title link-button', onclick: () => openTask(task) }, task.title),
              task.description ? h('p', { class: 'task-description muted' }, task.description) : null,
              taskMeta(task, { showStatus: true }),
            ),
            h(
              'div',
              { class: 'button-row' },
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-small',
                  'aria-label': `${readOnly ? 'View' : 'Edit'} task ${task.title}`,
                  onclick: () => openTask(task),
                },
                readOnly ? 'View' : 'Edit',
              ),
              readOnly
                ? null
                : h(
                    'button',
                    {
                      type: 'button',
                      class: 'btn btn-small btn-danger-outline',
                      'aria-label': `Delete task ${task.title}`,
                      onclick: () => deleteTask(task),
                    },
                    'Delete',
                  ),
            ),
          ),
        ),
      );
    }

    function boardView(visible) {
      return h(
        'div',
        { class: 'board', 'data-testid': 'board' },
        STATUSES.map(([status, label]) => {
          const columnTasks = visible.filter((task) => task.status === status);
          const column = h(
            'section',
            { class: 'board-column', 'data-testid': `board-column-${status}`, 'data-status': status, 'aria-label': `${label} column` },
            h('h3', null, label, h('span', { class: 'column-count', 'aria-label': plural(columnTasks.length, 'task') }, columnTasks.length)),
            h(
              'div',
              { class: 'board-cards' },
              columnTasks.length ? columnTasks.map(boardCard) : h('p', { class: 'board-empty muted' }, 'No tasks'),
            ),
          );
          if (!readOnly) {
            column.addEventListener('dragover', (event) => {
              event.preventDefault();
              if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
              column.classList.add('drop-target');
            });
            column.addEventListener('dragleave', (event) => {
              if (!column.contains(event.relatedTarget)) column.classList.remove('drop-target');
            });
            column.addEventListener('drop', (event) => {
              event.preventDefault();
              column.classList.remove('drop-target');
              const transferred = event.dataTransfer ? Number(event.dataTransfer.getData('text/plain')) : 0;
              const taskId = draggingId || transferred;
              draggingId = null;
              if (taskId) moveTask(taskId, status);
            });
          }
          return column;
        }),
      );
    }

    function boardCard(task) {
      const card = h(
        'article',
        {
          class: 'card board-card',
          'data-testid': 'board-card',
          'data-task-id': task.id,
          'data-status': task.status,
          draggable: readOnly ? null : 'true',
        },
        h('h4', { class: 'task-title' }, task.title),
        task.description ? h('p', { class: 'task-description muted' }, task.description) : null,
        taskMeta(task, { showStatus: false }),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-small',
            'aria-label': `${readOnly ? 'View' : 'Edit'} task ${task.title}`,
            onclick: (event) => {
              event.stopPropagation();
              openTask(task);
            },
          },
          readOnly ? 'View' : 'Edit',
        ),
      );
      card.addEventListener('click', () => {
        if (!suppressClick) openTask(task);
      });
      if (!readOnly) {
        card.addEventListener('pointerdown', (event) => {
          const usable = event.pointerType === 'mouse' && event.button === 0 && !event.target.closest('button');
          press = usable ? { taskId: task.id, card, x: event.clientX, y: event.clientY, moved: false, cancelled: false } : null;
        });
        card.addEventListener('dragstart', (event) => {
          // The pressed card is authoritative: if the page scrolled between press and drag,
          // the browser can start the drag from whichever card is now under the press point.
          draggingId = event.isTrusted && press ? press.taskId : task.id;
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', String(draggingId));
          }
          card.classList.add('dragging');
        });
        card.addEventListener('dragend', () => {
          draggingId = null;
          press = null;
          clearDragStyles();
        });
      }
      return card;
    }

    function clearDragStyles() {
      for (const el of tasksEl.querySelectorAll('.drop-target, .dragging')) el.classList.remove('drop-target', 'dragging');
    }

    function columnAt(x, y) {
      const el = document.elementFromPoint(x, y);
      const column = el ? el.closest('.board-column') : null;
      return column && tasksEl.contains(column) ? column : null;
    }

    // Mouse fallback for when the browser does not start a native drag.
    if (!readOnly) {
      const listen = (type, handler) => document.addEventListener(type, handler, { signal: context.signal });
      listen('pointermove', (event) => {
        if (!press || press.cancelled || draggingId) return;
        if (!press.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) < 6) return;
        press.moved = true;
        press.card.classList.add('dragging');
        const column = columnAt(event.clientX, event.clientY);
        for (const el of tasksEl.querySelectorAll('.board-column')) el.classList.toggle('drop-target', el === column);
      });
      listen('pointerup', (event) => {
        if (!press) return;
        const { taskId, moved, cancelled } = press;
        press = null;
        clearDragStyles();
        if (!moved || cancelled || draggingId) return;
        suppressClick = true;
        setTimeout(() => {
          suppressClick = false;
        }, 0);
        const column = columnAt(event.clientX, event.clientY);
        if (column) moveTask(taskId, column.dataset.status);
      });
      listen('pointercancel', () => {
        // Fired when a native drag takes over; the drag handlers finish the move.
        if (press) press.cancelled = true;
      });
    }

    function drawTasks() {
      const visible = visibleTasks();
      countEl.textContent = tasks.length ? `Showing ${visible.length} of ${plural(tasks.length, 'task')}` : '';
      tasksEl.replaceChildren(prefs.view === 'board' ? boardView(visible) : listView(visible));
    }

    function drawViewToggle() {
      viewToggle.replaceChildren(
        ...[
          ['list', 'List'],
          ['board', 'Board'],
        ].map(([value, label]) =>
          h(
            'button',
            {
              type: 'button',
              class: 'segment',
              'aria-pressed': String(prefs.view === value),
              'data-testid': `view-${value}`,
              onclick: () => {
                prefs.view = value;
                savePrefs(projectId, prefs);
                drawViewToggle();
                drawTasks();
                viewToggle.querySelector('[aria-pressed="true"]').focus();
              },
            },
            label,
          ),
        ),
      );
    }

    /* ---- task mutations ---- */

    async function moveTask(taskId, status) {
      const task = tasks.find((candidate) => candidate.id === taskId);
      if (!task || task.status === status) return;
      const previous = task.status;
      pageError.hidden = true;
      task.status = status;
      drawTasks();
      try {
        const result = await api('PATCH', `/api/tasks/${task.id}`, { status });
        Object.assign(task, result.task);
      } catch (err) {
        task.status = previous;
        showPageError(err);
      }
      drawTasks();
    }

    async function deleteTask(task) {
      pageError.hidden = true;
      try {
        await api('DELETE', `/api/tasks/${task.id}`);
      } catch (err) {
        showPageError(err);
        return false;
      }
      const index = tasks.indexOf(task);
      if (index !== -1) tasks.splice(index, 1);
      drawTasks();
      return true;
    }

    /* ---- task drawer: edit form and comments ---- */

    function openTask(task) {
      let comments = [];
      const commentsHeading = h('h3', null, 'Comments');
      const commentList = h('ul', { class: 'comment-list', 'data-testid': 'comment-list' });
      const commentError = formError();
      const formatter = new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: state.user.timezone,
      });

      function drawComments() {
        commentsHeading.textContent = `Comments (${comments.length})`;
        commentList.replaceChildren(
          ...(comments.length
            ? comments.map((comment) =>
                h(
                  'li',
                  { class: 'comment', 'data-testid': 'comment' },
                  h(
                    'div',
                    { class: 'comment-header' },
                    h('span', { class: 'comment-author' }, state.user.name),
                    h('time', { class: 'muted', datetime: comment.createdAt }, formatter.format(new Date(comment.createdAt))),
                    readOnly
                      ? null
                      : h(
                          'button',
                          {
                            type: 'button',
                            class: 'btn btn-small btn-danger-outline',
                            'aria-label': 'Delete comment',
                            onclick: () => removeComment(comment),
                          },
                          'Delete',
                        ),
                  ),
                  h('p', { class: 'comment-body' }, comment.body),
                ),
              )
            : [h('li', { class: 'muted' }, 'No comments yet.')]),
        );
      }

      function syncCount() {
        task.commentCount = comments.length;
        drawTasks();
      }

      async function removeComment(comment) {
        commentError.hidden = true;
        try {
          await api('DELETE', `/api/comments/${comment.id}`);
        } catch (err) {
          commentError.textContent = err.message;
          commentError.hidden = false;
          return;
        }
        comments = comments.filter((candidate) => candidate.id !== comment.id);
        drawComments();
        syncCount();
      }

      const form = h(
        'form',
        { class: 'stack', 'data-testid': 'task-form' },
        taskFields(task, { idPrefix: 'edit-task', disabled: readOnly }),
        formError(),
        readOnly
          ? null
          : h(
              'div',
              { class: 'button-row between' },
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-danger-outline',
                  onclick: async () => {
                    if (await deleteTask(task)) overlay.close();
                    else showErrors(form, new Error(pageError.textContent));
                  },
                },
                'Delete task',
              ),
              h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save changes'),
            ),
      );
      onSubmit(form, async (formData) => {
        const result = await api('PATCH', `/api/tasks/${task.id}`, taskBody(formData));
        Object.assign(task, result.task);
        drawTasks();
        overlay.close();
      });

      let commentForm = null;
      if (!readOnly) {
        commentForm = h(
          'form',
          { class: 'stack', 'data-testid': 'comment-form' },
          field({ label: 'Add a comment', name: 'body', type: 'textarea', id: 'new-comment', attrs: { rows: 2, maxlength: 5000 } }),
          h('div', { class: 'button-row end' }, h('button', { type: 'submit', class: 'btn' }, 'Add comment')),
        );
        onSubmit(commentForm, async (formData) => {
          commentError.hidden = true;
          const result = await api('POST', `/api/tasks/${task.id}/comments`, { body: formData.get('body') });
          comments.push(result.comment);
          commentForm.reset();
          drawComments();
          syncCount();
        });
      }

      drawComments();
      const overlay = openOverlay(
        'drawer',
        readOnly ? 'Task details' : 'Edit task',
        h(
          'div',
          { class: 'stack' },
          readOnly ? h('p', { class: 'notice' }, 'This project is archived, so this task is read-only.') : null,
          form,
          h('section', { class: 'stack comments' }, commentsHeading, commentList, commentError, commentForm),
        ),
      );

      api('GET', `/api/tasks/${task.id}/comments`)
        .then((result) => {
          comments = result.comments;
          drawComments();
        })
        .catch((err) => {
          commentError.textContent = err.message;
          commentError.hidden = false;
        });
    }

    /* ---- page assembly ---- */

    let newTaskForm = null;
    if (!readOnly) {
      newTaskForm = h(
        'form',
        { class: 'card stack new-task', id: 'new-task-form', 'aria-labelledby': 'new-task-heading' },
        h('h2', { id: 'new-task-heading' }, 'New task'),
        taskFields({ title: '', description: '', status: 'todo', priority: 'medium', dueDate: '', tags: [] }, { idPrefix: 'new-task' }),
        formError(),
        h('div', { class: 'button-row end' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Add task')),
      );
      onSubmit(newTaskForm, async (formData) => {
        const result = await api('POST', `/api/projects/${projectId}/tasks`, taskBody(formData));
        tasks.unshift(result.task);
        newTaskForm.reset();
        newTaskForm.elements.status.value = 'todo';
        newTaskForm.elements.priority.value = 'medium';
        drawTasks();
        newTaskForm.elements.title.focus();
      });
    }

    const searchInput = h('input', {
      type: 'search',
      id: 'task-search',
      name: 'search',
      placeholder: 'Title, description, or tag',
      autocomplete: 'off',
      oninput: () => {
        query = searchInput.value;
        drawTasks();
      },
    });

    function prefSelect(id, label, key, options) {
      const select = h(
        'select',
        {
          id,
          value: prefs[key],
          onchange: () => {
            prefs[key] = select.value;
            savePrefs(projectId, prefs);
            drawTasks();
          },
        },
        options.map(([value, text]) => h('option', { value }, text)),
      );
      return h('div', { class: 'field' }, h('label', { for: id }, label), select);
    }

    const toolbar = h(
      'div',
      { class: 'toolbar' },
      h('div', { class: 'field toolbar-search' }, h('label', { for: 'task-search' }, 'Search tasks'), searchInput),
      prefSelect('filter-status', 'Filter by status', 'status', [['', 'All statuses'], ...STATUSES]),
      prefSelect('filter-priority', 'Filter by priority', 'priority', [['', 'All priorities'], ...PRIORITIES]),
      prefSelect('sort-by', 'Sort by', 'sort', SORTS),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'View'), viewToggle),
    );

    const headerActions = [];
    if (!readOnly) {
      headerActions.push(
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: () => openProjectModal({ project, onSaved: () => render() }),
          },
          'Edit project',
        ),
      );
    }
    headerActions.push(
      h(
        'button',
        { type: 'button', class: 'btn', onclick: () => projectAction(() => setArchived(project, !readOnly)) },
        readOnly ? 'Restore project' : 'Archive project',
      ),
      h('a', { class: 'btn', href: `/api/projects/${projectId}/export.csv`, download: '' }, 'Export CSV'),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn-danger-outline',
          onclick: () => openDeleteProjectModal({ project, onDeleted: () => navigate('/dashboard') }),
        },
        'Delete project',
      ),
    );

    drawViewToggle();
    drawTasks();
    mount(
      project.name,
      h('p', { class: 'breadcrumb' }, h('a', { href: '/dashboard' }, '← Dashboard')),
      h(
        'div',
        { class: 'project-header' },
        h(
          'div',
          { class: 'project-heading' },
          h('h1', null, project.name, readOnly ? h('span', { class: 'badge badge-muted' }, 'Archived') : null),
          project.description ? h('p', { class: 'muted project-description' }, project.description) : null,
        ),
        h('div', { class: 'button-row' }, headerActions),
      ),
      readOnly
        ? h(
            'p',
            { class: 'notice', 'data-testid': 'archived-notice' },
            'This project is archived and read-only. Restore it to add or change tasks and comments.',
          )
        : null,
      pageError,
      newTaskForm,
      h(
        'section',
        { class: 'stack', 'aria-labelledby': 'tasks-heading' },
        h('h2', { id: 'tasks-heading' }, 'Tasks'),
        toolbar,
        readOnly
          ? null
          : h(
              'p',
              { class: 'muted shortcuts' },
              'Shortcuts: ',
              h('kbd', null, '/'),
              ' search, ',
              h('kbd', null, 'n'),
              ' new task, ',
              h('kbd', null, 'Esc'),
              ' close.',
            ),
        countEl,
        tasksEl,
      ),
    );
  }

  /* ---------------------------------------------------------------- */
  /* Settings                                                          */
  /* ---------------------------------------------------------------- */

  function timezoneOptions(current) {
    let zones = [];
    try {
      zones = Intl.supportedValuesOf('timeZone');
    } catch {
      /* older browsers: fall back to the saved value and UTC */
    }
    return [...new Set(['UTC', ...zones, current])].sort((a, b) => (a === 'UTC' ? -1 : b === 'UTC' ? 1 : a.localeCompare(b)));
  }

  function avatarProblem(file) {
    if (!file) return 'Choose a PNG or JPEG image to upload.';
    if (!AVATAR_TYPES.includes(file.type)) return 'Avatar must be a PNG or JPEG image.';
    if (file.size > AVATAR_MAX_BYTES) return 'Avatar must be 2 MB or smaller.';
    return null;
  }

  function settingsView() {
    const user = state.user;

    /* ---- profile ---- */
    const saved = h('p', { class: 'success', role: 'status', 'data-testid': 'settings-status' });
    const profileForm = h(
      'form',
      { class: 'card stack', 'aria-labelledby': 'profile-heading', 'data-testid': 'profile-form' },
      h('h2', { id: 'profile-heading' }, 'Profile'),
      field({ label: 'Display name', name: 'name', id: 'settings-name', value: user.name, attrs: { maxlength: 100, autocomplete: 'name' } }),
      field({
        label: 'Timezone',
        name: 'timezone',
        type: 'select',
        id: 'settings-timezone',
        options: timezoneOptions(user.timezone).map((zone) => [zone, zone]),
        value: user.timezone,
        hint: 'Used to decide when tasks become overdue.',
      }),
      formError(),
      h('div', { class: 'button-row' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save changes'), saved),
    );
    profileForm.addEventListener('input', () => {
      saved.textContent = '';
    });
    onSubmit(profileForm, async (data) => {
      saved.textContent = '';
      const result = await api('PATCH', '/api/settings', { name: data.get('name'), timezone: data.get('timezone') });
      state.user = result.user;
      refreshHeader();
      saved.textContent = 'Settings saved.';
    });

    /* ---- avatar ---- */
    const preview = h('div', { class: 'avatar-preview', 'data-testid': 'avatar-preview' }, avatarNode(user, 'avatar avatar-large'));
    const avatarError = h('p', { class: 'field-error', id: 'avatar-error', role: 'alert', 'data-testid': 'avatar-error', hidden: true });
    const avatarStatus = h('p', { class: 'success', role: 'status', 'data-testid': 'avatar-status' });
    const fileInput = h('input', {
      type: 'file',
      id: 'avatar-file',
      name: 'avatar',
      accept: 'image/png,image/jpeg',
      'aria-describedby': 'avatar-hint avatar-error',
    });

    function setAvatarError(message) {
      avatarError.textContent = message || '';
      avatarError.hidden = !message;
      if (message) fileInput.setAttribute('aria-invalid', 'true');
      else fileInput.removeAttribute('aria-invalid');
    }

    fileInput.addEventListener('change', () => {
      avatarStatus.textContent = '';
      setAvatarError(fileInput.files[0] ? avatarProblem(fileInput.files[0]) : null);
    });

    const avatarForm = h(
      'form',
      { class: 'card stack', 'aria-labelledby': 'avatar-heading', 'data-testid': 'avatar-form' },
      h('h2', { id: 'avatar-heading' }, 'Profile avatar'),
      h(
        'div',
        { class: 'avatar-row' },
        preview,
        h(
          'div',
          { class: 'field' },
          h('label', { for: 'avatar-file' }, 'Avatar image'),
          fileInput,
          h('p', { class: 'hint', id: 'avatar-hint' }, 'PNG or JPEG, up to 2 MB.'),
          avatarError,
        ),
      ),
      h('div', { class: 'button-row' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Upload avatar'), avatarStatus),
    );
    avatarForm.setAttribute('novalidate', '');
    avatarForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (avatarForm.dataset.busy) return;
      avatarStatus.textContent = '';
      const file = fileInput.files[0];
      const problem = avatarProblem(file);
      if (problem) return setAvatarError(problem);
      setAvatarError(null);
      avatarForm.dataset.busy = 'true';
      try {
        const result = await api('POST', '/api/settings/avatar', file, file.type);
        state.user = result.user;
        refreshHeader();
        preview.replaceChildren(avatarNode(state.user, 'avatar avatar-large'));
        fileInput.value = '';
        avatarStatus.textContent = 'Avatar updated.';
      } catch (err) {
        setAvatarError(err.message);
      } finally {
        delete avatarForm.dataset.busy;
      }
    });

    mount(
      'Settings',
      h('h1', null, 'Settings'),
      h('p', { class: 'muted' }, `Signed in as ${user.email}`),
      h('div', { class: 'settings-grid' }, profileForm, avatarForm),
    );
  }

  render();
})();
