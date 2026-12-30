import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.js';
import { createApi } from './api.js';
import { HttpError } from './validate.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const JSON_LIMIT = 256 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// Static files are read once, so a request can never reach outside this map.
const files = new Map();
const publicDir = join(ROOT, 'public');
for (const entry of readdirSync(publicDir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !TYPES[extname(entry.name)]) continue;
  const path = join(entry.parentPath, entry.name);
  const body = readFileSync(path);
  files.set(`/${relative(publicDir, path).split(sep).join('/')}`, {
    body,
    type: TYPES[extname(entry.name)],
    etag: `"${createHash('sha1').update(body).digest('base64url')}"`,
  });
}

const PAGES = /^\/(|login|signup|pricing|dashboard|settings|projects\/\d+)\/?$/;

const api = createApi(openDatabase(process.env.DATA_DIR ?? join(ROOT, 'data')));

async function readBody(req, limit, message = 'That request is too large.') {
  const chunks = [];
  let size = 0;
  // Oversized uploads are read to the end but discarded, so the browser gets the error message.
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
    else if (size > limit * 25) break;
  }
  if (size > limit) throw new HttpError(413, message);
  return Buffer.concat(chunks);
}

function parseJson(req, buffer) {
  if (!buffer.length) return {};
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Send JSON.');
  }
  try {
    const value = JSON.parse(buffer.toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Reported below.
  }
  throw new HttpError(400, 'The request body is not valid JSON.');
}

/** Other sites must not be able to change data using the visitor's cookie. */
function checkOrigin(req) {
  const { origin, host } = req.headers;
  if (!origin || req.method === 'GET') return;
  if (!URL.canParse(origin) || new URL(origin).host !== host) throw new HttpError(403, 'Cross-site request blocked.');
}

async function handleApi(req, res, pathname) {
  checkOrigin(req);
  const { route, user, id } = api.match(req, pathname);
  const { raw, limit = JSON_LIMIT, tooLarge } = route.options;
  const context = { req, res, user, id };
  if (req.method !== 'GET') {
    const buffer = await readBody(req, limit, tooLarge);
    if (raw) context.raw = buffer;
    else context.body = parseJson(req, buffer);
  }
  const result = await route.handler(context);
  if (result.json) return sendJson(res, result.status ?? 200, result.json);
  res.writeHead(200, { ...result.headers, 'Content-Length': result.body.length });
  res.end(result.body);
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
  let file = files.get(pathname);
  let status = 200;
  if (!file || pathname === '/index.html') {
    file = files.get('/index.html');
    if (!PAGES.test(pathname)) status = 404;
  }
  const headers = { 'Content-Type': file.type, 'Cache-Control': 'no-cache', ETag: file.etag };
  if (status === 200 && req.headers['if-none-match'] === file.etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(status, { ...headers, 'Content-Length': file.body.length });
  res.end(req.method === 'HEAD' ? undefined : file.body);
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  try {
    const pathname = req.url.split('?')[0];
    if (pathname.startsWith('/api/')) await handleApi(req, res, pathname);
    else serveStatic(req, res, pathname);
  } catch (err) {
    const known = err instanceof HttpError;
    if (!known) console.error(err);
    if (res.headersSent) return res.destroy();
    if (!req.complete) res.setHeader('Connection', 'close');
    sendJson(res, known ? err.status : 500, {
      error: known ? err.message : 'Something went wrong on the server. Try again.',
      fields: err.fields,
    });
  }
});

server.on('error', (err) => {
  if (err.code !== 'EADDRINUSE') throw err;
  console.error(`Port ${PORT} is already in use. Try: PORT=${PORT + 1} npm start`);
  process.exit(1);
});

server.listen(PORT, () => console.log(`Baton is running at http://localhost:${server.address().port}`));

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
