import { apiRequest, escapeHtml } from '../api.js';

export async function renderDashboardView(container, ctx) {
  let filterStatus = 'active';
  let dashboardData = null;

  container.innerHTML = `<div class="card"><div class="card-body">Loading dashboard…</div></div>`;

  async function loadData() {
    dashboardData = await apiRequest('/api/dashboard');
    draw();
  }

  function openProjectModal(existingProject = null) {
    const isEdit = Boolean(existingProject);
    const bodyHtml = `
      <div id="project-modal-error" class="alert alert-error" role="alert" hidden></div>
      <form id="project-modal-form" novalidate>
        <div class="form-group">
          <label class="form-label" for="project-name-input">Project name</label>
          <input
            class="input"
            id="project-name-input"
            name="name"
            type="text"
            required
            placeholder="e.g. Q1 Mobile Release"
            value="${escapeHtml(existingProject ? existingProject.name : '')}"
          />
        </div>
        <div class="form-group">
          <label class="form-label" for="project-desc-input">Description (optional)</label>
          <textarea
            class="textarea"
            id="project-desc-input"
            name="description"
            placeholder="Goals, sprint scope, or notes"
          >${escapeHtml(existingProject ? existingProject.description : '')}</textarea>
        </div>
      </form>
    `;

    const footerHtml = `
      <button type="button" class="btn" data-close-modal>Cancel</button>
      <button type="submit" form="project-modal-form" class="btn btn-primary" id="project-modal-submit">
        ${isEdit ? 'Save changes' : 'Create project'}
      </button>
    `;

    const modalEl = ctx.openModal({
      title: isEdit ? 'Edit project' : 'New project',
      bodyHtml,
      footerHtml,
    });

    const form = modalEl.querySelector('#project-modal-form');
    const errorBox = modalEl.querySelector('#project-modal-error');
    const submitBtn = modalEl.querySelector('#project-modal-submit');
    modalEl.querySelector('#project-name-input').focus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      const name = form.name.value.trim();
      const description = form.description.value.trim();

      if (!name) {
        errorBox.textContent = 'Project name is required.';
        errorBox.hidden = false;
        return;
      }

      submitBtn.disabled = true;
      try {
        if (isEdit) {
          await apiRequest(`/api/projects/${existingProject.id}`, {
            method: 'PATCH',
            body: { name, description },
          });
        } else {
          await apiRequest('/api/projects', {
            method: 'POST',
            body: { name, description },
          });
        }
        ctx.closeModal();
        await loadData();
      } catch (err) {
        errorBox.textContent = err.message || 'Failed to save project.';
        errorBox.hidden = false;
        submitBtn.disabled = false;
      }
    });
  }

  function openDeleteProjectModal(project) {
    const bodyHtml = `
      <div id="delete-modal-error" class="alert alert-error" role="alert" hidden></div>
      <p style="margin:0 0 8px;">
        Are you sure you want to permanently delete <strong>${escapeHtml(project.name)}</strong>?
      </p>
      <p style="margin:0;color:var(--text-muted);font-size:14px;">
        All tasks and comments in this project will be permanently removed. This cannot be undone.
      </p>
    `;

    const footerHtml = `
      <button type="button" class="btn" data-close-modal id="cancel-delete-project">Cancel</button>
      <button type="button" class="btn btn-danger" id="confirm-delete-project">Delete permanently</button>
    `;

    const modalEl = ctx.openModal({
      title: 'Delete project',
      bodyHtml,
      footerHtml,
    });

    const confirmBtn = modalEl.querySelector('#confirm-delete-project');
    const errorBox = modalEl.querySelector('#delete-modal-error');

    confirmBtn.addEventListener('click', async () => {
      errorBox.hidden = true;
      confirmBtn.disabled = true;
      try {
        await apiRequest(`/api/projects/${project.id}`, { method: 'DELETE' });
        ctx.closeModal();
        await loadData();
      } catch (err) {
        errorBox.textContent = err.message || 'Failed to delete project.';
        errorBox.hidden = false;
        confirmBtn.disabled = false;
      }
    });
  }

  async function toggleArchive(project) {
    try {
      await apiRequest(`/api/projects/${project.id}`, {
        method: 'PATCH',
        body: { archived: !project.archived },
      });
      await loadData();
    } catch (err) {
      const errBanner = container.querySelector('#dashboard-error');
      if (errBanner) {
        errBanner.textContent = err.message || 'Failed to update project status.';
        errBanner.hidden = false;
      }
    }
  }

  function draw() {
    if (!dashboardData) return;
    const { summary, projects } = dashboardData;
    const activeList = projects.filter((p) => !p.archived);
    const archivedList = projects.filter((p) => p.archived);
    const visibleProjects = filterStatus === 'archived' ? archivedList : activeList;

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Dashboard</h1>
          <p class="page-subtitle">
            Welcome back, ${escapeHtml(ctx.getUser().full_name)}.
          </p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn btn-primary" id="new-project-btn">+ New project</button>
        </div>
      </div>

      <div id="dashboard-error" class="alert alert-error" role="alert" hidden></div>

      <section class="stats-grid" aria-label="Workspace summary">
        <div class="stat-card" data-stat="active-projects">
          <div class="stat-label">Active projects</div>
          <div class="stat-value">${summary.active_projects}</div>
          <div class="stat-meta">${summary.archived_projects} archived</div>
        </div>
        <div class="stat-card" data-stat="open-tasks">
          <div class="stat-label">Open tasks</div>
          <div class="stat-value">${summary.open_tasks}</div>
          <div class="stat-meta">Todo &amp; In Progress</div>
        </div>
        <div class="stat-card" data-stat="completed-tasks">
          <div class="stat-label">Completed tasks</div>
          <div class="stat-value">${summary.completed_tasks}</div>
          <div class="stat-meta">Marked Done</div>
        </div>
        <div class="stat-card" data-stat="overdue-tasks">
          <div class="stat-label">Overdue tasks</div>
          <div class="stat-value ${summary.overdue_tasks > 0 ? 'overdue' : ''}">${summary.overdue_tasks}</div>
          <div class="stat-meta">${escapeHtml(summary.today)} (${escapeHtml(summary.timezone)})</div>
        </div>
      </section>

      <section aria-label="Projects">
        <div class="section-bar">
          <h2 class="section-title">Projects</h2>
          <div class="segmented" role="group" aria-label="Filter projects by status">
            <button
              type="button"
              class="segmented-btn ${filterStatus === 'active' ? 'active' : ''}"
              data-project-filter="active"
              aria-pressed="${filterStatus === 'active'}"
            >
              Active (${activeList.length})
            </button>
            <button
              type="button"
              class="segmented-btn ${filterStatus === 'archived' ? 'active' : ''}"
              data-project-filter="archived"
              aria-pressed="${filterStatus === 'archived'}"
            >
              Archived (${archivedList.length})
            </button>
          </div>
        </div>

        ${
          visibleProjects.length === 0
            ? `
          <div class="empty-state">
            <h3>No ${filterStatus} projects</h3>
            <p>
              ${
                filterStatus === 'active'
                  ? 'Create a project to start tracking sprint tasks.'
                  : 'Archived projects will appear here and remain read-only until restored.'
              }
            </p>
          </div>
        `
            : `
          <div class="projects-grid">
            ${visibleProjects
              .map(
                (p) => `
              <article class="project-card" data-project-id="${p.id}">
                <div class="project-card-head">
                  <h3 class="project-card-title">
                    <a href="/projects/${p.id}" data-link>${escapeHtml(p.name)}</a>
                  </h3>
                  ${
                    p.archived
                      ? '<span class="badge badge-archived">Archived</span>'
                      : '<span class="badge badge-in_progress">Active</span>'
                  }
                </div>
                ${
                  p.description
                    ? `<p class="project-card-desc">${escapeHtml(p.description)}</p>`
                    : '<p class="project-card-desc" style="color:var(--text-subtle);">No description</p>'
                }
                <div class="project-counts">
                  <span class="badge badge-neutral" data-project-open-count="${p.id}">${p.open_tasks_count} open</span>
                  <span class="badge badge-done" data-project-completed-count="${p.id}">${p.completed_tasks_count} completed</span>
                  ${
                    p.overdue_tasks_count > 0
                      ? `<span class="badge badge-overdue">${p.overdue_tasks_count} overdue</span>`
                      : ''
                  }
                </div>
                <div class="project-card-actions">
                  <a href="/projects/${p.id}" data-link class="btn btn-sm btn-primary">Open</a>
                  <button type="button" class="btn btn-sm" data-edit-project="${p.id}">Edit</button>
                  <button type="button" class="btn btn-sm" data-archive-project="${p.id}">
                    ${p.archived ? 'Restore' : 'Archive'}
                  </button>
                  <button type="button" class="btn btn-sm btn-danger-outline" data-delete-project="${p.id}">
                    Delete
                  </button>
                </div>
              </article>
            `
              )
              .join('')}
          </div>
        `
        }
      </section>
    `;

    container.querySelector('#new-project-btn').addEventListener('click', () => {
      openProjectModal(null);
    });

    container.querySelectorAll('[data-project-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filterStatus = btn.getAttribute('data-project-filter');
        draw();
      });
    });

    container.querySelectorAll('[data-edit-project]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-edit-project'));
        const proj = projects.find((p) => p.id === id);
        if (proj) openProjectModal(proj);
      });
    });

    container.querySelectorAll('[data-archive-project]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-archive-project'));
        const proj = projects.find((p) => p.id === id);
        if (proj) toggleArchive(proj);
      });
    });

    container.querySelectorAll('[data-delete-project]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.getAttribute('data-delete-project'));
        const proj = projects.find((p) => p.id === id);
        if (proj) openDeleteProjectModal(proj);
      });
    });
  }

  try {
    await loadData();
  } catch (err) {
    container.innerHTML = `<div class="alert alert-error" role="alert">${escapeHtml(err.message || 'Failed to load dashboard.')}</div>`;
  }
}
