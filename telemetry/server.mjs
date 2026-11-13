import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { parsePayload } from "./payload.mjs";

const MAX_BODY_BYTES = 64 * 1024;

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Stop keeping the body, but read it to the end, so the client gets the 413.
        request.removeAllListeners("data");
        request.resume();
        reject(new Error("too large"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

/** The HTTP server. `store.insert(payload)` keeps one validated run. It never sees the request. */
export function createTelemetryServer(store) {
  return createServer(async (request, response) => {
    const send = (status) => {
      response.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      response.end();
    };
    if (request.method === "GET" && request.url === "/healthz") return send(200);
    if (request.url !== "/v1/runs") return send(404);
    if (request.method !== "POST") return send(405);
    let raw;
    try {
      raw = await readBody(request);
    } catch {
      return send(413);
    }
    let payload;
    try {
      payload = parsePayload(JSON.parse(raw));
    } catch {
      payload = undefined;
    }
    if (!payload) return send(400);
    try {
      await store.insert(payload);
    } catch (error) {
      console.error(`could not store a run: ${error instanceof Error ? error.message : String(error)}`);
      return send(503);
    }
    send(202);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { createPostgresStore } = await import("./store.mjs");
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  const store = await createPostgresStore(process.env.DATABASE_URL);
  const server = createTelemetryServer(store);
  const port = Number(process.env.PORT ?? 10000);
  server.listen(port, () => console.log(`telemetry listening on port ${port}`));
  const stop = () => server.close(() => store.close().then(() => process.exit(0)));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
