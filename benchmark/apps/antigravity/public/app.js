(function () {
  const navToggle = document.querySelector('[data-nav-toggle]');
  const navMenu = document.querySelector('[data-nav-menu]');

  if (navToggle && navMenu) {
    navToggle.addEventListener('click', () => {
      const isOpen = navMenu.classList.toggle('is-open');
      navToggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }

  document.querySelectorAll('[data-rename-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-rename-toggle');
      const form = document.querySelector(`[data-rename-form="${id}"]`);
      if (!form) return;
      const isHidden = form.classList.toggle('is-hidden');
      btn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
      if (!isHidden) {
        const input = form.querySelector('input[name="name"]');
        if (input) {
          input.focus();
          input.select();
        }
      }
    });
  });

  document.querySelectorAll('[data-rename-cancel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-rename-cancel');
      const form = document.querySelector(`[data-rename-form="${id}"]`);
      const toggle = document.querySelector(`[data-rename-toggle="${id}"]`);
      if (form) form.classList.add('is-hidden');
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
    });
  });
})();
