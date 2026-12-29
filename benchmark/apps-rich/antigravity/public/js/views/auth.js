import { apiRequest, escapeHtml } from '../api.js';

export function renderLoginView(container, ctx) {
  container.innerHTML = `
    <div class="auth-wrapper">
      <div class="card">
        <div class="card-body">
          <h1 class="auth-title">Log in to SprintDesk</h1>
          <p class="auth-subtitle">Access your projects, tasks, and sprint boards.</p>
          <div id="login-error" class="alert alert-error" role="alert" hidden></div>
          <form id="login-form" novalidate>
            <div class="form-group">
              <label class="form-label" for="login-email">Email</label>
              <input class="input" id="login-email" name="email" type="email" autocomplete="email" required placeholder="you@company.com" />
            </div>
            <div class="form-group">
              <label class="form-label" for="login-password">Password</label>
              <input class="input" id="login-password" name="password" type="password" autocomplete="current-password" required placeholder="••••••••" />
            </div>
            <button type="submit" class="btn btn-primary btn-block" id="login-submit">Log in</button>
          </form>
          <div class="auth-footer">
            Don't have an account? <a href="/signup" data-link>Sign up</a>
          </div>
        </div>
      </div>
    </div>
  `;

  const form = container.querySelector('#login-form');
  const errorBox = container.querySelector('#login-error');
  const submitBtn = container.querySelector('#login-submit');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.hidden = true;
    const email = form.email.value.trim();
    const password = form.password.value;

    if (!email || !password) {
      errorBox.textContent = 'Please enter both your email and password.';
      errorBox.hidden = false;
      return;
    }

    submitBtn.disabled = true;
    try {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: { email, password },
      });
      ctx.setUser(data.user);
      ctx.navigate('/dashboard');
    } catch (err) {
      errorBox.textContent = err.message || 'Unable to log in.';
      errorBox.hidden = false;
      submitBtn.disabled = false;
    }
  });
}

export function renderSignupView(container, ctx) {
  const params = new URLSearchParams(window.location.search);
  const selectedPlan = params.get('plan');
  const planNote = selectedPlan
    ? `Selected plan: ${escapeHtml(selectedPlan.charAt(0).toUpperCase() + selectedPlan.slice(1))}`
    : 'Create your personal task and sprint workspace.';

  container.innerHTML = `
    <div class="auth-wrapper">
      <div class="card">
        <div class="card-body">
          <h1 class="auth-title">Create your account</h1>
          <p class="auth-subtitle">${planNote}</p>
          <div id="signup-error" class="alert alert-error" role="alert" hidden></div>
          <form id="signup-form" novalidate>
            <div class="form-group">
              <label class="form-label" for="signup-name">Full name</label>
              <input class="input" id="signup-name" name="full_name" type="text" autocomplete="name" required placeholder="Alex Rivera" />
            </div>
            <div class="form-group">
              <label class="form-label" for="signup-email">Email</label>
              <input class="input" id="signup-email" name="email" type="email" autocomplete="email" required placeholder="alex@company.com" />
            </div>
            <div class="form-group">
              <label class="form-label" for="signup-password">Password</label>
              <input class="input" id="signup-password" name="password" type="password" autocomplete="new-password" required placeholder="At least 6 characters" />
            </div>
            <button type="submit" class="btn btn-primary btn-block" id="signup-submit">Sign up</button>
          </form>
          <div class="auth-footer">
            Already have an account? <a href="/login" data-link>Log in</a>
          </div>
        </div>
      </div>
    </div>
  `;

  const form = container.querySelector('#signup-form');
  const errorBox = container.querySelector('#signup-error');
  const submitBtn = container.querySelector('#signup-submit');

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.hidden = true;
    const full_name = form.full_name.value.trim();
    const email = form.email.value.trim();
    const password = form.password.value;

    if (!full_name) {
      errorBox.textContent = 'Full name is required.';
      errorBox.hidden = false;
      return;
    }
    if (!email) {
      errorBox.textContent = 'Email is required.';
      errorBox.hidden = false;
      return;
    }
    if (password.length < 6) {
      errorBox.textContent = 'Password must be at least 6 characters.';
      errorBox.hidden = false;
      return;
    }

    submitBtn.disabled = true;
    try {
      const data = await apiRequest('/api/auth/signup', {
        method: 'POST',
        body: { full_name, email, password },
      });
      ctx.setUser(data.user);
      ctx.navigate('/dashboard');
    } catch (err) {
      errorBox.textContent = err.message || 'Unable to create account.';
      errorBox.hidden = false;
      submitBtn.disabled = false;
    }
  });
}
