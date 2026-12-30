/** Creates an element. Text children are always inserted as text, never as HTML. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  const { value, ...rest } = props ?? {};
  for (const [key, val] of Object.entries(rest)) {
    if (val === null || val === undefined || val === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), val);
    else el.setAttribute(key, val === true ? '' : val);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  if (value !== undefined && value !== null) el.value = value;
  return el;
}

const ICONS = {
  close: 'M4 4l8 8M12 4l-8 8',
  comment: 'M2.5 3.5h11v7.5H7.5L4.5 13.5V11h-2z',
  alert: 'M8 4.5v4M8 11v.4M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8z',
  back: 'M9.5 3.5L5 8l4.5 4.5',
};

export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- Forms

let fieldCount = 0;

/** A labelled control with room for a hint and an error message. */
export function field({ label, name, type = 'text', hint, options, optional, wide, ...attrs }) {
  const id = attrs.id ?? `f${++fieldCount}-${name}`;
  const props = { ...attrs, id, name, 'aria-describedby': `${id}-note` };
  let control;
  if (type === 'textarea') control = h('textarea', { rows: 3, ...props });
  else if (type === 'select') {
    // Marked in the markup, not just set, so that resetting the form returns to it.
    const chosen = attrs.value ?? options[0][0];
    control = h('select', { ...props, value: chosen },
      options.map(([value, text]) => h('option', { value, selected: value === chosen }, text)));
  } else control = h('input', { type, ...props });

  const note = h('p', { class: 'field-note', id: `${id}-note` }, hint ?? '');
  const clear = () => {
    if (!control.hasAttribute('aria-invalid')) return;
    control.removeAttribute('aria-invalid');
    note.classList.remove('is-error');
    note.textContent = hint ?? '';
  };
  control.addEventListener('input', clear);
  const wrap = h('div', { class: `field${wide ? ' field-wide' : ''}`, 'data-field': name },
    h('label', { for: id }, label, optional && h('span', { class: 'optional' }, ' (optional)')),
    control, note);
  wrap.showError = (message) => {
    control.setAttribute('aria-invalid', 'true');
    note.classList.add('is-error');
    note.textContent = message;
  };
  wrap.clearError = clear;
  return wrap;
}

export const formValues = (form) => Object.fromEntries(new FormData(form));

/**
 * Wires a form to an async submit function. Errors land beside the field they
 * belong to, or at the bottom of the form when they belong to none.
 */
export function onSubmit(form, submit) {
  form.noValidate = true;
  const general = h('p', { class: 'form-error', role: 'alert', hidden: true });
  (form.querySelector('.form-actions') ?? form.lastElementChild).before(general);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.dataset.busy) return;
    form.dataset.busy = 'true';
    general.hidden = true;
    const wraps = [...form.querySelectorAll('[data-field]')];
    wraps.forEach((w) => w.clearError());
    try {
      await submit(formValues(form));
    } catch (err) {
      const shown = wraps.filter((w) => err.fields?.[w.dataset.field]);
      shown.forEach((w) => w.showError(err.fields[w.dataset.field]));
      form.dispatchEvent(new CustomEvent('invalid-fields', { detail: shown.map((w) => w.dataset.field) }));
      if (shown.length) shown[0].querySelector('input, textarea, select').focus();
      else {
        general.textContent = err.message;
        general.hidden = false;
      }
    } finally {
      delete form.dataset.busy;
    }
  });
  return form;
}

// ---- Dialogs. The native element provides focus trapping and closes on Escape.

/** Opens a modal or drawer. `build(close)` returns the content. */
export function openDialog({ title, kind = 'modal', build, canDismiss = () => true, onClose }) {
  const titleId = `dialog-title-${++fieldCount}`;
  const dialog = h('dialog', { class: kind, 'aria-labelledby': titleId });
  const close = () => dialog.close();
  dialog.append(h('div', { class: 'dialog-inner' },
    h('div', { class: 'dialog-head' },
      h('h2', { id: titleId }, title),
      h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close', onClick: close }, icon('close'))),
    build(close)));

  let pressedBackdrop = false;
  dialog.addEventListener('mousedown', (e) => { pressedBackdrop = e.target === dialog; });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog && pressedBackdrop && canDismiss()) close();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    onClose?.();
  });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

/** Resolves to true only when the action button is pressed. */
export function confirmDialog({ title, message, action }) {
  return new Promise((resolve) => {
    let confirmed = false;
    openDialog({
      title,
      build: (close) => h('div', null,
        h('p', { class: 'dialog-message' }, message),
        h('div', { class: 'form-actions' },
          h('button', { type: 'button', class: 'button danger', onClick: () => { confirmed = true; close(); } }, action),
          h('button', { type: 'button', class: 'button', autofocus: true, onClick: close }, 'Cancel'))),
      onClose: () => resolve(confirmed),
    });
  });
}

let toastTimer;
export function toast(message) {
  const el = document.getElementById('toast');
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover(); // Shown again each time so it sits above any open dialog.
  el.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.hidePopover(), 3000);
}

/** Two or more buttons where exactly one is on. */
export function segmented({ label, options, value, onChange }) {
  const buttons = options.map(([key, text]) => h('button', {
    type: 'button',
    'aria-pressed': String(key === value),
    onClick: () => {
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === key)));
      onChange(key);
    },
  }, text));
  return h('div', { class: 'segmented', role: 'group', 'aria-label': label }, buttons);
}

export function avatar(user, size = '') {
  const initials = () => {
    const words = user.name.trim().split(/\s+/);
    const letters = [words[0], words.length > 1 ? words.at(-1) : ''].map((w) => [...w][0] ?? '').join('');
    return h('span', { class: `avatar ${size}`, 'aria-hidden': 'true' }, letters.toUpperCase());
  };
  if (!user.avatar_url) return initials();
  const img = h('img', { class: `avatar ${size}`, src: user.avatar_url, alt: '' });
  img.addEventListener('error', () => img.replaceWith(initials()));
  return img;
}
