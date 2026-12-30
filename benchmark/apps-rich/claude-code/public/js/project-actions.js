import { api } from './api.js';
import { confirmDialog, field, h, onSubmit, openDialog, plural } from './dom.js';

/** Create or edit a project. Resolves to the saved project, or null if closed. */
export function projectDialog(project) {
  return new Promise((resolve) => {
    let saved = null;
    openDialog({
      title: project ? 'Edit project' : 'New project',
      canDismiss: () => false,
      build: (close) => onSubmit(h('form', { class: 'stack' },
        field({ label: 'Project name', name: 'name', value: project?.name, autofocus: true, autocomplete: 'off' }),
        field({ label: 'Description', name: 'description', type: 'textarea', value: project?.description, optional: true }),
        h('div', { class: 'form-actions' },
          h('button', { class: 'button primary' }, project ? 'Save changes' : 'Create project'),
          h('button', { type: 'button', class: 'button', onClick: close }, 'Cancel'))),
      async (values) => {
        const result = project
          ? await api.patch(`/projects/${project.id}`, values)
          : await api.post('/projects', values);
        saved = result.project;
        close();
      }),
      onClose: () => resolve(saved),
    });
  });
}

/** Asks first. Resolves to true once the project is gone. */
export async function deleteProject(project, taskCount) {
  const confirmed = await confirmDialog({
    title: `Delete “${project.name}”?`,
    message: taskCount
      ? `This permanently deletes the project, its ${plural(taskCount, 'task')} and all their comments. You can’t undo it.`
      : 'This permanently deletes the project. You can’t undo it.',
    action: 'Delete project',
  });
  if (confirmed) await api.delete(`/projects/${project.id}`);
  return confirmed;
}

export const setArchived = (project, archived) => api.patch(`/projects/${project.id}`, { archived });
