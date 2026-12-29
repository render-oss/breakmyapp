import { apiRequest, escapeHtml, getInitials } from '../api.js';

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

function getTimezoneOptions(currentTz) {
  let zones = ['UTC'];
  try {
    if (typeof Intl.supportedValuesOf === 'function') {
      const supported = Intl.supportedValuesOf('timeZone');
      zones = ['UTC', ...supported.filter((z) => z !== 'UTC')];
    }
  } catch {
    zones = [
      'UTC',
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'Europe/London',
      'Europe/Berlin',
      'Asia/Tokyo',
      'Australia/Sydney',
      'Pacific/Honolulu',
      'Pacific/Kiritimati',
    ];
  }
  if (currentTz && !zones.includes(currentTz)) {
    zones.unshift(currentTz);
  }
  return zones;
}

function formatTodayInTz(tz) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return '';
  }
}

export function renderSettingsView(container, ctx) {
  function draw(messages = {}) {
    const user = ctx.getUser();
    const zones = getTimezoneOptions(user.timezone);
    const todayStr = formatTodayInTz(user.timezone);

    const avatarMarkup = user.avatar_url
      ? `<img src="${escapeHtml(user.avatar_url)}" alt="${escapeHtml(user.full_name)} avatar" class="avatar avatar-lg" id="settings-avatar-img" />`
      : `<div class="avatar avatar-lg" id="settings-avatar-fallback">${escapeHtml(getInitials(user.full_name))}</div>`;

    container.innerHTML = `
      <div class="page-header">
        <div>
          <h1 class="page-title">Settings</h1>
          <p class="page-subtitle">Manage your display name, timezone for overdue tracking, and profile avatar.</p>
        </div>
      </div>

      <div class="settings-grid">
        <section class="card" aria-label="Profile settings">
          <div class="card-body">
            <h2 class="section-title" style="margin-bottom:14px;">Profile &amp; Timezone</h2>
            <div id="profile-error" class="alert alert-error" role="alert" ${messages.profileError ? '' : 'hidden'}>
              ${escapeHtml(messages.profileError || '')}
            </div>
            <div id="profile-success" class="alert alert-success" role="status" ${messages.profileSuccess ? '' : 'hidden'}>
              ${escapeHtml(messages.profileSuccess || '')}
            </div>
            <form id="profile-settings-form" novalidate>
              <div class="form-group">
                <label class="form-label" for="settings-email">Email</label>
                <input class="input" id="settings-email" type="email" value="${escapeHtml(user.email)}" disabled />
              </div>
              <div class="form-group">
                <label class="form-label" for="settings-name">Display name</label>
                <input class="input" id="settings-name" name="full_name" type="text" required value="${escapeHtml(user.full_name)}" />
              </div>
              <div class="form-group">
                <label class="form-label" for="settings-timezone">IANA Timezone</label>
                <select class="select" id="settings-timezone" name="timezone">
                  ${zones
                    .map(
                      (z) =>
                        `<option value="${escapeHtml(z)}" ${z === user.timezone ? 'selected' : ''}>${escapeHtml(z)}</option>`
                    )
                    .join('')}
                </select>
                <span class="form-hint" id="timezone-preview">
                  Current date in ${escapeHtml(user.timezone)}: <strong>${escapeHtml(todayStr)}</strong>
                </span>
              </div>
              <button type="submit" class="btn btn-primary" id="save-profile-btn">Save changes</button>
            </form>
          </div>
        </section>

        <section class="card" aria-label="Profile avatar">
          <div class="card-body">
            <h2 class="section-title" style="margin-bottom:14px;">Profile Avatar</h2>
            <div id="avatar-error" class="alert alert-error" role="alert" ${messages.avatarError ? '' : 'hidden'}>
              ${escapeHtml(messages.avatarError || '')}
            </div>
            <div id="avatar-success" class="alert alert-success" role="status" ${messages.avatarSuccess ? '' : 'hidden'}>
              ${escapeHtml(messages.avatarSuccess || '')}
            </div>
            <div class="avatar-preview-row">
              ${avatarMarkup}
              <div>
                <div style="font-weight:600;">${escapeHtml(user.full_name)}</div>
                <div class="form-hint">PNG or JPEG image, up to 2 MB.</div>
              </div>
            </div>
            <form id="avatar-upload-form" novalidate>
              <div class="form-group">
                <label class="form-label" for="avatar-file-input">Choose image</label>
                <input class="input" id="avatar-file-input" name="avatar" type="file" accept="image/png,image/jpeg" />
              </div>
              <button type="submit" class="btn btn-primary" id="upload-avatar-btn">Upload avatar</button>
            </form>
          </div>
        </section>
      </div>
    `;

    const profileForm = container.querySelector('#profile-settings-form');
    const tzSelect = container.querySelector('#settings-timezone');
    const tzPreview = container.querySelector('#timezone-preview');

    tzSelect.addEventListener('change', () => {
      const selected = tzSelect.value;
      tzPreview.innerHTML = `Current date in ${escapeHtml(selected)}: <strong>${escapeHtml(formatTodayInTz(selected))}</strong>`;
    });

    profileForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = container.querySelector('#profile-error');
      const okBox = container.querySelector('#profile-success');
      const saveBtn = container.querySelector('#save-profile-btn');
      errBox.hidden = true;
      okBox.hidden = true;

      const full_name = profileForm.full_name.value.trim();
      const timezone = profileForm.timezone.value;

      if (!full_name) {
        errBox.textContent = 'Display name is required.';
        errBox.hidden = false;
        return;
      }

      saveBtn.disabled = true;
      try {
        const res = await apiRequest('/api/settings', {
          method: 'PATCH',
          body: { full_name, timezone },
        });
        ctx.setUser(res.user);
        draw({ profileSuccess: `Settings saved. Overdue dates now use ${res.user.timezone} (${res.today}).` });
      } catch (err) {
        errBox.textContent = err.message || 'Failed to update settings.';
        errBox.hidden = false;
        saveBtn.disabled = false;
      }
    });

    const avatarForm = container.querySelector('#avatar-upload-form');
    const fileInput = container.querySelector('#avatar-file-input');

    avatarForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = container.querySelector('#avatar-error');
      const okBox = container.querySelector('#avatar-success');
      const uploadBtn = container.querySelector('#upload-avatar-btn');
      errBox.hidden = true;
      okBox.hidden = true;

      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        errBox.textContent = 'Please select a PNG or JPEG image file.';
        errBox.hidden = false;
        return;
      }

      if (file.size > MAX_AVATAR_BYTES) {
        errBox.textContent = 'Avatar image must be 2 MB or smaller.';
        errBox.hidden = false;
        return;
      }

      const formData = new FormData();
      formData.append('avatar', file, file.name);

      uploadBtn.disabled = true;
      try {
        const res = await apiRequest('/api/settings/avatar', {
          method: 'POST',
          body: formData,
          isFormData: true,
        });
        ctx.setUser(res.user);
        draw({ avatarSuccess: 'Profile avatar updated.' });
      } catch (err) {
        errBox.textContent = err.message || 'Failed to upload avatar.';
        errBox.hidden = false;
        uploadBtn.disabled = false;
      }
    });
  }

  draw();
}
