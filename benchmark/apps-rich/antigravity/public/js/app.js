import { apiRequest, escapeHtml, getInitials } from './api.js';
import { renderLoginView, renderSignupView } from './views/auth.js';
import { renderDashboardView } from './views/dashboard.js';
import { renderPricingView } from './views/pricing.js';
import { renderProjectView } from './views/project.js';
import { renderSettingsView } from './views/settings.js';

const headerEl = document.getElementById('site-header');
const mainEl = document.getElementById('main-content');
const modalRootEl = document.getElementById('modal-root');

let currentUser = null;
let modalOpen = false;

function isEditableElement(el) {
  if (!el) return false;
  const tag = el.tagName ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest && el.closest('[contenteditable="true"]'));
}

function closeModal() {
  if (!modalOpen) return;
  modalOpen = false;
  modalRootEl.innerHTML = '';
}

function openModal({ title, bodyHtml, footerHtml = '', drawer = false }) {
  closeModal();
  modalOpen = true;

  modalRootEl.innerHTML = `
    <div class="modal-backdrop ${drawer ? 'drawer-mode' : ''}" id="active-modal-backdrop">
      <div
        class="${drawer ? 'drawer-dialog' : 'modal-dialog'}"
        role="dialog"
        aria-modal="true"
        aria-label="${escapeHtml(title)}"
      >
        <div class="modal-header">
          <h2 class="modal-title">${escapeHtml(title)}</h2>
          <button type="button" class="btn btn-ghost btn-sm" data-close-modal aria-label="Close">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
        ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
      </div>
    </div>
  `;

  const backdrop = modalRootEl.querySelector('#active-modal-backdrop');
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal();
  });

  modalRootEl.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', closeModal);
  });

  return modalRootEl;
}

function renderHeader() {
  const path = window.location.pathname;
  const isActive = (p) => (path === p || (p !== '/' && path.startsWith(p + '/')) ? 'active' : '');

  if (currentUser) {
    const avatarHtml = currentUser.avatar_url
      ? `<img src="${escapeHtml(currentUser.avatar_url)}" alt="" class="avatar" />`
      : `<span class="avatar" aria-hidden="true">${escapeHtml(getInitials(currentUser.full_name))}</span>`;

    headerEl.innerHTML = `
      <div class="header-inner">
        <a href="/dashboard" data-link class="brand">
          <img src="/favicon.svg" alt="" class="brand-mark" />
          <span>SprintDesk</span>
        </a>
        <nav class="nav-links" aria-label="Primary navigation">
          <a href="/dashboard" data-link class="nav-link ${isActive('/dashboard')}">Dashboard</a>
          <a href="/settings" data-link class="nav-link ${isActive('/settings')}">Settings</a>
          <a href="/pricing" data-link class="nav-link ${isActive('/pricing')}">Pricing</a>
        </nav>
        <div class="header-user">
          <a href="/settings" data-link class="user-chip" title="Settings">
            ${avatarHtml}
            <span class="user-chip-name">${escapeHtml(currentUser.full_name)}</span>
          </a>
          <button type="button" class="btn btn-sm" id="logout-btn">Log out</button>
        </div>
      </div>
    `;

    headerEl.querySelector('#logout-btn').addEventListener('click', async () => {
      try {
        await apiRequest('/api/auth/logout', { method: 'POST' });
      } catch {
        // clear locally regardless
      }
      setUser(null);
      navigate('/login');
    });
  } else {
    headerEl.innerHTML = `
      <div class="header-inner">
        <a href="/pricing" data-link class="brand">
          <img src="/favicon.svg" alt="" class="brand-mark" />
          <span>SprintDesk</span>
        </a>
        <nav class="nav-links" aria-label="Primary navigation">
          <a href="/pricing" data-link class="nav-link ${isActive('/pricing')}">Pricing</a>
          <a href="/login" data-link class="nav-link ${isActive('/login')}">Log in</a>
          <a href="/signup" data-link class="btn btn-primary btn-sm">Sign up</a>
        </nav>
      </div>
    `;
  }
}

function setUser(user) {
  currentUser = user;
  renderHeader();
}

function navigate(path, { replace = false } = {}) {
  closeModal();
  if (replace) {
    window.history.replaceState({}, '', path);
  } else {
    window.history.pushState({}, '', path);
  }
  renderRoute();
}

const ctx = {
  getUser: () => currentUser,
  setUser,
  navigate,
  openModal,
  closeModal,
};

function renderRoute() {
  closeModal();
  const pathname = window.location.pathname;
  renderHeader();

  if (pathname === '/pricing') {
    renderPricingView(mainEl, ctx);
    return;
  }

  if (pathname === '/login') {
    if (currentUser) {
      navigate('/dashboard', { replace: true });
      return;
    }
    renderLoginView(mainEl, ctx);
    return;
  }

  if (pathname === '/signup') {
    if (currentUser) {
      navigate('/dashboard', { replace: true });
      return;
    }
    renderSignupView(mainEl, ctx);
    return;
  }

  if (pathname === '/' || pathname === '') {
    navigate(currentUser ? '/dashboard' : '/login', { replace: true });
    return;
  }

  // Protected routes
  if (!currentUser) {
    navigate('/login', { replace: true });
    return;
  }

  if (pathname === '/dashboard') {
    renderDashboardView(mainEl, ctx);
    return;
  }

  if (pathname === '/settings') {
    renderSettingsView(mainEl, ctx);
    return;
  }

  const projectMatch = /^\/projects\/(\d+)$/.exec(pathname);
  if (projectMatch) {
    renderProjectView(mainEl, ctx, Number(projectMatch[1]));
    return;
  }

  mainEl.innerHTML = `
    <div class="empty-state">
      <h3>Page not found</h3>
      <p><a href="/dashboard" data-link>Return to Dashboard</a></p>
    </div>
  `;
}

// Intercept internal SPA navigation links
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
    return;
  }
  const link = e.target.closest('a[data-link]');
  if (!link) return;
  const href = link.getAttribute('href');
  if (!href || !href.startsWith('/')) return;
  e.preventDefault();
  navigate(href);
});

window.addEventListener('popstate', () => {
  renderRoute();
});

// Global keyboard shortcuts (Requirement 8)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (modalOpen) {
      e.preventDefault();
      closeModal();
    }
    return;
  }

  if (modalOpen || e.ctrlKey || e.metaKey || e.altKey) return;
  if (isEditableElement(e.target)) return;

  if (e.key === '/') {
    const searchInput = document.getElementById('task-search-input');
    if (searchInput && !searchInput.disabled) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
    return;
  }

  if (e.key === 'n' || e.key === 'N') {
    const titleInput = document.getElementById('new-task-title');
    if (titleInput && !titleInput.disabled) {
      e.preventDefault();
      titleInput.focus();
    }
  }
});

async function bootstrap() {
  try {
    const data = await apiRequest('/api/auth/me');
    currentUser = data.user || null;
  } catch {
    currentUser = null;
  }
  renderRoute();
}

bootstrap();
