import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import express from 'express'
import sharp from 'sharp'
import { isTimeZone, avatarMaxBytes } from '../src/shared.mjs'
import { check, field } from './http.mjs'

const deriveKey = promisify(scrypt)
const sessionLifetime = 30 * 24 * 60 * 60 * 1000
const tokenHash = token => createHash('sha256').update(token).digest('hex')

function credentials(body) {
  const email = field(body.email, 'Email address', true).toLowerCase()
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid email address.')
  check(typeof body.password === 'string' && body.password.trim(), 'Password is required.')
  return { email, password: body.password }
}

export function accountRoutes(api, db) {
  const profile = id => db.prepare('SELECT id, name, email, timezone, avatarVersion FROM users WHERE id = ?').get(id)

  function startSession(req, res, userId) {
    const token = randomBytes(32).toString('hex')
    db.prepare('DELETE FROM sessions WHERE tokenHash = ? OR expires <= ?').run(req.tokenHash, Date.now())
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(tokenHash(token), userId, Date.now() + sessionLifetime)
    res.cookie('waymark', token, { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: sessionLifetime })
    res.json(profile(userId))
  }

  api.use((req, res, next) => {
    const token = req.headers.cookie?.match(/(?:^|;\s*)waymark=([a-f0-9]{64})(?:;|$)/)?.[1]
    req.tokenHash = token ? tokenHash(token) : ''
    if (token) {
      const session = db.prepare('SELECT userId FROM sessions WHERE tokenHash = ? AND expires > ?')
        .get(req.tokenHash, Date.now())
      if (session) req.user = profile(session.userId)
    }
    next()
  })

  api.get('/me', (req, res) => res.json(req.user ?? null))

  api.post('/signup', async (req, res) => {
    const { email, password } = credentials(req.body)
    const name = field(req.body.name, 'Full name', true)
    const timezone = req.body.timezone ?? 'UTC'
    check(isTimeZone(timezone), 'Enter a valid IANA timezone.')
    const salt = randomBytes(16).toString('hex')
    const key = await deriveKey(password, salt, 64)
    const result = db.prepare(`INSERT INTO users(name, email, passwordHash, timezone)
      VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING`)
      .run(name, email, `${salt}:${key.toString('hex')}`, timezone)
    check(result.changes, 'An account with this email already exists. Try logging in.', 409)
    startSession(req, res, result.lastInsertRowid)
  })

  api.post('/login', async (req, res) => {
    const { email, password } = credentials(req.body)
    const user = db.prepare('SELECT id, passwordHash FROM users WHERE email = ?').get(email)
    const [salt, hash] = user?.passwordHash.split(':') ?? ['', '']
    const key = await deriveKey(password, salt, 64)
    check(user && timingSafeEqual(key, Buffer.from(hash, 'hex')), 'Email or password is incorrect.', 401)
    startSession(req, res, user.id)
  })

  api.post('/logout', (req, res) => {
    db.prepare('DELETE FROM sessions WHERE tokenHash = ?').run(req.tokenHash)
    res.clearCookie('waymark').status(204).end()
  })

  api.use((req, res, next) => {
    check(req.user, 'Please log in to continue.', 401)
    // If the session was changed in a different tab, do not apply stale edits.
    const account = req.get('X-Waymark-User')
    check(!account || account === String(req.user.id), 'Your account has changed. Reload to continue.', 401)
    next()
  })

  api.patch('/settings', (req, res) => {
    const name = field(req.body.name, 'Display name', true)
    const timezone = field(req.body.timezone, 'Timezone', true)
    check(isTimeZone(timezone), 'Enter a valid IANA timezone, such as America/Los_Angeles.')
    db.prepare('UPDATE users SET name = ?, timezone = ? WHERE id = ?').run(name, timezone, req.user.id)
    res.json(profile(req.user.id))
  })

  api.get('/avatar/:userId', (req, res) => {
    check(req.params.userId === String(req.user.id) && req.user.avatarVersion, 'Avatar not found.', 404)
    const { avatar } = db.prepare('SELECT avatar FROM users WHERE id = ?').get(req.user.id)
    res.type('image/webp').send(Buffer.from(avatar))
  })

  api.post('/avatar', express.raw({ type: ['image/png', 'image/jpeg'], limit: avatarMaxBytes }), async (req, res) => {
    const message = 'Please choose a valid PNG or JPEG image.'
    check(Buffer.isBuffer(req.body) && req.body.length, message)
    let avatar
    try {
      const photo = sharp(req.body)
      const { format } = await photo.metadata()
      check(['png', 'jpeg'].includes(format) && req.is('image/' + format), message)
      avatar = await photo.rotate().resize(256, 256).webp({ quality: 90 }).toBuffer()
    } catch {
      check(false, message)
    }
    db.prepare('UPDATE users SET avatar = ?, avatarVersion = avatarVersion + 1 WHERE id = ?')
      .run(avatar, req.user.id)
    res.json(profile(req.user.id))
  })
}
