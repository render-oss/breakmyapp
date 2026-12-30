import { field } from './dom.js';
import { PRIORITIES, PRIORITY_LABELS, STATUSES, STATUS_LABELS, dueDateError } from './shared.js';

export const statusOptions = STATUSES.map((s) => [s, STATUS_LABELS[s]]);
export const priorityOptions = PRIORITIES.map((p) => [p, PRIORITY_LABELS[p]]);

/** Every task field except the title, shared by the new-task form and the drawer. */
export const detailFields = (task = {}) => [
  field({ label: 'Description', name: 'description', type: 'textarea', value: task.description, optional: true, wide: true }),
  field({ label: 'Status', name: 'status', type: 'select', options: statusOptions, value: task.status ?? 'todo' }),
  field({ label: 'Priority', name: 'priority', type: 'select', options: priorityOptions, value: task.priority ?? 'medium' }),
  field({
    label: 'Tags', name: 'tags', value: task.tags?.join(', '), optional: true, autocomplete: 'off',
    hint: 'Separate with commas.',
  }),
  field({
    label: 'Due date', name: 'due_date', value: task.due_date, optional: true, autocomplete: 'off',
    placeholder: 'YYYY-MM-DD', maxlength: 10, hint: 'Type it as YYYY-MM-DD.',
  }),
];

/** Catches the common mistakes before a request is made. The server checks everything again. */
export function checkTask(values) {
  const fields = {};
  if (!values.title.trim()) fields.title = 'Title is required.';
  const dateError = dueDateError(values.due_date.trim());
  if (dateError) fields.due_date = dateError;
  const [message] = Object.values(fields);
  if (message) throw Object.assign(new Error(message), { fields });
}
