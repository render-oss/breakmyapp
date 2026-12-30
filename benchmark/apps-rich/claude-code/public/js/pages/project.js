import { api } from '../api.js';
import { field, h, icon, onSubmit, plural, segmented, toast } from '../dom.js';
import { deleteProject, projectDialog, setArchived } from '../project-actions.js';
import { PRIORITIES, PRIORITY_LABELS, STATUSES, STATUS_LABELS } from '../shared.js';
import { openTaskDrawer } from '../task-drawer.js';
import { checkTask, detailFields, priorityOptions, statusOptions } from '../task-fields.js';

const SORTS = [['newest', 'Newest'], ['due', 'Due date'], ['priority', 'Priority']];
const CHOICES = {
  view: ['list', 'board'],
  status: ['', ...STATUSES],
  priority: ['', ...PRIORITIES],
  sort: SORTS.map(([key]) => key),
};

/** View, filters and sort, remembered per user and project. */
function loadPrefs(key) {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(key)) ?? {};
  } catch {
    // Unreadable preferences fall back to the defaults.
  }
  const prefs = { search: typeof saved.search === 'string' ? saved.search : '' };
  for (const [name, allowed] of Object.entries(CHOICES)) {
    prefs[name] = allowed.includes(saved[name]) ? saved[name] : allowed[0];
  }
  return prefs;
}

const byNewest = (a, b) => b.id - a.id;
const SORTERS = {
  newest: byNewest,
  // Tasks without a due date go last.
  due: (a, b) => (a.due_date ?? '9999-99').localeCompare(b.due_date ?? '9999-99') || byNewest(a, b),
  priority: (a, b) => PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) || byNewest(a, b),
};

export async function projectPage({ id, user, navigate, shortcuts, setTitle }) {
  let { project, tasks } = await api.get(`/projects/${id}`);
  const prefsKey = `baton:${user.id}:${id}`;
  const prefs = loadPrefs(prefsKey);
  const page = h('div', { class: 'page project-page' });
  const results = h('div', { class: 'results' });
  const count = h('p', { class: 'result-count', role: 'status' });
  let search;
  let dragged = null;

  const setPref = (name, value) => {
    prefs[name] = value;
    try {
      localStorage.setItem(prefsKey, JSON.stringify(prefs));
    } catch {
      // Private browsing can refuse storage. The page still works without it.
    }
    renderResults();
  };

  // ---- Tasks

  function matches(task) {
    const q = prefs.search.trim().toLowerCase();
    return (!prefs.status || task.status === prefs.status)
      && (!prefs.priority || task.priority === prefs.priority)
      && (!q || [task.title, task.description, ...task.tags].some((text) => text.toLowerCase().includes(q)));
  }

  /** Puts a saved task into the list and says so if the filters now hide it. */
  function store(task, message) {
    const index = tasks.findIndex((t) => t.id === task.id);
    if (index < 0) tasks.push(task);
    else tasks[index] = task;
    renderResults();
    if (message) toast(matches(task) ? message : `${message}. Your filters are hiding it.`);
  }

  async function setStatus(task, status) {
    if (task.status === status) return;
    const previous = task;
    const moved = { ...task, status, overdue: status === 'done' ? false : task.overdue };
    store(moved); // Shown at once, and put back if the server refuses.
    const current = () => tasks.find((t) => t.id === task.id);
    try {
      const result = await api.patch(`/tasks/${task.id}`, { status });
      if (current() === moved) store(result.task);
      if (!matches(result.task)) toast(`Moved to ${STATUS_LABELS[status]}. Your filters are hiding it.`);
    } catch (err) {
      if (current() === moved) store(previous);
      toast(err.message);
    }
  }

  const openTask = (task) => openTaskDrawer({
    task,
    readOnly: project.archived,
    timezone: user.timezone,
    onSaved: store,
    onDeleted: (gone) => {
      tasks = tasks.filter((t) => t.id !== gone.id);
      renderResults();
      toast('Task deleted');
    },
  });

  function taskParts(task) {
    const open = () => openTask(task);
    return {
      // Not a <button>: Firefox won't start dragging a card from inside one.
      title: h('span', {
        class: 'task-title', role: 'button', tabindex: 0, 'data-focus': `title-${task.id}`,
        onClick: open,
        onKeydown: (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          open();
        },
      }, task.title),
      tags: task.tags.length > 0 && h('ul', { class: 'tags', 'aria-label': 'Tags' }, task.tags.map((t) => h('li', null, t))),
      priority: h('span', { class: `priority is-${task.priority}` },
        h('span', { class: 'bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
        PRIORITY_LABELS[task.priority], h('span', { class: 'sr-only' }, ' priority')),
      due: task.due_date && h('span', { class: `due${task.overdue ? ' overdue' : ''}` },
        task.overdue && icon('alert'), `${task.overdue ? 'Overdue' : 'Due'} ${task.due_date}`),
      comments: h('span', { class: 'comment-count', title: plural(task.comment_count, 'comment') },
        icon('comment'), task.comment_count,
        h('span', { class: 'sr-only' }, task.comment_count === 1 ? ' comment' : ' comments')),
      status: project.archived
        ? h('span', { class: `status-text is-${task.status}` }, STATUS_LABELS[task.status])
        : h('select', {
          class: `status-select is-${task.status}`, 'aria-label': `Status of ${task.title}`,
          'data-focus': `status-${task.id}`, value: task.status,
          onChange: (e) => setStatus(task, e.target.value),
        }, statusOptions.map(([value, text]) => h('option', { value }, text))),
    };
  }

  /** Opens the task from anywhere on its row or card except its own controls. */
  const surfaceClick = (task) => (event) => {
    if (event.target.closest('select, [role=button]') || getSelection().toString()) return;
    openTask(task);
  };

  function listView(visible) {
    return h('ul', { class: 'task-list' }, visible.map((task) => {
      const p = taskParts(task);
      return h('li', { class: 'task-row', 'data-task': task.id, onClick: surfaceClick(task) },
        h('div', { class: 'task-main' }, p.title,
          task.description && h('p', { class: 'task-description' }, task.description), p.tags),
        h('div', { class: 'task-meta' }, p.priority, p.due || h('span', { class: 'due' }), p.comments),
        p.status);
    }));
  }

  function boardView(visible) {
    return h('div', { class: 'board' }, STATUSES.map((status) => {
      const items = visible.filter((t) => t.status === status);
      const column = h('section', { class: `column is-${status}`, 'data-status': status, 'aria-label': STATUS_LABELS[status] },
        h('h2', null, STATUS_LABELS[status], h('span', { class: 'column-count' }, items.length)),
        items.length
          ? h('ul', null, items.map((task) => {
            const p = taskParts(task);
            const card = h('li', {
              class: 'card', draggable: project.archived ? null : 'true', 'data-task': task.id, onClick: surfaceClick(task),
              onDragstart: (e) => {
                dragged = task.id;
                e.dataTransfer.setData('text/plain', task.title);
                e.dataTransfer.effectAllowed = 'move';
                card.classList.add('is-dragging');
              },
              onDragend: () => {
                dragged = null;
                card.classList.remove('is-dragging');
              },
            }, p.title, p.tags, h('div', { class: 'card-meta' }, p.priority, p.due, p.comments), p.status);
            return card;
          }))
          : h('p', { class: 'column-empty' },
            prefs.status && prefs.status !== status ? 'Hidden by the status filter' : 'No tasks'));
      if (!project.archived) {
        column.addEventListener('dragover', (e) => {
          if (dragged === null) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          column.classList.add('is-target');
        });
        column.addEventListener('dragleave', (e) => {
          if (!column.contains(e.relatedTarget)) column.classList.remove('is-target');
        });
        column.addEventListener('drop', (e) => {
          if (dragged === null) return;
          e.preventDefault();
          column.classList.remove('is-target');
          const task = tasks.find((t) => t.id === dragged);
          dragged = null;
          if (task) setStatus(task, status);
        });
      }
      return column;
    }));
  }

  function renderResults() {
    const visible = tasks.filter(matches).sort(SORTERS[prefs.sort]);
    const filtered = Boolean(prefs.search.trim() || prefs.status || prefs.priority);
    count.textContent = filtered ? `${visible.length} of ${plural(tasks.length, 'task')}` : plural(tasks.length, 'task');

    const focusKey = document.activeElement?.dataset.focus;
    if (!tasks.length) {
      results.replaceChildren(h('div', { class: 'empty' }, h('p', null, project.archived
        ? 'This project has no tasks.'
        : 'No tasks yet. Type a title above and press Enter to add the first one.')));
    } else if (!visible.length) {
      results.replaceChildren(h('div', { class: 'empty' },
        h('p', null, 'No tasks match your search and filters.'),
        h('button', { type: 'button', class: 'button', onClick: clearFilters }, 'Clear search and filters')));
    } else {
      results.replaceChildren(prefs.view === 'board' ? boardView(visible) : listView(visible));
    }
    if (focusKey) results.querySelector(`[data-focus="${focusKey}"]`)?.focus();
  }

  function clearFilters() {
    Object.assign(prefs, { search: '', status: '', priority: '' });
    setPref('search', '');
    renderPage();
    search.focus();
  }

  // ---- Page furniture

  function composer() {
    const details = h('div', { class: 'task-fields', id: 'new-task-details', hidden: true }, detailFields());
    const toggle = h('button', {
      type: 'button', class: 'button quiet', 'aria-expanded': 'false', 'aria-controls': 'new-task-details',
      onClick: () => showDetails(details.hidden),
    }, 'Add details');
    const showDetails = (open) => {
      details.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Hide details' : 'Add details';
    };
    const title = field({
      label: 'New task', name: 'title', id: 'new-task-title', placeholder: 'What needs doing?', autocomplete: 'off',
      'aria-keyshortcuts': 'n',
    });
    const form = h('form', { class: 'composer' },
      h('div', { class: 'composer-main' }, title,
        h('div', { class: 'composer-buttons' }, h('button', { class: 'button primary' }, 'Add task'), toggle)),
      details);
    form.addEventListener('invalid-fields', (e) => {
      if (e.detail.some((name) => name !== 'title')) showDetails(true);
    });
    onSubmit(form, async (values) => {
      checkTask(values);
      const { task } = await api.post(`/projects/${id}/tasks`, values);
      form.reset();
      store(task, 'Task added');
      form.elements.title.focus();
    });
    shortcuts.n = () => form.elements.title.focus();
    return form;
  }

  function toolbar() {
    const filter = (label, name, options) => h('div', { class: 'filter' },
      h('label', { for: `filter-${name}` }, label),
      h('select', { id: `filter-${name}`, value: prefs[name], onChange: (e) => setPref(name, e.target.value) },
        options.map(([value, text]) => h('option', { value }, text))));
    search = h('input', {
      type: 'search', id: 'task-search', value: prefs.search, placeholder: 'Title, description or tag',
      autocomplete: 'off', 'aria-keyshortcuts': '/', onInput: (e) => setPref('search', e.target.value),
    });
    shortcuts['/'] = () => search.focus();
    return h('div', { class: 'toolbar', role: 'search' },
      h('div', { class: 'filter filter-search' }, h('label', { for: 'task-search' }, 'Search tasks'), search),
      filter('Status', 'status', [['', 'All statuses'], ...statusOptions]),
      filter('Priority', 'priority', [['', 'All priorities'], ...priorityOptions.toReversed()]),
      filter('Sort by', 'sort', SORTS));
  }

  /** Runs a project action and redraws the page with the result. */
  const act = async (action, message) => {
    try {
      const next = await action();
      if (!next) return;
      project = next;
      renderPage();
      toast(message);
    } catch (err) {
      toast(err.message);
    }
  };
  const archive = (archived) => act(async () => (await setArchived(project, archived)).project,
    archived ? 'Project archived' : 'Project restored');

  async function remove() {
    try {
      if (!(await deleteProject(project, tasks.length))) return;
      navigate('/dashboard');
      toast('Project deleted');
    } catch (err) {
      toast(err.message);
    }
  }

  function renderPage() {
    setTitle(project.name);
    delete shortcuts.n;
    const button = (text, onClick, className = '') =>
      h('button', { type: 'button', class: `button ${className}`, onClick }, text);
    page.replaceChildren(
      h('a', { class: 'back', href: '/dashboard' }, icon('back'), 'Dashboard'),
      h('div', { class: 'page-head project-head' },
        h('div', null,
          h('h1', null, project.name),
          project.description && h('p', { class: 'project-description' }, project.description)),
        h('div', { class: 'head-actions' },
          h('a', { class: 'button', href: `/api/projects/${id}/export.csv`, download: '' }, 'Export CSV'),
          !project.archived && button('Edit', () => act(() => projectDialog(project), 'Project saved')),
          !project.archived && button('Archive', () => archive(true)),
          button('Delete', remove, 'danger-text'))),
      project.archived
        ? h('div', { class: 'archived-banner' },
          h('p', null, h('strong', null, 'Archived. '), 'This project is read-only until you restore it.'),
          button('Restore project', () => archive(false), 'primary'))
        : composer(),
      toolbar(),
      h('div', { class: 'results-head' }, count,
        segmented({
          label: 'View', options: [['list', 'List'], ['board', 'Board']], value: prefs.view,
          onChange: (value) => setPref('view', value),
        })),
      results,
      h('p', { class: 'shortcuts' }, 'Shortcuts: ', h('kbd', null, '/'), ' search',
        !project.archived && [', ', h('kbd', null, 'n'), ' new task'], ', ', h('kbd', null, 'Esc'), ' close'));
    renderResults();
  }

  renderPage();
  return page;
}
