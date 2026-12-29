import React, { useRef, useState } from 'react'
import { Check, Globe2, Upload } from 'lucide-react'
import { Alert, Avatar } from './ui'
import { api, useAction } from './api'
import { avatarMaxBytes, isTimeZone } from './shared.mjs'

const zones = ['UTC', ...Intl.supportedValuesOf('timeZone')]

export default function Settings({ user, onUpdate }) {
  const [name, setName] = useState(user.name)
  const [timezone, setTimezone] = useState(user.timezone)
  const [message, setMessage] = useState('')
  const avatar = useAction()
  const settings = useAction()
  const file = useRef()
  const busy = avatar.busy || settings.busy

  function upload(event) {
    const image = event.target.files[0]
    event.target.value = ''
    if (!image) return
    setMessage('')
    avatar.run(async () => {
      if (!['image/png', 'image/jpeg'].includes(image.type)) throw new Error('Please choose a PNG or JPEG image.')
      if (image.size > avatarMaxBytes) throw new Error('Image must be 2 MB or smaller.')
      onUpdate(await api('/avatar', 'POST', image))
      setMessage('Profile image updated')
    })
  }

  function submit(event) {
    event.preventDefault()
    setMessage('')
    settings.run(async () => {
      if (!isTimeZone(timezone.trim())) throw new Error('Enter a valid IANA timezone, such as America/Los_Angeles.')
      const profile = await api('/settings', 'PATCH', { name, timezone })
      onUpdate(profile)
      setName(profile.name)
      setTimezone(profile.timezone)
      setMessage('Changes saved')
    })
  }

  return <main className="shell page settings">
    <h1>Settings</h1>
    <section className="profile">
      <h2>Profile</h2>
      <div className="photo">
        <Avatar user={user} size={76} />
        <div>
          <input type="file" ref={file} onChange={upload} accept="image/jpeg,image/png" hidden aria-label="Profile avatar" />
          <button className="button" onClick={() => file.current.click()} disabled={busy}><Upload size={16} />Upload avatar</button>
          <p>PNG or JPEG, up to 2 MB</p>
        </div>
      </div>
      <Alert>{avatar.error}</Alert>
      <form onSubmit={submit} onChange={() => { setMessage(''); settings.setError('') }}>
        <div className="field">
          <label htmlFor="display-name">Display name</label>
          <input id="display-name" name="name" value={name} onChange={e => setName(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="timezone">Timezone</label>
          <div className="input-icon">
            <Globe2 />
            <input id="timezone" list="zones" value={timezone} onFocus={e => e.target.select()} required
              placeholder="Search timezones" onChange={e => setTimezone(e.target.value)} spellCheck={false} autoComplete="off" />
            <datalist id="zones">{zones.map(zone => <option key={zone} value={zone} />)}</datalist>
          </div>
          <p>Task deadlines use the calendar date in this timezone.</p>
        </div>
        <Alert>{settings.error}</Alert>
        <div className="form-actions">
          {message && <span role="status" className="success"><Check size={17} />{message}</span>}
          <button className="button primary" disabled={busy}>Save changes</button>
        </div>
      </form>
    </section>
  </main>
}
