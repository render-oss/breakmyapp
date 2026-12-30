import { api } from './api.js';
import { avatar, h, toast } from './dom.js';
import { loginPage, signupPage } from './pages/auth.js';
import { dashboardPage } from './pages/dashboard.js';
import { pricingPage } from './pages/pricing.js';
import { projectPage } from './pages/project.js';
import { settingsPage } from './pages/settings.js';

const header = document.getElementById('header');
const main = document.getElementById('main');

let user = null;
let shortcuts = {};
let visit = 0;

// `access` is who the page is for: guests, members, or anyone.
const routes = [
  { path: /^\/login$/, page: loginPage, title: 'Log in', access: 'guest' },
  { path: /^\/signup$/, page: signupPage, title: 'Sign up', access: 'guest' },
  { path: /^\/pricing$/, page: pricingPage, title: 'Pricing', access: 'any' },
  { path: /^\/dashboard$/, page: dashboardPage, title: 'Dashboard', access: 'member' },
  { path: /^\/projects\/(\d+)$/, page: projectPage, title: 'Project', access: 'member' },
  { path: /^\/settings$/, page: settingsPage, title: 'Settings', access: 'member' },
];

function navigate(path, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  return render();
}

function setUser(next) {
  user = next;
  renderHeader();
}

function renderHeader() {
  const link = (href, text, className = 'nav-link') =>
    h('a', { href, class: className, 'aria-current': location.pathname === href && 'page' }, text);
  const logout = async () => {
    try {
      await api.post('/logout');
    } catch (err) {
      toast(err.message);
      return;
    }
    setUser(null);
    navigate('/login');
  };
  header.replaceChildren(h('div', { class: 'header-inner' },
    h('a', { href: user ? '/dashboard' : '/login', class: 'brand', 'aria-label': 'Baton home' },
      h('img', { src: '/favicon.svg', alt: '', width: 28, height: 28 }),
      h('span', { class: user ? 'brand-name is-compact' : 'brand-name' }, 'Baton')),
    h('nav', { 'aria-label': 'Main' }, user
      ? [link('/dashboard', 'Dashboard'), link('/settings', 'Settings')]
      : link('/pricing', 'Pricing')),
    user
      ? h('div', { class: 'header-end' },
        h('span', { class: 'header-user' }, avatar(user), h('span', { class: 'header-name' }, user.name)),
        h('button', { type: 'button', class: 'nav-link', onClick: logout }, 'Log out'))
      : h('div', { class: 'header-end' },
        link('/login', 'Log in'),
        link('/signup', 'Sign up', 'button on-dark'))));
}

function messagePage(title, text) {
  return h('div', { class: 'page message-page' },
    h('h1', null, title),
    h('p', null, text),
    h('a', { class: 'button primary', href: user ? '/dashboard' : '/login' }, user ? 'Go to dashboard' : 'Go to log in'));
}

async function render() {
  const current = ++visit;
  const path = location.pathname.replace(/(.)\/$/, '$1');
  if (path === '/') return navigate(user ? '/dashboard' : '/login', { replace: true });

  const route = routes.find((r) => r.path.test(path));
  if (route?.access === 'member' && !user) return navigate('/login', { replace: true });
  if (route?.access === 'guest' && user) return navigate('/dashboard', { replace: true });

  document.querySelectorAll('dialog').forEach((d) => d.close());
  const nextShortcuts = {};
  let title = route?.title ?? 'Page not found';
  let content;
  try {
    content = route
      ? await route.page({
        user,
        setUser,
        navigate,
        id: route.path.exec(path)[1],
        query: new URLSearchParams(location.search),
        shortcuts: nextShortcuts,
        setTitle: (text) => {
          title = text;
          if (current === visit) document.title = `${text} · Baton`;
        },
      })
      : messagePage('Page not found', 'There’s nothing at this address.');
  } catch (err) {
    if (err.status === undefined) console.error(err);
    if (err.status === 401) return;
    title = err.status === 404 ? 'Not found' : 'Error';
    content = err.status === 404
      ? messagePage('Project not found', 'It may have been deleted, or it belongs to another account.')
      : messagePage('This page didn’t load', err.status === undefined ? 'Reload to try again.' : err.message);
  }
  if (current !== visit) return; // The visitor has already moved on.

  shortcuts = nextShortcuts;
  document.title = `${title} · Baton`;
  renderHeader();
  main.replaceChildren(content);
  window.scrollTo(0, 0);
  const autofocus = main.querySelector('[autofocus]');
  (autofocus ?? main).focus({ preventScroll: true });
}

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!link || event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.target || link.hasAttribute('download') || link.origin !== location.origin || link.hash) return;
  event.preventDefault();
  navigate(link.pathname + link.search);
});

document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (document.querySelector('dialog[open]')) return;
  const run = shortcuts[event.key];
  if (!run) return;
  event.preventDefault(); // Keeps the shortcut key itself out of the input.
  run();
});

window.addEventListener('popstate', render);
window.addEventListener('session-ended', () => {
  if (!user) return;
  setUser(null);
  navigate('/login');
  toast('Your session ended. Log in to continue.');
});

try {
  ({ user } = await api.get('/me'));
  await render();
} catch (err) {
  main.replaceChildren(messagePage('Baton didn’t load', err.message));
}
