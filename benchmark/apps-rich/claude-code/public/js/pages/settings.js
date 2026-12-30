import { api } from '../api.js';
import { avatar, field, h, onSubmit, toast } from '../dom.js';
import { AVATAR_MAX_BYTES } from '../shared.js';

// Browsers still list a few zones under names IANA has since replaced.
const RENAMED = {
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Godthab': 'America/Nuuk',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Truk': 'Pacific/Chuuk',
  'Pacific/Ponape': 'Pacific/Pohnpei',
};

function timezoneOptions(current) {
  const zones = new Set(Intl.supportedValuesOf('timeZone').map((z) => RENAMED[z] ?? z));
  zones.add('UTC').add(current);
  return [...zones].sort().map((z) => [z, z.replaceAll('_', ' ')]);
}

const localTime = (timeZone) => new Intl.DateTimeFormat('en-US', {
  timeZone, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
}).format(new Date());

export function settingsPage({ user, setUser }) {
  const current = RENAMED[user.timezone] ?? user.timezone;
  const clock = h('p', { class: 'timezone-clock' });
  const showClock = (zone) => { clock.textContent = `It’s ${localTime(zone)} there. Due dates turn overdue at midnight in this timezone.`; };
  showClock(current);

  const profile = h('form', { class: 'stack' },
    field({ label: 'Display name', name: 'name', value: user.name, autocomplete: 'name' }),
    field({
      label: 'Timezone', name: 'timezone', type: 'select', value: current, options: timezoneOptions(current),
      onChange: (e) => showClock(e.target.value),
    }),
    clock,
    h('div', { class: 'form-actions' }, h('button', { class: 'button primary' }, 'Save changes')));
  onSubmit(profile, async (values) => {
    const result = await api.patch('/me', values);
    setUser(result.user);
    profile.elements.name.value = result.user.name;
    toast('Settings saved');
  });

  const preview = h('div', { class: 'avatar-preview' }, avatar(user, 'large'));
  const file = field({
    label: 'Image file', name: 'avatar', type: 'file', accept: 'image/png,image/jpeg', hint: 'PNG or JPEG, up to 2 MB.',
  });
  const image = h('form', { class: 'stack' }, file,
    h('div', { class: 'form-actions' }, h('button', { class: 'button primary' }, 'Upload image')));
  const reject = (message) => { throw Object.assign(new Error(message), { fields: { avatar: message } }); };
  onSubmit(image, async ({ avatar: chosen }) => {
    if (!chosen?.name) reject('Choose an image first.');
    if (!['image/png', 'image/jpeg'].includes(chosen.type)) {
      reject('That file isn’t a PNG or JPEG image. Choose a PNG or JPEG.');
    }
    if (chosen.size > AVATAR_MAX_BYTES) reject('That image is larger than 2 MB. Choose a smaller one.');
    try {
      const result = await api.put('/me/avatar', chosen);
      setUser(result.user);
      preview.replaceChildren(avatar(result.user, 'large'));
      image.reset();
      toast('Profile image updated');
    } catch (err) {
      if (!err.status) throw err;
      reject(err.message);
    }
  });

  return h('div', { class: 'page settings' },
    h('h1', null, 'Settings'),
    h('section', { class: 'settings-section' },
      h('div', null, h('h2', null, 'Profile'), h('p', null, `Signed in as ${user.email}`)),
      profile),
    h('section', { class: 'settings-section' },
      h('div', null, h('h2', null, 'Profile image'), preview),
      image));
}
