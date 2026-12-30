import { api } from '../api.js';
import { h, icon, plural, segmented, toast } from '../dom.js';
import { deleteProject, projectDialog, setArchived } from '../project-actions.js';

export async function dashboardPage({ navigate, query }) {
  let data = await api.get('/dashboard');
  let show = query.get('show') === 'archived' ? 'archived' : 'active';

  const summary = h('dl', { class: 'summary' });
  const list = h('div');

  /** Runs an action, then refreshes counts and list from the server. */
  const act = async (action, message) => {
    try {
      if ((await action()) === false) return;
      data = await api.get('/dashboard');
      update();
      if (message) toast(message);
    } catch (err) {
      toast(err.message);
    }
  };

  async function create() {
    const project = await projectDialog();
    if (project) navigate(`/projects/${project.id}`);
  }

  function projectRow(p) {
    const total = p.open_count + p.done_count;
    const action = (text, onClick, className = '') =>
      h('button', { type: 'button', class: `button quiet ${className}`, 'aria-label': `${text} ${p.name}`, onClick }, text);
    return h('li', { class: 'project-row' },
      h('div', { class: 'project-main' },
        h('h3', null, h('a', { href: `/projects/${p.id}` }, p.name)),
        p.description && h('p', { class: 'project-description' }, p.description)),
      h('div', { class: 'project-progress' },
        h('p', { class: 'project-counts' },
          h('span', null, h('strong', null, p.open_count), ' open'),
          h('span', null, h('strong', null, p.done_count), ' completed'),
          p.overdue_count > 0 && h('span', { class: 'overdue' }, icon('alert'), `${p.overdue_count} overdue`)),
        h('progress', { max: total || 1, value: p.done_count, 'aria-label': `${p.done_count} of ${plural(total, 'task')} completed` })),
      h('div', { class: 'project-actions' },
        !p.archived && action('Edit', () => act(async () => Boolean(await projectDialog(p)), 'Project saved')),
        p.archived
          ? action('Restore', () => act(() => setArchived(p, false), 'Project restored'))
          : action('Archive', () => act(() => setArchived(p, true), 'Project archived')),
        action('Delete', () => act(() => deleteProject(p, total), 'Project deleted'), 'danger-text')));
  }

  function update() {
    const s = data.summary;
    const cell = (label, value, alert) => h('div', { class: alert ? 'is-alert' : null },
      h('dt', null, alert && icon('alert'), label), h('dd', null, value));
    summary.replaceChildren(
      cell('Active projects', s.active_projects),
      cell('Open tasks', s.open_tasks),
      cell('Completed tasks', s.completed_tasks),
      cell('Overdue tasks', s.overdue_tasks, s.overdue_tasks > 0));

    const projects = data.projects.filter((p) => p.archived === (show === 'archived'));
    if (projects.length) list.replaceChildren(h('ul', { class: 'project-list' }, projects.map(projectRow)));
    else if (show === 'archived') {
      list.replaceChildren(h('div', { class: 'empty' },
        h('p', null, 'No archived projects. Archive a project to set it aside without losing anything.')));
    } else {
      list.replaceChildren(h('div', { class: 'empty' },
        h('p', null, data.projects.length
          ? 'No active projects. Start a new one, or restore one from Archived.'
          : 'No projects yet. Create one to start adding tasks.'),
        h('button', { type: 'button', class: 'button primary', onClick: create }, 'Create project')));
    }
  }
  update();

  return h('div', { class: 'page' },
    h('div', { class: 'page-head' },
      h('h1', null, 'Dashboard'),
      h('button', { type: 'button', class: 'button primary', onClick: create }, 'New project')),
    summary,
    h('p', { class: 'summary-note' }, 'Task counts cover active projects.'),
    h('div', { class: 'section-head' },
      h('h2', null, 'Projects'),
      segmented({
        label: 'Show projects',
        options: [['active', 'Active'], ['archived', 'Archived']],
        value: show,
        onChange: (value) => {
          show = value;
          history.replaceState(null, '', value === 'archived' ? '/dashboard?show=archived' : '/dashboard');
          update();
        },
      })),
    list);
}
