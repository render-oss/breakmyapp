import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
if (!existsSync('node_modules/.package-lock.json')) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--no-fund', '--no-audit'], { stdio: 'inherit' })
}

const { build } = await import('esbuild')
const { createApp } = await import('./server/app.mjs')
await build({
  entryPoints: ['src/main.jsx'],
  bundle: true,
  minify: true,
  outfile: 'dist/app.js',
  loader: { '.woff2': 'file' },
  define: { 'process.env.NODE_ENV': '"production"' }
})

mkdirSync('data', { recursive: true })
const port = Number(process.env.PORT || 3000)
const app = createApp(process.env.WAYMARK_DB || 'data/waymark.db')
app.listen(port, () => console.log(`Waymark is running at http://localhost:${port}`))
