import { api } from './api.js';
import { confirmDialog, field, formValues, h, onSubmit, openDialog, toast } from './dom.js';
import { checkTask, detailFields } from './task-fields.js';

/**
 * Task details, editing and comments.
 * onSaved(task) and onDeleted(task) tell the page what changed.
 */
export function openTaskDrawer({ task, readOnly, timezone, onSaved, onDeleted }) {
  const form = h('form', null,
    h('fieldset', { class: 'task-fields', disabled: readOnly },
      field({ label: 'Title', name: 'title', value: task.title, autocomplete: 'off', wide: true }),
      detailFields(task)),
    !readOnly && h('div', { class: 'form-actions' },
      h('button', { class: 'button primary' }, 'Save task'),
      h('button', { type: 'button', class: 'button quiet danger-text', onClick: remove }, 'Delete task')));
  const snapshot = () => JSON.stringify(formValues(form));
  const original = snapshot();

  if (!readOnly) {
    onSubmit(form, async (values) => {
      checkTask(values);
      const result = await api.patch(`/tasks/${task.id}`, values);
      dialog.close();
      onSaved(result.task, 'Task saved');
    });
  }

  async function remove() {
    const confirmed = await confirmDialog({
      title: `Delete “${task.title}”?`,
      message: 'This permanently deletes the task and its comments. You can’t undo it.',
      action: 'Delete task',
    });
    if (!confirmed) return;
    try {
      await api.delete(`/tasks/${task.id}`);
      dialog.close();
      onDeleted(task);
    } catch (err) {
      toast(err.message);
    }
  }

  // ---- Comments

  let comments = null;
  const heading = h('h3', { id: 'comments-heading' }, 'Comments');
  const list = h('ul', { class: 'comment-list' });
  const posted = new Intl.DateTimeFormat('en-US', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' });

  function commentsChanged() {
    renderComments();
    task.comment_count = comments.length;
    onSaved(task);
  }

  function renderComments() {
    heading.textContent = `Comments (${comments.length})`;
    list.replaceChildren(...(comments.length
      ? comments.map((c) => h('li', null,
        h('div', { class: 'comment-head' },
          h('time', { datetime: c.created_at }, posted.format(new Date(c.created_at))),
          !readOnly && h('button', {
            type: 'button', class: 'button quiet danger-text', 'aria-label': 'Delete comment', onClick: () => removeComment(c),
          }, 'Delete')),
        h('p', null, c.body)))
      : [h('li', { class: 'comment-empty' }, 'No comments yet.')]));
  }

  async function removeComment(comment) {
    const confirmed = await confirmDialog({
      title: 'Delete this comment?', message: 'You can’t undo it.', action: 'Delete comment',
    });
    if (!confirmed) return;
    try {
      await api.delete(`/comments/${comment.id}`);
      comments = comments.filter((c) => c !== comment);
      commentsChanged();
    } catch (err) {
      toast(err.message);
    }
  }

  const loading = api.get(`/tasks/${task.id}/comments`).then((result) => {
    comments = result.comments;
    renderComments();
  }).catch((err) => list.replaceChildren(h('li', { class: 'form-error' }, err.message)));

  const commentForm = !readOnly && onSubmit(h('form', { class: 'stack' },
    field({ label: 'Add a comment', name: 'body', type: 'textarea', rows: 2 }),
    h('div', { class: 'form-actions' }, h('button', { class: 'button' }, 'Add comment'))),
  async ({ body }) => {
    if (!body.trim()) {
      throw Object.assign(new Error(), { fields: { body: 'Write a comment first.' } });
    }
    const { comment } = await api.post(`/tasks/${task.id}/comments`, { body });
    commentForm.reset();
    await loading;
    if (!comments) return;
    if (!comments.some((c) => c.id === comment.id)) comments.push(comment);
    commentsChanged();
  });

  const dialog = openDialog({
    title: readOnly ? 'Task' : 'Edit task',
    kind: 'drawer',
    // A stray click outside must not throw away typing. Escape and Close always work.
    canDismiss: () => snapshot() === original && !commentForm?.elements?.body.value,
    build: () => h('div', { class: 'drawer-body' },
      form,
      h('section', { class: 'comments', 'aria-labelledby': 'comments-heading' }, heading, list, commentForm)),
  });
}
