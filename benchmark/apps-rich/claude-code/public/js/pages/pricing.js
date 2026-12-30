import { h, segmented } from '../dom.js';

// `annual` is the price per month when a year is paid up front.
export const PLANS = [
  {
    id: 'starter', name: 'Starter', monthly: 5, annual: 4,
    summary: 'For keeping one or two projects on track.',
    points: ['Up to 3 active projects', 'List and Board views', 'CSV export'],
  },
  {
    id: 'team', name: 'Team', monthly: 15, annual: 12, featured: true,
    summary: 'For running several sprints side by side.',
    points: ['Unlimited active projects', 'Everything in Starter', 'Email support'],
  },
  {
    id: 'enterprise', name: 'Enterprise', monthly: 40, annual: 32,
    summary: 'For organizations with support and invoicing needs.',
    points: ['Everything in Team', 'Priority support', 'Payment by invoice'],
  },
];

export function pricingPage() {
  let billing = 'monthly';
  const plans = PLANS.map((plan) => {
    const amount = h('span', { class: 'price-amount' });
    const note = h('p', { class: 'price-note' });
    const cta = h('a', { class: `button ${plan.featured ? 'baton' : 'primary'}` }, `Choose ${plan.name}`);
    return {
      update() {
        amount.textContent = `$${plan[billing]}`;
        note.textContent = billing === 'annual' ? `Billed $${plan.annual * 12} once a year` : 'Billed every month';
        cta.setAttribute('href', `/signup?plan=${plan.id}&billing=${billing}`);
      },
      el: h('section', { class: `plan${plan.featured ? ' is-featured' : ''}`, 'aria-labelledby': `plan-${plan.id}` },
        h('h2', { id: `plan-${plan.id}` }, plan.name),
        h('p', { class: 'plan-summary' }, plan.summary),
        h('p', { class: 'price' }, amount, h('span', null, ' per month')),
        note,
        h('ul', null, plan.points.map((point) => h('li', null, point))),
        cta),
    };
  });
  const update = () => plans.forEach((p) => p.update());
  update();

  return h('div', { class: 'page pricing' },
    h('div', { class: 'pricing-head' },
      h('div', null,
        h('h1', null, 'Pricing'),
        h('p', { class: 'lede' }, 'Three plans. Pay by the year and save 20%.')),
      segmented({
        label: 'Billing period',
        options: [['monthly', 'Monthly'], ['annual', 'Annual']],
        value: billing,
        onChange: (value) => { billing = value; update(); },
      })),
    h('div', { class: 'plans' }, plans.map((p) => p.el)));
}
