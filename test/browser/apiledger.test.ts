import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WriteLedgerFile } from "../../src/core/ledger.js";
import type { Finding, RunSummary } from "../../src/core/types.js";
import { BrowserSession } from "../../src/browser/session.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { runAgainst, TEST_BROWSER } from "../helpers/run.js";

// An application whose front end keeps its data in an API on another origin: items through REST,
// servers and notes through GraphQL. The run must list what it writes there, write there only as
// writeOrigins allows, and delete only what it created.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const APP_PORT = 4731 + Number(process.env.BMA_PORT_OFFSET ?? 0);
const API_PORT = APP_PORT + 1;
const app = `http://127.0.0.1:${APP_PORT}`;

/**
 * This machine's own address on its network: a remote origin by the run's rule (it is not loopback),
 * served by the same API, so the test can check what --allow-writes does with an API there.
 */
function networkAddress(): string {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) if (entry.family === "IPv4" && !entry.internal) return entry.address;
  }
  throw new Error("This test needs a network interface with an IPv4 address that is not loopback.");
}

const page = (title: string, body: string, script = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>
<nav><a href="/">Home</a> <a href="/items">Items</a> <a href="/servers">Servers</a> <a href="/notes">Notes</a></nav>
<main><h1>${title}</h1>${body}</main>
<script>
const API = window.API;
const gql = (operationName, query, variables) => fetch(API + '/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationName, query, variables }) }).then((response) => response.json());
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
${script}
</script></body></html>`;

const pages: Record<string, string> = {
  "/": page("Inventory", "<p>Items live in the REST API, servers and notes in the GraphQL API.</p>"),
  "/items": page(
    "Items",
    `<ul id="list"></ul>
<form id="create"><label for="title">Title</label> <input id="title" name="title" required> <button type="submit">Add item</button></form>`,
    `async function load() {
  const items = await fetch(API + '/items').then((response) => response.json());
  document.getElementById('list').innerHTML = items.map((item) => '<li><a href="/items/' + item.id + '">' + escape(item.title) + '</a> <button type="button" data-id="' + item.id + '">Delete</button></li>').join('');
  for (const button of document.querySelectorAll('#list button')) {
    button.addEventListener('click', async () => {
      await fetch(API + '/items/' + button.dataset.id, { method: 'DELETE' });
      load();
    });
  }
}
document.getElementById('create').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch(API + '/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: document.getElementById('title').value }) });
  if (response.ok) { event.target.reset(); load(); }
});
load();`,
  ),
  "/servers": page(
    "Servers",
    `<ul id="list"></ul>
<form id="create"><label for="name">Name</label> <input id="name" name="name" required> <button type="submit">Add server</button></form>`,
    `async function load() {
  const { data } = await gql('Servers', 'query Servers { servers { id name } }', {});
  document.getElementById('list').innerHTML = data.servers.map((server) => '<li><a href="/servers/' + server.id + '">' + escape(server.name) + '</a> <button type="button" data-id="' + server.id + '">Delete</button></li>').join('');
  for (const button of document.querySelectorAll('#list button')) {
    button.addEventListener('click', async () => {
      await gql('DeleteServer', 'mutation DeleteServer($id: ID!) { deleteServer(id: $id) { id } }', { id: button.dataset.id });
      load();
    });
  }
}
document.getElementById('create').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = await gql('CreateServer', 'mutation CreateServer($name: String!) { createServer(name: $name) { id name owner { id } } }', { name: document.getElementById('name').value });
  if (result.data) { event.target.reset(); load(); }
});
load();`,
  ),
  "/notes": page(
    "Notes",
    `<form id="create"><label for="text">Note</label> <input id="text" name="text" required> <button type="submit">Add note</button></form><p id="saved"></p>`,
    // A create whose answer names no record: the ledger cannot tell what it made.
    `document.getElementById('create').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = await gql('AddNote', 'mutation AddNote($text: String!) { addNote(text: $text) { ok } }', { text: document.getElementById('text').value });
  document.getElementById('saved').textContent = result.data.addNote.ok ? 'Saved.' : 'Not saved.';
});`,
  ),
};

interface Data {
  items: Map<string, string>;
  servers: Map<string, string>;
  notes: string[];
  /** Every write the API received, as "POST /items" or "GraphQL CreateServer". */
  writes: string[];
  /** The records the API deleted, as "items/7" or "graphql/srv-3". */
  deleted: string[];
}

function seed(): Data {
  return { items: new Map([["1", "Seeded item"]]), servers: new Map([["srv-1", "Seeded server"]]), notes: [], writes: [], deleted: [] };
}

function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        resolve({});
      }
    });
  });
}

describe("writes to the application's API on another origin", () => {
  const servers: Server[] = [];
  const lan = networkAddress();
  let api = `http://127.0.0.1:${API_PORT}`;
  let data = seed();
  let next = 2;

  beforeAll(async () => {
    servers.push(
      createServer((request, response) => {
        const pathname = new URL(request.url ?? "/", app).pathname;
        const record = /^\/(items|servers)\/([\w-]+)$/.exec(pathname);
        const html = pages[pathname] ?? (record ? page(`${record[1] === "items" ? "Item" : "Server"} ${record[2]}`, "<p>Details live in the API.</p>") : undefined);
        response.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
        response.end(html ? html.replace("<script>", `<script>window.API = ${JSON.stringify(api)};`) : "Not found");
      }),
      createServer(async (request, response) => {
        const json = (status: number, value: unknown) => {
          response.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": app });
          response.end(JSON.stringify(value));
        };
        if (request.method === "OPTIONS") {
          response.writeHead(204, { "access-control-allow-origin": app, "access-control-allow-methods": "GET, POST, DELETE", "access-control-allow-headers": "content-type" });
          return response.end();
        }
        const url = new URL(request.url ?? "/", "http://api");
        const body = request.method === "GET" ? {} : await readBody(request);
        if (url.pathname === "/graphql") {
          const operation = String(body.operationName);
          const variables = (body.variables ?? {}) as Record<string, string>;
          if (operation === "Servers") return json(200, { data: { servers: [...data.servers].map(([id, name]) => ({ id, name })) } });
          data.writes.push(`GraphQL ${operation}`);
          if (operation === "CreateServer") {
            const id = `srv-${next++}`;
            data.servers.set(id, variables.name ?? "");
            return json(200, { data: { createServer: { id, name: variables.name, owner: { id: "usr-1" } } } });
          }
          if (operation === "DeleteServer" && data.servers.delete(variables.id ?? "")) {
            data.deleted.push(`graphql/${variables.id}`);
            return json(200, { data: { deleteServer: { id: variables.id } } });
          }
          if (operation === "AddNote") {
            data.notes.push(variables.text ?? "");
            return json(200, { data: { addNote: { ok: true } } });
          }
          return json(200, { data: null, errors: [{ message: `Cannot run ${operation}` }] });
        }
        if (url.pathname === "/items" && request.method === "GET") return json(200, [...data.items].map(([id, title]) => ({ id, title })));
        if (request.method !== "GET") data.writes.push(`${request.method} ${url.pathname}`);
        if (url.pathname === "/items" && request.method === "POST") {
          if (!body.title) return json(400, { error: "A title is required." });
          const id = String(next++);
          data.items.set(id, String(body.title));
          return json(201, { item: { id: Number(id), title: body.title } });
        }
        const match = /^\/items\/(\w+)$/.exec(url.pathname);
        if (match && request.method === "DELETE" && data.items.delete(match[1]!)) {
          data.deleted.push(`items/${match[1]}`);
          response.writeHead(204, { "access-control-allow-origin": app });
          return response.end();
        }
        return json(404, { error: "Not found" });
      }),
    );
    await new Promise<void>((resolve) => servers[0]!.listen(APP_PORT, "127.0.0.1", resolve));
    // Every address, so the API answers on this machine's network address as well as on loopback.
    await new Promise<void>((resolve) => servers[1]!.listen(API_PORT, "0.0.0.0", resolve));
  });

  afterAll(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  });

  const ledgerOf = (dir: string) => JSON.parse(readFileSync(path.join(dir, "writes.json"), "utf8")) as WriteLedgerFile;

  it("lists the REST and GraphQL creates there, deletes only records the run created, and names the create it cannot attribute", async () => {
    data = seed();
    api = `http://127.0.0.1:${API_PORT}`;
    const run = await runAgainst(`${app}/`, { allowWrites: true, allowDeletes: true });
    const ledger = ledgerOf(run.dir);
    const apiWrites = ledger.writes.filter((write) => write.url.startsWith(api));
    expect(apiWrites.length, run.log).toBeGreaterThan(0);

    // Each create the API answered with a new record is listed as created, REST and GraphQL alike.
    const created = new Set(ledger.writes.filter((write) => write.created).map((write) => write.record));
    const made = data.writes.filter((write) => write === "POST /items" || write === "GraphQL CreateServer").length;
    expect([...created].filter((record) => record?.startsWith("items/")).length, run.log).toBeGreaterThan(0);
    expect([...created].filter((record) => record?.startsWith("graphql/srv-")).length, run.log).toBeGreaterThan(0);
    expect(created.size).toBeLessThanOrEqual(made);

    // Deletes reach only records the run created, and the seeded ones are still there.
    expect(data.deleted.length, run.log).toBeGreaterThan(0);
    for (const record of data.deleted) expect(created.has(record), `${record} was deleted but the run did not create it`).toBe(true);
    expect(data.items.get("1")).toBe("Seeded item");
    expect(data.servers.get("srv-1")).toBe("Seeded server");

    // The note's create named no record: writes.json and the summary say so.
    expect(data.notes.length, run.log).toBeGreaterThan(0);
    expect(ledger.writes.some((write) => write.unattributed && write.url === `${api}/graphql`)).toBe(true);
    const findings = JSON.parse(readFileSync(run.paths.findings, "utf8")) as { summary: RunSummary };
    expect(findings.summary.unattributedWrites).toContain(`POST 127.0.0.1:${API_PORT}/graphql`);
    expect(run.log).toContain("Not attributed:");
  });

  it("with --allow-writes, blocks every write to the API on a remote origin that writeOrigins does not list, and says which origin to add", async () => {
    data = seed();
    api = `http://${lan}:${API_PORT}`;
    const run = await runAgainst(`${app}/`, { allowWrites: true });
    expect(data.writes, run.log).toEqual([]);
    expect(ledgerOf(run.dir).writes.filter((write) => write.url.startsWith(api))).toEqual([]);
    const findings = JSON.parse(readFileSync(run.paths.findings, "utf8")) as { summary: RunSummary };
    expect(findings.summary.notTested?.count, run.log).toBeGreaterThan(0);
    expect(findings.summary.notTested?.origins).toEqual([api]);
    expect(run.log).toContain(`sent a write to ${api}, which writeOrigins in breakmyapp.config.json does not list`);
  });

  it("writes to that API, and lists what it wrote, once breakmyapp.config.json lists its origin", async () => {
    data = seed();
    api = `http://${lan}:${API_PORT}`;
    const cwd = mkdtempSync(path.join(os.tmpdir(), "bma-config-"));
    writeFileSync(path.join(cwd, "breakmyapp.config.json"), JSON.stringify({ writeOrigins: [api] }));
    const outDir = mkdtempSync(path.join(os.tmpdir(), "bma-apiledger-"));
    const { code, stderr } = await new Promise<{ code: number; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "src", "cli", "index.ts"), "test", `${app}/`, "--ai", "none", "--viewport", "desktop", "--allow-writes", "--browser", TEST_BROWSER, "--out", outDir],
        { cwd, env: { ...process.env, BREAKMYAPP_TELEMETRY: "0" }, stdio: ["ignore", "ignore", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      child.on("exit", (code) => resolve({ code: code ?? 1, stderr }));
    });
    expect([0, 1], stderr).toContain(code);
    expect(data.writes, stderr).toContain("POST /items");
    const ledger = ledgerOf(path.join(outDir, "latest"));
    expect(ledger.writes.some((write) => write.created && write.url === `${api}/items`), stderr).toBe(true);
    const findings = JSON.parse(readFileSync(path.join(outDir, "latest", "findings.json"), "utf8")) as { summary: RunSummary };
    expect(findings.summary.notTested?.origins).toBeUndefined();
  });
});

// The run routes every request to hold writes, and while a route is registered Playwright answers
// Chromium's CORS preflights itself. A write the API refuses at its preflight must still fail as the
// browser fails it: it never reaches the API, it is no finding, and it is listed as not checked.
describe("a write the API's CORS refuses at the preflight", () => {
  const PAGE_PORT = APP_PORT + 2;
  const DRAFTS_PORT = APP_PORT + 3;
  const received: string[] = [];
  const servers: Server[] = [];

  beforeAll(async () => {
    servers.push(
      createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>Drafts</title></head><body><h1>Drafts</h1><p id="status">Saving draft</p><script>
fetch('http://127.0.0.1:${DRAFTS_PORT}/drafts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  .then((response) => { document.getElementById('status').textContent = response.ok ? 'Saved' : 'Could not save'; })
  .catch(() => { document.getElementById('status').textContent = 'Could not save'; });
</script></body></html>`);
      }),
      // The preflight allows the origin but not the JSON content type, so a browser never sends the POST.
      createServer((request, response) => {
        received.push(`${request.method} ${request.url}`);
        if (request.method === "OPTIONS") {
          response.writeHead(204, { "access-control-allow-origin": "*" });
          return response.end();
        }
        response.writeHead(500, { "access-control-allow-origin": "*" });
        response.end("boom");
      }),
    );
    await new Promise<void>((resolve) => servers[0]!.listen(PAGE_PORT, "127.0.0.1", resolve));
    await new Promise<void>((resolve) => servers[1]!.listen(DRAFTS_PORT, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  });

  it("is not sent, reports no finding, and is listed as not checked, with --allow-writes", async () => {
    const run = await runAgainst(`http://127.0.0.1:${PAGE_PORT}/`, { allowWrites: true });
    expect(run.findings.map((finding) => `${finding.status} ${finding.title}`), run.log).toEqual([]);
    expect(received.filter((line) => !line.startsWith("OPTIONS")), run.log).toEqual([]);
    expect(run.summary.unreadRequests).toContain(`POST 127.0.0.1:${DRAFTS_PORT}/drafts`);
  });
});

describe("shared-handler deduplication, WebSocket 429 rate limits, and ConnectRPC reads", () => {
  let server: Server;
  let httpsServer: HttpsServer;
  let certDir = "";
  let baseUrl = "";
  let httpsBaseUrl = "";
  let reuseStatus = "429 Too Many Requests";
  let sameCaptureAttempt = 0;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method === "GET" && url.pathname === "/app.js") {
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        response.end(`
          const jump = document.getElementById("jump");
          if (jump) {
            jump.addEventListener("keydown", (event) => {
              if (event.key === "Enter") {
                const active = document.querySelector(".dropdown-active");
                console.log(active.dataset.value);
              }
            });
          }
          const form = document.getElementById("note-form");
          if (form) {
            form.addEventListener("submit", async (event) => {
              event.preventDefault();
              await fetch("/acme.v1.NoteService/CreateNote", {
                method: "POST",
                headers: { "connect-protocol-version": "1", "content-type": "application/json" },
                body: JSON.stringify({ title: document.getElementById("note-title").value }),
              });
              document.getElementById("saved").textContent = "Saved";
            });
          }
        `);
        return;
      }
      if (request.method === "POST" && url.pathname === "/acme.v1.NoteService/ListNotes") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ notes: [] }));
        return;
      }
      if (request.method === "POST" && url.pathname === "/acme.v1.NoteService/CreateNote") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "note-1" }));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/tasks/6b32ef147261097509fc7b34") {
        response.writeHead(429, { "content-type": "application/json", "retry-after": "60" });
        response.end(JSON.stringify({ error: "too many requests" }));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/keys/sk-abcdefgh12345678/usage") {
        response.writeHead(429, { "content-type": "application/json", "retry-after": "60" });
        response.end(JSON.stringify({ error: "too many requests" }));
        return;
      }
      if (request.method === "GET" && url.pathname === "/throttled.js") {
        response.writeHead(429, { "content-type": "text/javascript; charset=utf-8" });
        response.end("");
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/app-logs/6b32d49a771a6d2a60e85c53/log-user-in-app/home") {
        response.writeHead(429, { "content-type": "application/json", "retry-after": "60" });
        response.end(JSON.stringify({ error: "too many requests" }));
        return;
      }
      if (request.method === "GET" && url.pathname === "/rate-limited") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>Rate Limited</title></head><body><h1>Rate Limited</h1><script src="/throttled.js"></script><script>
          fetch("/api/tasks/6b32ef147261097509fc7b34").catch(() => {});
          fetch("/api/keys/sk-abcdefgh12345678/usage").catch(() => {});
          fetch("/api/app-logs/6b32d49a771a6d2a60e85c53/log-user-in-app/home", { method: "POST" }).catch(() => {});
        </script></body></html>`);
        return;
      }
      if (request.method === "GET" && url.pathname === "/verify-refresh") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>Refresh</title></head><body><h1>Refresh</h1><button id="refresh" type="button">Refresh</button><script>
          let calls = 0;
          const load = () => fetch("/api/refresh-items?n=" + (++calls)).catch(() => {});
          load();
          document.getElementById("refresh").addEventListener("click", load);
        </script></body></html>`);
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/refresh-items") {
        const n = Number(url.searchParams.get("n") ?? "1");
        response.writeHead(n === 1 ? 200 : 429, { "content-type": "application/json" });
        response.end(JSON.stringify(n === 1 ? { items: [] } : { error: "rate limited" }));
        return;
      }
      if (request.method === "GET" && url.pathname === "/doc-429") {
        response.writeHead(429, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>429</title></head><body><h1>Too Many Requests</h1></body></html>`);
        return;
      }
      if (request.method === "GET" && url.pathname === "/ws-broken") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>WS Broken</title></head><body><h1>WS Broken</h1><script>
          const wsOk429 = new WebSocket("ws://" + location.host + "/ws-429");
          wsOk429.onerror = () => {};
          const wsFail500 = new WebSocket("ws://" + location.host + "/ws-429-fail");
          wsFail500.onerror = () => {};
        </script></body></html>`);
        return;
      }
      if (request.method === "GET" && url.pathname === "/ws-reuse-1") {
        reuseStatus = "429 Too Many Requests";
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>WS Reuse 1</title></head><body><h1>WS Reuse 1</h1><a href="/ws-reuse-2">Next</a><script>
          const ws = new WebSocket("ws://" + location.host + "/ws-reuse");
          ws.onerror = () => {};
        </script></body></html>`);
        return;
      }
      if (request.method === "GET" && url.pathname === "/ws-reuse-2") {
        reuseStatus = "500 Internal Server Error";
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>WS Reuse 2</title></head><body><h1>WS Reuse 2</h1><script>
          const ws = new WebSocket("ws://" + location.host + "/ws-reuse");
          ws.onerror = () => {};
        </script></body></html>`);
        return;
      }
      if (request.method === "GET" && url.pathname === "/ws-same-capture") {
        sameCaptureAttempt = 0;
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>WS Same Capture</title></head><body><h1>WS Same Capture</h1><script>
          const first = new WebSocket("ws://" + location.host + "/ws-same");
          first.onerror = () => {
            const second = new WebSocket("ws://" + location.host + "/ws-same");
            second.onerror = () => {};
          };
        </script></body></html>`);
        return;
      }
      const title = url.pathname === "/about" ? "About" : "Home";
      const extra =
        url.pathname === "/"
          ? `<form id="note-form"><label for="note-title">Title</label><input id="note-title" name="title" type="text" required><button type="submit">Add note</button></form><p id="saved"></p>
             <script>
               fetch("/acme.v1.NoteService/ListNotes", { method: "POST", headers: { "connect-protocol-version": "1", "content-type": "application/json" }, body: "{}" });
               const ws = new WebSocket("ws://" + location.host + "/ws-429");
               ws.onerror = () => {};
             </script>`
          : "<p>About page</p>";
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html lang="en"><head><title>${title}</title></head><body>
        <header><nav><a href="/">Home</a> <a href="/about">About</a></nav></header>
        <main><div class="toolbar"><input id="jump" type="text" aria-label="Jump to project"></div><h1>${title}</h1>${extra}</main>
        <script src="/app.js"></script>
      </body></html>`);
    });
    server.on("upgrade", (request, socket) => {
      let status = "500 Internal Server Error";
      if (request.url === "/ws-429") status = "429 Too Many Requests";
      else if (request.url === "/ws-reuse") status = reuseStatus;
      else if (request.url === "/ws-same") {
        sameCaptureAttempt += 1;
        status = sameCaptureAttempt === 1 ? "429 Too Many Requests" : "500 Internal Server Error";
      }
      socket.write(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      socket.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;

    certDir = mkdtempSync(path.join(os.tmpdir(), "bma-wss-cert-"));
    const keyPath = path.join(certDir, "key.pem");
    const certPath = path.join(certDir, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    httpsServer = createHttpsServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (request, response) => {
      const url = new URL(request.url ?? "/", "https://127.0.0.1");
      if (url.pathname === "/foreign-doc-429") {
        response.writeHead(429, { "content-type": "text/html; charset=utf-8" });
        response.end(`<!doctype html><html lang="en"><head><title>Foreign 429</title></head><body><h1>Foreign 429</h1></body></html>`);
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      if (url.pathname === "/ws-broken") {
        response.end(`<!doctype html><html lang="en"><head><title>WSS Broken</title></head><body><h1>WSS Broken</h1><script>
          const wsOk429 = new WebSocket("wss://" + location.host + "/ws-429");
          wsOk429.onerror = () => {};
          const wsFail500 = new WebSocket("wss://" + location.host + "/ws-429-fail");
          wsFail500.onerror = () => {};
        </script></body></html>`);
        return;
      }
      response.end(`<!doctype html><html lang="en"><head><title>WSS 429</title></head><body><h1>WSS 429</h1><script>
        const ws = new WebSocket("wss://" + location.host + "/ws-429");
        ws.onerror = () => {};
      </script></body></html>`);
    });
    httpsServer.on("upgrade", (request, socket) => {
      const status = request.url === "/ws-429" ? "429 Too Many Requests" : "500 Internal Server Error";
      socket.write(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      socket.end();
    });
    await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", resolve));
    const httpsAddress = httpsServer.address();
    httpsBaseUrl = `https://127.0.0.1:${typeof httpsAddress === "object" && httpsAddress ? httpsAddress.port : 0}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
    if (certDir) rmSync(certDir, { recursive: true, force: true });
  });

  it("folds shared-toolbar exceptions across routes and excludes ConnectRPC reads from writes.json", async () => {
    const run = await runAgainst(`${baseUrl}/`, { allowWrites: true, viewport: "desktop" });
    const confirmed = run.findings.filter((finding) => finding.status === "confirmed");
    expect(confirmed, run.log).toHaveLength(1);
    expect(confirmed[0]?.title).toContain("Jump to project");
    expect(confirmed[0]?.occurrences).toContain("/about");
    const ledger = JSON.parse(readFileSync(path.join(run.dir, "writes.json"), "utf8")) as WriteLedgerFile;
    expect(ledger.writes.some((write) => write.url.includes("ListNotes"))).toBe(false);
    expect(ledger.writes.some((write) => write.url.includes("CreateNote"))).toBe(true);
    expect(run.summary.unattributedWrites ?? []).not.toContain("POST /acme.v1.NoteService/ListNotes");
  });

  it("exempts HTTP 429 WebSocket handshakes per capture while still reporting HTTP 500 WebSocket failures", async () => {
    const brokenWs = await runAgainst(`${baseUrl}/ws-broken`, { viewport: "desktop" });
    const wsFindings = brokenWs.findings.filter((finding) => finding.status === "confirmed");
    expect(wsFindings, brokenWs.log).toHaveLength(1);
    expect(wsFindings[0]?.evidence.summary, brokenWs.log).toContain("/ws-429-fail");

    // A 429 on /ws-reuse on page 1 must not hide a later HTTP 500 on the same /ws-reuse URL on page 2.
    const reuseWs = await runAgainst(`${baseUrl}/ws-reuse-1`, { viewport: "desktop" });
    const reuseFindings = reuseWs.findings.filter((finding) => finding.status === "confirmed");
    expect(reuseFindings, reuseWs.log).toHaveLength(1);
    expect(reuseFindings[0]?.route, reuseWs.log).toBe("/ws-reuse-2");
    expect(reuseFindings[0]?.evidence.summary, reuseWs.log).toContain("/ws-reuse");

    // A 429 followed by a 500 on the same URL within one capture must still report the 500 failure.
    const sameCaptureWs = await runAgainst(`${baseUrl}/ws-same-capture`, { viewport: "desktop" });
    const sameFindings = sameCaptureWs.findings.filter((finding) => finding.status === "confirmed");
    expect(sameFindings, sameCaptureWs.log).toHaveLength(1);
    expect(sameFindings[0]?.evidence.summary, sameCaptureWs.log).toContain("/ws-same");
  });

  it("exempts same-origin HTTP 429 API, script, and vendor responses while recording redacted app endpoints and handling late closes and verify", async () => {
    const throttled = await runAgainst(`${baseUrl}/rate-limited`, { viewport: "desktop" });
    expect(throttled.findings, throttled.log).toEqual([]);
    expect(throttled.summary.rateLimitedRequests, throttled.log).toEqual([
      "GET /api/keys/[redacted]/usage",
      "GET /api/tasks/:id",
      "GET /throttled.js",
    ]);
    expect(throttled.log).toContain("Rate limited: 3 endpoints answered HTTP 429 during the run");
    expect(readFileSync(throttled.paths.report, "utf8")).toContain("GET /api/keys/[redacted]/usage");

    // Late 429 arriving without flushCapture() is collected on close(), and foreign-origin document 429 is excluded.
    const session = await BrowserSession.launch({
      headed: false,
      viewport: "desktop",
      browser: TEST_BROWSER,
      origin: baseUrl,
    });
    try {
      const ctx = await session.newContext({ viewport: "desktop" });
      await ctx.page.goto(`${baseUrl}/rate-limited`, { waitUntil: "networkidle" });
      await ctx.page.goto(`${httpsBaseUrl}/foreign-doc-429`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      await ctx.close();
      expect([...session.rateLimitedRequests].sort()).toEqual([
        "GET /api/keys/[redacted]/usage",
        "GET /api/tasks/:id",
        "GET /throttled.js",
      ]);
    } finally {
      await session.close();
    }

    // verifyFinding returns steps_failed (exit 2) when Refresh gets 429 after initial load 200, and on main-document 429.
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "bma-verify-429-"));
    try {
      const refreshFinding: Finding = {
        id: "BMA-0001",
        title: "Clicking Refresh fails",
        category: "http-failure",
        severity: "high",
        confidence: "high",
        status: "confirmed",
        url: `${baseUrl}/verify-refresh`,
        route: "/verify-refresh",
        browser: TEST_BROWSER,
        viewport: "desktop",
        description: "Refresh request failed.",
        expected: "The request succeeds.",
        actual: "GET /api/refresh-items → 500",
        steps: [
          { kind: "navigate", url: `${baseUrl}/verify-refresh`, description: "/verify-refresh" },
          { kind: "click", locator: { role: "button", name: "Refresh" }, description: 'click "Refresh"' },
        ],
        evidence: { console: [], network: [], summary: "GET /api/refresh-items → 500" },
        timestamp: "2026-12-28T00:00:00.000Z",
        reproduction: { attempted: true, succeeded: true, note: "Reproduced." },
        assertion: { kind: "http_status", method: "GET", url: `${baseUrl}/api/refresh-items`, value: "500" },
        signature: "net:GET:/api/refresh-items:500",
      };
      const refreshResult = await verifyFinding(refreshFinding, tmpDir);
      expect(refreshResult.status).toBe("steps_failed");
      expect(refreshResult.exitCode).toBe(2);
      expect(refreshResult.message).toContain("429");

      const docFinding: Finding = {
        ...refreshFinding,
        id: "BMA-0002",
        url: `${baseUrl}/doc-429`,
        route: "/doc-429",
        steps: [{ kind: "navigate", url: `${baseUrl}/doc-429`, description: "/doc-429" }],
      };
      const docResult = await verifyFinding(docFinding, tmpDir);
      expect(docResult.status).toBe("steps_failed");
      expect(docResult.exitCode).toBe(2);
      expect(docResult.message).toContain("429");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("exempts HTTPS wss:// 429 handshakes while still reporting wss:// 500 failures", async () => {
    const cleanWss = await runAgainst(`${httpsBaseUrl}/`, { viewport: "desktop" });
    expect(cleanWss.findings.filter((finding) => finding.status === "confirmed"), cleanWss.log).toHaveLength(0);

    const brokenWss = await runAgainst(`${httpsBaseUrl}/ws-broken`, { viewport: "desktop" });
    const wssFindings = brokenWss.findings.filter((finding) => finding.status === "confirmed");
    expect(wssFindings, brokenWss.log).toHaveLength(1);
    expect(wssFindings[0]?.evidence.summary, brokenWss.log).toContain("/ws-429-fail");
  });
});
