import express from 'express'
import { resolve } from 'node:path'
import { openDatabase } from './database.mjs'
import { accountRoutes } from './account.mjs'
import { projectRoutes } from './projects.mjs'
import { check } from './http.mjs'

export function createApp(filename) {
  const db = openDatabase(filename)
  const app = express()
  app.locals.db = db
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
    next()
  })

  const api = express.Router()
  app.use('/api', api)
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      check(req.get('Sec-Fetch-Site') !== 'cross-site', 'Request denied.', 403)
      check(req.is('application/json') || req.path === '/avatar', 'Send a JSON request.', 415)
    }
    next()
  })
  api.use(express.json({ limit: '1mb' }))
  accountRoutes(api, db)
  projectRoutes(api, db)
  api.use((req, res) => res.status(404).json({ error: 'Not found.' }))
  api.use((err, req, res, next) => {
    if (err.display) return res.status(err.status).json({ error: err.message })
    if (err.status === 413) {
      const error = req.path === '/avatar' ? 'Image must be 2 MB or smaller.' : 'The text is too long.'
      return res.status(413).json({ error })
    }
    if (err.status === 400) return res.status(400).json({ error: 'Invalid request.' })
    console.error(err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  })

  app.use(express.static('dist'))
  app.use(express.static('public'))
  app.get('/{*path}', (req, res) => res.sendFile(resolve('public/index.html')))
  return app
}
