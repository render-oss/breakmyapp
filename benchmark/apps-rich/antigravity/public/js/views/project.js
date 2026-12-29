import {
  apiRequest,
  escapeHtml,
  formatCommentCount,
  formatPriorityLabel,
  formatStatusLabel,
  formatTimestamp,
  validateDueDateClient,
} from '../api.js';

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
const COLUMNS = [
  { status: 'todo', label: 'Todo' },
  { status: 'in_progress', label: 'In Progress' },
  { status: 'done', label: 'Done' },
];

function getStorageKey(userId, projectId) {
  return `sprintdesk_proj_prefs_${userId}_${projectId}`;
}

function loadPreferences(userId, projectId) {
  const defaults = {
    view: 'list',
    q: '',
    status: 'all',
    priority: 'all',
    sort: 'due_date',
  };

  let saved = {};
  try {
    const raw = localStorage.getItem(getStorageKey(userId, projectId));
    if (raw) saved = JSON.parse(raw) || {};
  } catch {
    saved = {};
  }

  const params = new URLSearchParams(window.location.search);
  const pick = (key, allowed) => {
    const fromUrl = params.get(key);
    const candidate = fromUrl !== null ? fromUrl : saved[key];
    if (!allowed) return typeof candidate === 'string' ? candidate : defaults[key];
    return allowed.includes(candidate) ? candidate : defaults[key];
  };

  return {
    view: pick('view', ['list', 'board']),
    q: pick('q', null),
    status: pick('status', ['all', 'todo', 'in_progress', 'done']),
    priority: pick('priority', ['all', 'low', 'medium', 'high']),
    sort: pick('sort', ['due_date', 'priority', 'newest']),
  };
}

function savePreferences(userId, projectId, prefs) {
  try {
    localStorage.setItem(getStorageKey(userId, projectId), JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }

  const params = new URLSearchParams();
  if (prefs.view !== 'list') params.set('view', prefs.view);
  if (prefs.q) params.set('q', prefs.q);
  if (prefs.status !== 'all') params.set('status', prefs.status);
  if (prefs.priority !== 'all') params.set('priority', prefs.priority);
  if (prefs.sort !== 'due_date') params.set('sort', prefs.sort);

  const query = params.toString();
  const nextUrl = `/projects/${projectId}${query ? `?${query}` : ''}`;
  window.history.replaceState({}, '', nextUrl);
}

export async function renderProjectView(container, ctx, projectId) {
  const user = ctx.getUser();
  const prefs = loadPreferences(user.id, projectId);
  let project = null;
  let tasks = [];
  let draggedTaskId = null;

  container.innerHTML = `<div class="card"><div class="card-body">Loading project…</div></div>`;

  function getFilteredAndSortedTasks() {
    const query = prefs.q.trim().toLowerCase();
    const filtered = tasks.filter((t) => {
      if (prefs.status !== 'all' && t.status !== prefs.status) return false;
      if (prefs.priority !== 'all' && t.priority !== prefs.priority) return false;
      if (query) {
        const hay = `${t.title} ${t.description} ${t.tags}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (prefs.sort === 'due_date') {
        if (a.due_date && b.due_date) {
          if (a.due_date !== b.due_date) return a.due_date.localeCompare(b.due_date);
        } else if (a.due_date && !b.due_date) {
          return -1;
        } else if (!a.due_date && b.due_date) {
          return 1;
        }
        return b.created_at.localeCompare(a.created_at) || b.id - a.id;
      }
      if (prefs.sort === 'priority') {
        const diff = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
        if (diff !== 0) return diff;
        return b.created_at.localeCompare(a.created_at) || b.id - a.id;
      }
      // newest
      const cmp = b.created_at.localeCompare(a.created_at);
      return cmp !== 0 ? cmp : b.id - a.id;
    });

    return filtered;
  }

  async function loadProject() {
    const data = await apiRequest(`/api/projects/${projectId}`);
    project = data.project;
    tasks = data.tasks;
    savePreferences(user.id, projectId, prefs);
    drawShell();
    renderTasksArea();
  }

  function showPageError(msg) {
    const box = container.querySelector('#project-page-error');
    if (box) {
      box.textContent = msg;
      box.hidden = false;
    }
  }

  function clearPageError() {
    const box = container.querySelector('#project-page-error');
    if (box) box.hidden = true;
  }

  function openEditProjectModal() {
    const bodyHtml = `
      <div id="edit-proj-error" class="alert alert-error" role="alert" hidden></div>
      <form id="edit-proj-form" novalidate>
        <div class="form-group">
          <label class="form-label" for="edit-proj-name">Project name</label>
          <input class="input" id="edit-proj-name" name="name" type="text" required value="${escapeHtml(project.name)}" />
        </div>
        <div class="form-group">
          <label class="form-label" for="edit-proj-desc">Description (optional)</label>
          <textarea class="textarea" id="edit-proj-desc" name="description">${escapeHtml(project.description)}</textarea>
        </div>
      </form>
    `;
    const footerHtml = `
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="submit" form="edit-proj-form" class="btn btn-primary" id="edit-proj-submit">Save changes</button>
    `;

    const modalEl = ctx.openModal({ title: 'Edit project', bodyHtml, footerHtml });
    const form = modalEl.querySelector('#edit-proj-form');
    const errBox = modalEl.querySelector('#edit-proj-error');
    const submitBtn = modalEl.querySelector('#edit-proj-submit');
    modalEl.querySelector('#edit-proj-name').focus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.hidden = true;
      const name = form.name.value.trim();
      const description = form.description.value.trim();
      if (!name) {
        errBox.textContent = 'Project name is required.';
        errBox.hidden = false;
        return;
      }
      submitBtn.disabled = true;
      try {
        const res = await apiRequest(`/api/projects/${project.id}`, {
          method: 'PATCH',
          body: { name, description },
        });
        project = res.project;
        ctx.closeModal();
        drawShell();
        renderTasksArea();
      } catch (err) {
        errBox.textContent = err.message || 'Failed to update project.';
        errBox.hidden = false;
        submitBtn.disabled = false;
      }
    });
  }

  function openDeleteProjectModal() {
    const bodyHtml = `
      <div id="del-proj-error" class="alert alert-error" role="alert" hidden></div>
      <p style="margin:0 0 8px;">
        Are you sure you want to permanently delete <strong>${escapeHtml(project.name)}</strong>?
      </p>
      <p style="margin:0;color:var(--text-muted);font-size:14px;">
        All tasks and comments in this project will be permanently removed.
      </p>
    `;
    const footerHtml = `
      <button type="button" class="btn" data-close-modal id="cancel-delete-project">Cancel</button>
      <button type="button" class="btn btn-danger" id="confirm-delete-project">Delete permanently</button>
    `;

    const modalEl = ctx.openModal({ title: 'Delete project', bodyHtml, footerHtml });
    const confirmBtn = modalEl.querySelector('#confirm-delete-project');
    const errBox = modalEl.querySelector('#del-proj-error');

    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      errBox.hidden = true;
      try {
        await apiRequest(`/api/projects/${project.id}`, { method: 'DELETE' });
        ctx.closeModal();
        ctx.navigate('/dashboard');
      } catch (err) {
        errBox.textContent = err.message || 'Failed to delete project.';
        errBox.hidden = false;
        confirmBtn.disabled = false;
      }
    });
  }

  async function toggleArchiveProject() {
    clearPageError();
    try {
      const res = await apiRequest(`/api/projects/${project.id}`, {
        method: 'PATCH',
        body: { archived: !project.archived },
      });
      project = res.project;
      drawShell();
      renderTasksArea();
    } catch (err) {
      showPageError(err.message || 'Failed to update project archive status.');
    }
  }

  async function handleStatusChange(taskId, nextStatus) {
    if (project.archived) return;
    const task = tasks.find((t) => t.id === taskId);
    if (!task || task.status === nextStatus) return;

    const prevStatus = task.status;
    task.status = nextStatus;
    renderTasksArea();

    try {
      const res = await apiRequest(`/api/tasks/${taskId}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      const idx = tasks.findIndex((t) => t.id === taskId);
      if (idx !== -1) tasks[idx] = res.task;
      renderTasksArea();
    } catch (err) {
      task.status = prevStatus;
      renderTasksArea();
      showPageError(err.message || 'Failed to update task status.');
    }
  }

  async function handleDeleteTask(taskId) {
    if (project.archived) return;
    clearPageError();
    try {
      await apiRequest(`/api/tasks/${taskId}`, { method: 'DELETE' });
      tasks = tasks.filter((t) => t.id !== taskId);
      renderTasksArea();
    } catch (err) {
      showPageError(err.message || 'Failed to delete task.');
    }
  }

  async function openTaskDrawer(taskId) {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const readOnly = project.archived;

    const bodyHtml = `
      <div id="task-drawer-error" class="alert alert-error" role="alert" hidden></div>
      ${
        readOnly
          ? `
        <div class="alert alert-warning">
          This project is archived and read-only. Restore the project to edit tasks or comments.
        </div>
        <div class="form-group">
          <div class="form-label">Title</div>
          <div>${escapeHtml(task.title)}</div>
        </div>
        <div class="form-group">
          <div class="form-label">Description</div>
          <div style="white-space:pre-wrap;color:var(--text-muted);">${escapeHtml(task.description || '—')}</div>
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <div class="form-label">Status</div>
            <div><span class="badge badge-${task.status}">${escapeHtml(formatStatusLabel(task.status))}</span></div>
          </div>
          <div class="form-group">
            <div class="form-label">Priority</div>
            <div><span class="badge badge-${task.priority}">${escapeHtml(formatPriorityLabel(task.priority))}</span></div>
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <div class="form-label">Due date</div>
            <div>${escapeHtml(task.due_date || '—')} ${task.is_overdue ? '<span class="badge badge-overdue">Overdue</span>' : ''}</div>
          </div>
          <div class="form-group">
            <div class="form-label">Tags</div>
            <div>${escapeHtml(task.tags || '—')}</div>
          </div>
        </div>
      `
          : `
        <form id="edit-task-form" novalidate>
          <div class="form-group">
            <label class="form-label" for="edit-task-title">Title</label>
            <input class="input" id="edit-task-title" name="title" type="text" required value="${escapeHtml(task.title)}" />
          </div>
          <div class="form-group">
            <label class="form-label" for="edit-task-desc">Description</label>
            <textarea class="textarea" id="edit-task-desc" name="description">${escapeHtml(task.description)}</textarea>
          </div>
          <div class="form-row-2">
            <div class="form-group">
              <label class="form-label" for="edit-task-status">Status</label>
              <select class="select" id="edit-task-status" name="status">
                <option value="todo" ${task.status === 'todo' ? 'selected' : ''}>Todo</option>
                <option value="in_progress" ${task.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
                <option value="done" ${task.status === 'done' ? 'selected' : ''}>Done</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label" for="edit-task-priority">Priority</label>
              <select class="select" id="edit-task-priority" name="priority">
                <option value="low" ${task.priority === 'low' ? 'selected' : ''}>Low</option>
                <option value="medium" ${task.priority === 'medium' ? 'selected' : ''}>Medium</option>
                <option value="high" ${task.priority === 'high' ? 'selected' : ''}>High</option>
              </select>
            </div>
          </div>
          <div class="form-row-2">
            <div class="form-group">
              <label class="form-label" for="edit-task-due">Due date (YYYY-MM-DD)</label>
              <input class="input" id="edit-task-due" name="due_date" type="text" inputmode="numeric" placeholder="YYYY-MM-DD" value="${escapeHtml(task.due_date || '')}" />
            </div>
            <div class="form-group">
              <label class="form-label" for="edit-task-tags">Tags (comma-separated)</label>
              <input class="input" id="edit-task-tags" name="tags" type="text" placeholder="frontend, sprint-1" value="${escapeHtml(task.tags || '')}" />
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn btn-danger-outline btn-sm" id="drawer-delete-task">Delete task</button>
            <button type="submit" class="btn btn-primary" id="edit-task-submit">Save task</button>
          </div>
        </form>
      `
      }

      <section class="comments-section" aria-label="Task comments">
        <h3 class="comments-heading" id="drawer-comments-heading">Comments (${task.comment_count})</h3>
        <div id="comment-error" class="alert alert-error" role="alert" hidden></div>
        <div id="comments-list" class="comments-list">
          <div style="font-size:13px;color:var(--text-subtle);">Loading comments…</div>
        </div>
        ${
          readOnly
            ? ''
            : `
          <form id="add-comment-form" novalidate>
            <div class="form-group">
              <label class="form-label" for="new-comment-body">Add a comment</label>
              <textarea class="textarea" id="new-comment-body" name="body" placeholder="Write a comment…" style="min-height:64px;"></textarea>
            </div>
            <button type="submit" class="btn btn-primary btn-sm" id="add-comment-submit">Add comment</button>
          </form>
        `
        }
      </section>
    `;

    const drawerEl = ctx.openModal({
      title: readOnly ? 'Task details' : 'Edit task',
      bodyHtml,
      footerHtml: `<button type="button" class="btn" data-close-modal>Close</button>`,
      drawer: true,
    });

    const commentsListEl = drawerEl.querySelector('#comments-list');
    const commentsHeadingEl = drawerEl.querySelector('#drawer-comments-heading');
    const commentErrorEl = drawerEl.querySelector('#comment-error');
    const drawerErrorEl = drawerEl.querySelector('#task-drawer-error');

    let comments = [];

    function renderComments() {
      commentsHeadingEl.textContent = `Comments (${comments.length})`;
      if (comments.length === 0) {
        commentsListEl.innerHTML = `<div style="font-size:13px;color:var(--text-subtle);">No comments yet.</div>`;
        return;
      }
      commentsListEl.innerHTML = comments
        .map(
          (c) => `
        <div class="comment-item" data-comment-id="${c.id}">
          <div class="comment-item-head">
            <span>${escapeHtml(formatTimestamp(c.created_at, ctx.getUser().timezone))}</span>
            ${
              readOnly
                ? ''
                : `<button type="button" class="btn btn-ghost btn-sm" data-delete-comment="${c.id}" style="color:var(--danger);padding:2px 6px;">Delete</button>`
            }
          </div>
          <p class="comment-body">${escapeHtml(c.body)}</p>
        </div>
      `
        )
        .join('');

      commentsListEl.querySelectorAll('[data-delete-comment]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const cid = Number(btn.getAttribute('data-delete-comment'));
          commentErrorEl.hidden = true;
          btn.disabled = true;
          try {
            const res = await apiRequest(`/api/comments/${cid}`, { method: 'DELETE' });
            comments = comments.filter((c) => c.id !== cid);
            const t = tasks.find((item) => item.id === taskId);
            if (t) t.comment_count = res.comment_count;
            renderComments();
            renderTasksArea();
          } catch (err) {
            commentErrorEl.textContent = err.message || 'Failed to delete comment.';
            commentErrorEl.hidden = false;
            btn.disabled = false;
          }
        });
      });
    }

    if (!readOnly) {
      const editForm = drawerEl.querySelector('#edit-task-form');
      const saveBtn = drawerEl.querySelector('#edit-task-submit');
      const delBtn = drawerEl.querySelector('#drawer-delete-task');

      editForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        drawerErrorEl.hidden = true;
        const title = editForm.title.value.trim();
        const description = editForm.description.value.trim();
        const status = editForm.status.value;
        const priority = editForm.priority.value;
        const tags = editForm.tags.value;
        const dueRaw = editForm.due_date.value.trim();

        if (!title) {
          drawerErrorEl.textContent = 'Task title is required.';
          drawerErrorEl.hidden = false;
          return;
        }
        const dueCheck = validateDueDateClient(dueRaw);
        if (!dueCheck.ok) {
          drawerErrorEl.textContent = dueCheck.error;
          drawerErrorEl.hidden = false;
          return;
        }

        saveBtn.disabled = true;
        try {
          const res = await apiRequest(`/api/tasks/${taskId}`, {
            method: 'PATCH',
            body: { title, description, status, priority, tags, due_date: dueCheck.value || null },
          });
          const idx = tasks.findIndex((t) => t.id === taskId);
          if (idx !== -1) tasks[idx] = res.task;
          renderTasksArea();
          ctx.closeModal();
        } catch (err) {
          drawerErrorEl.textContent = err.message || 'Failed to save task.';
          drawerErrorEl.hidden = false;
          saveBtn.disabled = false;
        }
      });

      delBtn.addEventListener('click', async () => {
        delBtn.disabled = true;
        drawerErrorEl.hidden = true;
        try {
          await apiRequest(`/api/tasks/${taskId}`, { method: 'DELETE' });
          tasks = tasks.filter((t) => t.id !== taskId);
          ctx.closeModal();
          renderTasksArea();
        } catch (err) {
          drawerErrorEl.textContent = err.message || 'Failed to delete task.';
          drawerErrorEl.hidden = false;
          delBtn.disabled = false;
        }
      });

      const addCommentForm = drawerEl.querySelector('#add-comment-form');
      const addCommentBtn = drawerEl.querySelector('#add-comment-submit');
      addCommentForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        commentErrorEl.hidden = true;
        const body = addCommentForm.body.value.trim();
        if (!body) {
          commentErrorEl.textContent = 'Comment cannot be empty.';
          commentErrorEl.hidden = false;
          return;
        }
        addCommentBtn.disabled = true;
        try {
          const res = await apiRequest(`/api/tasks/${taskId}/comments`, {
            method: 'POST',
            body: { body },
          });
          comments.push(res.comment);
          const t = tasks.find((item) => item.id === taskId);
          if (t) t.comment_count = res.comment_count;
          addCommentForm.body.value = '';
          renderComments();
          renderTasksArea();
        } catch (err) {
          commentErrorEl.textContent = err.message || 'Failed to add comment.';
          commentErrorEl.hidden = false;
        } finally {
          addCommentBtn.disabled = false;
        }
      });
    }

    try {
      const res = await apiRequest(`/api/tasks/${taskId}/comments`);
      comments = res.comments;
      renderComments();
    } catch (err) {
      commentsListEl.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message || 'Failed to load comments.')}</div>`;
    }
  }

  function renderTaskBadges(task) {
    const tagsHtml = task.tags_list
      .map((tag) => `<span class="tag-chip">#${escapeHtml(tag)}</span>`)
      .join('');
    const dueHtml = task.due_date
      ? `<span class="${task.is_overdue ? 'badge badge-overdue' : 'badge badge-neutral'}">${
          task.is_overdue ? 'Overdue · ' : 'Due '
        }${escapeHtml(task.due_date)}</span>`
      : '';
    return { tagsHtml, dueHtml };
  }

  function renderTasksArea() {
    const area = container.querySelector('#tasks-view-area');
    if (!area) return;

    const visible = getFilteredAndSortedTasks();
    const readOnly = project.archived;

    if (prefs.view === 'list') {
      if (visible.length === 0) {
        area.innerHTML = `
          <div class="empty-state">
            <h3>No tasks match</h3>
            <p>${
              tasks.length === 0
                ? 'Add your first task above to get started.'
                : 'Try adjusting your search or filter criteria.'
            }</p>
          </div>
        `;
        return;
      }

      area.innerHTML = `
        <div class="task-list" data-view="list">
          ${visible
            .map((task) => {
              const { tagsHtml, dueHtml } = renderTaskBadges(task);
              return `
                <article class="task-row" data-task-id="${task.id}">
                  <div class="task-row-main">
                    <div class="task-row-title-line">
                      <button type="button" class="task-title-btn" data-open-task="${task.id}">
                        ${escapeHtml(task.title)}
                      </button>
                      <span class="badge badge-${task.status}">${escapeHtml(formatStatusLabel(task.status))}</span>
                      <span class="badge badge-${task.priority}">${escapeHtml(formatPriorityLabel(task.priority))}</span>
                      ${dueHtml}
                    </div>
                    ${
                      task.description
                        ? `<p class="task-desc">${escapeHtml(task.description)}</p>`
                        : ''
                    }
                    <div class="task-meta">
                      <span data-task-comment-count="${task.id}">${escapeHtml(formatCommentCount(task.comment_count))}</span>
                      ${tagsHtml}
                    </div>
                  </div>
                  <div class="task-row-actions">
                    <button type="button" class="btn btn-sm" data-open-task="${task.id}">
                      ${readOnly ? 'View' : 'Edit &amp; comments'}
                    </button>
                    ${
                      readOnly
                        ? ''
                        : `<button type="button" class="btn btn-sm btn-danger-outline" data-delete-task="${task.id}">Delete</button>`
                    }
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      `;
    } else {
      area.innerHTML = `
        <div class="board-grid" data-view="board">
          ${COLUMNS.map((col) => {
            const colTasks = visible.filter((t) => t.status === col.status);
            return `
              <section class="board-column" data-column-status="${col.status}" aria-label="${col.label} column">
                <div class="board-column-header">
                  <h2 class="board-column-title">${escapeHtml(col.label)}</h2>
                  <span class="badge badge-neutral">${colTasks.length}</span>
                </div>
                <div class="board-column-body">
                  ${
                    colTasks.length === 0
                      ? `<div class="board-empty">${readOnly ? 'No tasks' : 'Drop tasks here'}</div>`
                      : colTasks
                          .map((task) => {
                            const { tagsHtml, dueHtml } = renderTaskBadges(task);
                            return `
                              <article
                                class="board-card"
                                data-task-id="${task.id}"
                                draggable="${readOnly ? 'false' : 'true'}"
                              >
                                <button type="button" class="task-title-btn" data-open-task="${task.id}">
                                  ${escapeHtml(task.title)}
                                </button>
                                ${
                                  task.description
                                    ? `<p class="task-desc" style="margin:0;">${escapeHtml(task.description)}</p>`
                                    : ''
                                }
                                <div class="task-meta">
                                  <span class="badge badge-${task.priority}">${escapeHtml(formatPriorityLabel(task.priority))}</span>
                                  ${dueHtml}
                                  ${tagsHtml}
                                </div>
                                <div class="board-card-footer">
                                  <span data-task-comment-count="${task.id}">${escapeHtml(formatCommentCount(task.comment_count))}</span>
                                  <div style="display:flex;gap:6px;">
                                    <button type="button" class="btn btn-sm btn-ghost" data-open-task="${task.id}">
                                      ${readOnly ? 'View' : 'Edit'}
                                    </button>
                                    ${
                                      readOnly
                                        ? ''
                                        : `<button type="button" class="btn btn-sm btn-ghost" data-delete-task="${task.id}" style="color:var(--danger);">Delete</button>`
                                    }
                                  </div>
                                </div>
                              </article>
                            `;
                          })
                          .join('')
                  }
                </div>
              </section>
            `;
          }).join('')}
        </div>
      `;

      if (!readOnly) {
        area.querySelectorAll('.board-card').forEach((card) => {
          card.addEventListener('dragstart', (e) => {
            const id = Number(card.getAttribute('data-task-id'));
            draggedTaskId = id;
            card.classList.add('dragging');
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', String(id));
            }
          });
          card.addEventListener('dragend', () => {
            card.classList.remove('dragging');
            draggedTaskId = null;
            area.querySelectorAll('.board-column.drop-target').forEach((c) => c.classList.remove('drop-target'));
          });
        });

        area.querySelectorAll('.board-column').forEach((colEl) => {
          const colStatus = colEl.getAttribute('data-column-status');
          colEl.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            colEl.classList.add('drop-target');
          });
          colEl.addEventListener('dragleave', (e) => {
            if (!colEl.contains(e.relatedTarget)) {
              colEl.classList.remove('drop-target');
            }
          });
          colEl.addEventListener('drop', (e) => {
            e.preventDefault();
            colEl.classList.remove('drop-target');
            const rawId = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || draggedTaskId;
            const id = Number(rawId);
            if (id) {
              handleStatusChange(id, colStatus);
            }
          });
        });
      }
    }

    area.querySelectorAll('[data-open-task]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-open-task'));
        openTaskDrawer(id);
      });
    });

    area.querySelectorAll('[data-delete-task]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-delete-task'));
        handleDeleteTask(id);
      });
    });
  }

  function drawShell() {
    const readOnly = project.archived;
    container.innerHTML = `
      <div class="breadcrumb">
        <a href="/dashboard" data-link>← Back to Dashboard</a>
      </div>

      <div class="page-header">
        <div style="min-width:0;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <h1 class="page-title">${escapeHtml(project.name)}</h1>
            ${readOnly ? '<span class="badge badge-archived">Archived</span>' : ''}
          </div>
          ${
            project.description
              ? `<p class="page-subtitle">${escapeHtml(project.description)}</p>`
              : ''
          }
        </div>
        <div class="page-actions">
          <a href="/api/projects/${project.id}/export.csv" download class="btn btn-sm" id="export-csv-btn">Export CSV</a>
          <button type="button" class="btn btn-sm" id="proj-edit-btn">Edit project</button>
          <button type="button" class="btn btn-sm" id="proj-archive-btn">
            ${readOnly ? 'Restore' : 'Archive'}
          </button>
          <button type="button" class="btn btn-sm btn-danger-outline" id="proj-delete-btn">Delete</button>
        </div>
      </div>

      <div id="project-page-error" class="alert alert-error" role="alert" hidden></div>

      ${
        readOnly
          ? `
        <div class="archived-banner" role="status">
          <span><strong>Read-only project:</strong> Archived projects cannot be modified until restored.</span>
          <button type="button" class="btn btn-sm btn-primary" id="banner-restore-btn">Restore project</button>
        </div>
      `
          : `
        <section class="composer-card" aria-label="Create new task">
          <div class="composer-header">
            <h2 class="composer-title">New task</h2>
            <span class="shortcut-hint">Press <kbd>n</kbd> to add · <kbd>/</kbd> to search</span>
          </div>
          <div id="new-task-error" class="alert alert-error" role="alert" hidden></div>
          <form id="new-task-form" novalidate>
            <div class="composer-grid">
              <div class="composer-span-2">
                <label class="form-label" for="new-task-title">Title</label>
                <input class="input" id="new-task-title" name="title" type="text" required placeholder="Task title" />
              </div>
              <div>
                <label class="form-label" for="new-task-status">Status</label>
                <select class="select" id="new-task-status" name="status">
                  <option value="todo">Todo</option>
                  <option value="in_progress">In Progress</option>
                  <option value="done">Done</option>
                </select>
              </div>
              <div>
                <label class="form-label" for="new-task-priority">Priority</label>
                <select class="select" id="new-task-priority" name="priority">
                  <option value="low">Low</option>
                  <option value="medium" selected>Medium</option>
                  <option value="high">High</option>
                </select>
              </div>
              <div class="composer-span-2">
                <label class="form-label" for="new-task-desc">Description (optional)</label>
                <input class="input" id="new-task-desc" name="description" type="text" placeholder="Optional details" />
              </div>
              <div>
                <label class="form-label" for="new-task-tags">Tags</label>
                <input class="input" id="new-task-tags" name="tags" type="text" placeholder="api, sprint-2" />
              </div>
              <div>
                <label class="form-label" for="new-task-due">Due date</label>
                <input class="input" id="new-task-due" name="due_date" type="text" inputmode="numeric" placeholder="YYYY-MM-DD" />
              </div>
            </div>
            <div class="composer-footer">
              <button type="submit" class="btn btn-primary btn-sm" id="new-task-submit">Add task</button>
            </div>
          </form>
        </section>
      `
      }

      <section class="toolbar" aria-label="Task view, search, filters, and sort">
        <div class="segmented" role="group" aria-label="Switch view">
          <button
            type="button"
            class="segmented-btn ${prefs.view === 'list' ? 'active' : ''}"
            data-view-mode="list"
            aria-pressed="${prefs.view === 'list'}"
          >
            List
          </button>
          <button
            type="button"
            class="segmented-btn ${prefs.view === 'board' ? 'active' : ''}"
            data-view-mode="board"
            aria-pressed="${prefs.view === 'board'}"
          >
            Board
          </button>
        </div>

        <div class="toolbar-controls">
          <input
            type="search"
            class="input search-input"
            id="task-search-input"
            placeholder="Search title, description, or tag (/)"
            aria-label="Search tasks"
            value="${escapeHtml(prefs.q)}"
          />
          <select class="select filter-select" id="task-filter-status" aria-label="Filter by status">
            <option value="all" ${prefs.status === 'all' ? 'selected' : ''}>All statuses</option>
            <option value="todo" ${prefs.status === 'todo' ? 'selected' : ''}>Todo</option>
            <option value="in_progress" ${prefs.status === 'in_progress' ? 'selected' : ''}>In Progress</option>
            <option value="done" ${prefs.status === 'done' ? 'selected' : ''}>Done</option>
          </select>
          <select class="select filter-select" id="task-filter-priority" aria-label="Filter by priority">
            <option value="all" ${prefs.priority === 'all' ? 'selected' : ''}>All priorities</option>
            <option value="high" ${prefs.priority === 'high' ? 'selected' : ''}>High priority</option>
            <option value="medium" ${prefs.priority === 'medium' ? 'selected' : ''}>Medium priority</option>
            <option value="low" ${prefs.priority === 'low' ? 'selected' : ''}>Low priority</option>
          </select>
          <select class="select filter-select" id="task-sort" aria-label="Sort tasks">
            <option value="due_date" ${prefs.sort === 'due_date' ? 'selected' : ''}>Sort: Due date</option>
            <option value="priority" ${prefs.sort === 'priority' ? 'selected' : ''}>Sort: Priority</option>
            <option value="newest" ${prefs.sort === 'newest' ? 'selected' : ''}>Sort: Newest</option>
          </select>
        </div>
      </section>

      <div id="tasks-view-area"></div>
    `;

    // Header actions
    container.querySelector('#proj-edit-btn').addEventListener('click', openEditProjectModal);
    container.querySelector('#proj-archive-btn').addEventListener('click', toggleArchiveProject);
    container.querySelector('#proj-delete-btn').addEventListener('click', openDeleteProjectModal);

    const bannerRestore = container.querySelector('#banner-restore-btn');
    if (bannerRestore) {
      bannerRestore.addEventListener('click', toggleArchiveProject);
    }

    // View toggle
    container.querySelectorAll('[data-view-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextView = btn.getAttribute('data-view-mode');
        if (nextView && nextView !== prefs.view) {
          prefs.view = nextView;
          savePreferences(user.id, projectId, prefs);
          container.querySelectorAll('[data-view-mode]').forEach((b) => {
            const active = b.getAttribute('data-view-mode') === prefs.view;
            b.classList.toggle('active', active);
            b.setAttribute('aria-pressed', String(active));
          });
          renderTasksArea();
        }
      });
    });

    // Search / Filter / Sort listeners
    const searchInput = container.querySelector('#task-search-input');
    searchInput.addEventListener('input', () => {
      prefs.q = searchInput.value;
      savePreferences(user.id, projectId, prefs);
      renderTasksArea();
    });

    const statusSelect = container.querySelector('#task-filter-status');
    statusSelect.addEventListener('change', () => {
      prefs.status = statusSelect.value;
      savePreferences(user.id, projectId, prefs);
      renderTasksArea();
    });

    const prioritySelect = container.querySelector('#task-filter-priority');
    prioritySelect.addEventListener('change', () => {
      prefs.priority = prioritySelect.value;
      savePreferences(user.id, projectId, prefs);
      renderTasksArea();
    });

    const sortSelect = container.querySelector('#task-sort');
    sortSelect.addEventListener('change', () => {
      prefs.sort = sortSelect.value;
      savePreferences(user.id, projectId, prefs);
      renderTasksArea();
    });

    // New Task Composer
    const newTaskForm = container.querySelector('#new-task-form');
    if (newTaskForm) {
      const errorBox = container.querySelector('#new-task-error');
      const submitBtn = container.querySelector('#new-task-submit');

      newTaskForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        errorBox.hidden = true;
        const title = newTaskForm.title.value.trim();
        const description = newTaskForm.description.value.trim();
        const status = newTaskForm.status.value;
        const priority = newTaskForm.priority.value;
        const tags = newTaskForm.tags.value;
        const dueRaw = newTaskForm.due_date.value.trim();

        if (!title) {
          errorBox.textContent = 'Task title is required.';
          errorBox.hidden = false;
          return;
        }
        const dueCheck = validateDueDateClient(dueRaw);
        if (!dueCheck.ok) {
          errorBox.textContent = dueCheck.error;
          errorBox.hidden = false;
          return;
        }

        submitBtn.disabled = true;
        try {
          const res = await apiRequest(`/api/projects/${project.id}/tasks`, {
            method: 'POST',
            body: {
              title,
              description,
              status,
              priority,
              tags,
              due_date: dueCheck.value || null,
            },
          });
          tasks.unshift(res.task);
          newTaskForm.reset();
          newTaskForm.priority.value = 'medium';
          renderTasksArea();
        } catch (err) {
          errorBox.textContent = err.message || 'Failed to create task.';
          errorBox.hidden = false;
        } finally {
          submitBtn.disabled = false;
        }
      });
    }
  }

  try {
    await loadProject();
  } catch (err) {
    container.innerHTML = `
      <div class="breadcrumb"><a href="/dashboard" data-link>← Back to Dashboard</a></div>
      <div class="alert alert-error" role="alert">${escapeHtml(err.message || 'Project not found.')}</div>
    `;
  }
}
