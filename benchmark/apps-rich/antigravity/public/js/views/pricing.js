import { escapeHtml } from '../api.js';

const PLANS = [
  {
    id: 'starter',
    name: 'Starter',
    description: 'Essential task tracking for small teams and solo builders.',
    monthlyPrice: 9,
    annualPrice: 7,
    featured: false,
    cta: 'Start with Starter',
    features: [
      'Unlimited active and archived projects',
      'List and Kanban board views',
      'Timezone-aware overdue tracking',
      'CSV task exports',
    ],
  },
  {
    id: 'team',
    name: 'Team',
    description: 'Structured sprint planning and fast collaboration for growing teams.',
    monthlyPrice: 24,
    annualPrice: 19,
    featured: true,
    cta: 'Choose Team',
    features: [
      'Everything in Starter',
      'Priority tags, search, and saved views',
      'Task comments and discussion counts',
      'Keyboard-first sprint workflow',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    description: 'Dedicated scale, custom controls, and priority onboarding.',
    monthlyPrice: 59,
    annualPrice: 47,
    featured: false,
    cta: 'Get Enterprise',
    features: [
      'Everything in Team',
      'Custom workspace onboarding',
      'Dedicated SLA and support channel',
      'Audit-ready CSV reporting',
    ],
  },
];

export function renderPricingView(container) {
  let billing = 'monthly';

  function draw() {
    const isAnnual = billing === 'annual';
    container.innerHTML = `
      <section class="pricing-hero">
        <h1>Simple, transparent pricing</h1>
        <p>Choose the plan that fits your team's sprint cadence. Switch billing anytime.</p>
        <div class="billing-toggle-wrap">
          <div class="segmented" role="group" aria-label="Billing interval">
            <button
              type="button"
              class="segmented-btn ${!isAnnual ? 'active' : ''}"
              data-billing="monthly"
              aria-pressed="${!isAnnual}"
            >
              Monthly
            </button>
            <button
              type="button"
              class="segmented-btn ${isAnnual ? 'active' : ''}"
              data-billing="annual"
              aria-pressed="${isAnnual}"
            >
              Annual
            </button>
          </div>
          <span class="savings-pill">Save ~20% on annual</span>
        </div>
      </section>

      <section class="pricing-grid" aria-label="Pricing plans">
        ${PLANS.map((plan) => {
          const price = isAnnual ? plan.annualPrice : plan.monthlyPrice;
          const billingNote = isAnnual
            ? `Billed $${price * 12} per user annually`
            : 'Billed monthly, cancel anytime';
          return `
            <article class="pricing-card ${plan.featured ? 'featured' : ''}" data-plan="${plan.id}">
              <div>
                <h2 class="plan-name">${escapeHtml(plan.name)}</h2>
                <p class="plan-desc">${escapeHtml(plan.description)}</p>
              </div>
              <div>
                <div class="plan-price-row">
                  <span class="plan-price" data-plan-price="${plan.id}">$${price}</span>
                  <span class="plan-period">/ user / month</span>
                </div>
                <p class="plan-billing-note">${escapeHtml(billingNote)}</p>
              </div>
              <ul class="plan-features">
                ${plan.features
                  .map(
                    (feat) => `
                  <li>
                    <span class="plan-check" aria-hidden="true">✓</span>
                    <span>${escapeHtml(feat)}</span>
                  </li>
                `
                  )
                  .join('')}
              </ul>
              <a
                href="/signup?plan=${encodeURIComponent(plan.id)}"
                data-link
                class="btn ${plan.featured ? 'btn-primary' : ''} btn-block"
              >
                ${escapeHtml(plan.cta)}
              </a>
            </article>
          `;
        }).join('')}
      </section>
    `;

    container.querySelectorAll('[data-billing]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.getAttribute('data-billing');
        if (next && next !== billing) {
          billing = next;
          draw();
        }
      });
    });
  }

  draw();
}
