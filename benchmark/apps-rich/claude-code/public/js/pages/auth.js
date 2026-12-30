import { api } from '../api.js';
import { field, h, onSubmit } from '../dom.js';
import { PASSWORD_MIN } from '../shared.js';
import { PLANS } from './pricing.js';

function authLayout(title, intro, form, footer) {
  return h('div', { class: 'auth' },
    h('div', { class: 'auth-form' },
      h('h1', null, title),
      intro,
      form,
      h('p', { class: 'auth-switch' }, footer)),
    h('div', { class: 'auth-art', 'aria-hidden': 'true' },
      h('p', null, 'Every task has a lane. Move it along.')));
}

export function loginPage({ setUser, navigate }) {
  const form = h('form', { class: 'stack' },
    field({ label: 'Email', name: 'email', type: 'email', autocomplete: 'email', autofocus: true }),
    field({ label: 'Password', name: 'password', type: 'password', autocomplete: 'current-password' }),
    h('div', { class: 'form-actions' }, h('button', { class: 'button primary' }, 'Log in')));
  onSubmit(form, async (values) => {
    const { user } = await api.post('/login', values);
    setUser(user);
    navigate('/dashboard');
  });
  return authLayout('Log in', null, form, ['New to Baton? ', h('a', { href: '/signup' }, 'Create an account')]);
}

export function signupPage({ setUser, navigate, query }) {
  const plan = PLANS.find((p) => p.id === query.get('plan'));
  const billing = query.get('billing') === 'annual' ? 'annually' : 'monthly';
  const form = h('form', { class: 'stack' },
    field({ label: 'Full name', name: 'name', autocomplete: 'name', autofocus: true }),
    field({ label: 'Email', name: 'email', type: 'email', autocomplete: 'email' }),
    field({
      label: 'Password', name: 'password', type: 'password', autocomplete: 'new-password',
      hint: `At least ${PASSWORD_MIN} characters.`,
    }),
    h('div', { class: 'form-actions' }, h('button', { class: 'button primary' }, 'Create account')));
  onSubmit(form, async (values) => {
    const { timeZone: timezone } = Intl.DateTimeFormat().resolvedOptions();
    const { user } = await api.post('/signup', { ...values, timezone });
    setUser(user);
    navigate('/dashboard');
  });
  return authLayout('Create your account',
    plan && h('p', { class: 'auth-plan' }, `${plan.name} plan, billed ${billing}. `, h('a', { href: '/pricing' }, 'Change')),
    form, ['Already have an account? ', h('a', { href: '/login' }, 'Log in')]);
}
