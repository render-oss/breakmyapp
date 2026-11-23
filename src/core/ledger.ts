import { writeFileSync } from "node:fs";
import type { BrowserContext, Response } from "playwright";
import { redactString } from "../findings/redact.js";
import { isAppTraffic } from "../detectors/thirdparty.js";
import { isWriteMethod, requestName } from "./scope.js";

/** One state-changing request to the target origin or to the application's API on another origin. */
export interface WriteEntry {
  at: string;
  method: string;
  url: string;
  status: number;
  /** The record ID from the response body, the Location header, or the request path. */
  id?: string;
  /** The record as "<collection>/<id>", for example "items/17". */
  record?: string;
  /** True when the request created the record: a successful POST to a collection. */
  created?: boolean;
  /**
   * True for a successful POST to a collection that named no record the ledger could tell was new:
   * it may have created one that is not listed as created, which --allow-deletes cannot delete and
   * teardown has to find another way.
   */
  unattributed?: boolean;
}

export interface WriteLedgerFile {
  runId: string;
  tag: string;
  origin: string;
  writes: WriteEntry[];
}

const ID_LIKE = /^(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{1,64}$/;
const ID_KEYS = ["id", "_id", "uuid"];

function pathSegments(pathname: string): string[] {
  return pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
}

/**
 * The ID a JSON response names: the `id`, `_id`, or `uuid` of the shallowest objects in it that
 * carry one, such as {"id": 17}, {"item": {"id": 17}}, or a GraphQL answer's
 * {"data": {"createServer": {"id": "a1"}}}. Objects inside those, such as the record's owner, do
 * not count. When that level holds more than one ID, as two mutations do, the response is not about
 * one record, and `several` is true. A list is not looked into: a POST that answers with records, such
 * as a search or the whole collection, names no one of them as the record it made.
 */
export function idFromBody(body: unknown): { id?: string; several?: true } {
  let level: unknown[] = [body];
  while (level.length > 0) {
    const ids = new Set<string>();
    const next: unknown[] = [];
    for (const value of level) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      const key = ID_KEYS.find((name) => typeof record[name] === "string" || typeof record[name] === "number");
      if (key) ids.add(String(record[key]));
      else next.push(...Object.values(record));
    }
    if (ids.size === 1) return { id: [...ids][0] };
    if (ids.size > 1) return { several: true };
    level = next;
  }
  return {};
}

/**
 * The type of the operation a GraphQL request runs, "query", "mutation", or "subscription", read
 * from its JSON body's `query` document and `operationName`. Undefined when the body is not a GraphQL
 * request, or names no operation the document has, as a persisted query that sends only a hash. A
 * batch is a "mutation" when any of its operations is.
 */
export function graphqlOperation(requestBody: string | undefined): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(requestBody ?? "");
  } catch {
    return undefined;
  }
  const types = (Array.isArray(parsed) ? parsed : [parsed]).map((request) => {
    if (!request || typeof request !== "object" || typeof (request as { query?: unknown }).query !== "string") return undefined;
    const { query, operationName } = request as { query: string; operationName?: unknown };
    return operationType(query, typeof operationName === "string" ? operationName : undefined);
  });
  if (types.includes("mutation")) return "mutation";
  return types.length === 1 ? types[0] : undefined;
}

/** The type of the named operation of a GraphQL document, or of its only one. A shorthand `{ … }` is a query. */
function operationType(document: string, name: string | undefined): string | undefined {
  // Without strings and comments, every brace is the document's own.
  const text = document.replace(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"/g, '""').replace(/#[^\n\r]*/g, "");
  const operations: Array<{ type: string; name?: string }> = [];
  let depth = 0;
  let head = "";
  for (const char of text) {
    if (char === "{") {
      if (depth === 0) {
        const [, type = "query", opName] = /^\s*(query|mutation|subscription|fragment)?\s*([_A-Za-z][_0-9A-Za-z]*)?/.exec(head) ?? [];
        if (type !== "fragment") operations.push({ type, name: opName });
        head = "";
      }
      depth += 1;
    } else if (char === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0) head += char;
  }
  const chosen = name === undefined ? (operations.length === 1 ? operations[0] : undefined) : operations.find((operation) => operation.name === name);
  return chosen?.type;
}

/** A field that names a record: `id`, `_id`, `uuid`, or one ending in `Id` or `_id`, such as `projectId`. */
const ID_FIELD = /^(id|_id|uuid)$|[a-z0-9]Id$|_id$/;
/** An argument of a GraphQL document that names a record, as `deleteServer(id: "a1")`. */
const GRAPHQL_ID_ARGUMENT = /\b(\w+)\s*:\s*(?:"([^"\\]*)"|([\w-]+))/g;

/**
 * The IDs a request names by its structure: its path segments, the values of its ID fields in a
 * JSON or form body (at any depth, so GraphQL variables count), and the ID arguments written into a
 * GraphQL document. A response ID among them is a record the request already knew.
 */
function requestIds(url: URL, segments: string[], requestBody: string | undefined): Set<string> {
  const ids = new Set(segments);
  const add = (key: string, value: unknown) => {
    if (ID_FIELD.test(key) && (typeof value === "string" || typeof value === "number")) ids.add(String(value));
  };
  const walk = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      add(key, item);
      if (key === "query" && typeof item === "string") for (const [, name, quoted, bare] of item.matchAll(GRAPHQL_ID_ARGUMENT)) add(name!, quoted ?? bare);
      walk(item);
    }
  };
  try {
    walk(JSON.parse(requestBody ?? ""));
  } catch {
    for (const [key, value] of new URLSearchParams(requestBody ?? "")) add(key, value);
  }
  return ids;
}

/** The record a path names, as "items/17" for /api/items/17 or /api/items/17/archive. */
function recordOnPath(segments: string[]): Pick<WriteEntry, "id" | "record"> {
  let index = segments.length - 1;
  while (index >= 0 && !ID_LIKE.test(segments[index]!)) index -= 1;
  return index >= 1 ? { id: segments[index], record: `${segments[index - 1]}/${segments[index]}`.toLowerCase() } : {};
}

/**
 * Describe a write: which record it touched and whether it created that record.
 * A POST to a collection path (the last segment is not an ID) creates a record when its response
 * names one ID the request did not: one the server made. A GraphQL request is a POST to one path, so
 * the same rule applies to it, for a mutation only; a query sent as a POST creates nothing.
 * A request to a path that names an ID changes or deletes that record. A successful POST to a
 * collection that names no new ID is `unattributed`: it may have created a record the ledger cannot name.
 */
export function describeWrite(input: {
  method: string;
  url: string;
  status: number;
  /** The parsed JSON response, when it had one. */
  body?: unknown;
  /** The request's body as sent. */
  requestBody?: string;
  location?: string;
}): Pick<WriteEntry, "id" | "record" | "created" | "unattributed"> {
  const url = new URL(input.url);
  const segments = pathSegments(url.pathname);
  const last = segments.at(-1);
  const ok = input.status >= 200 && input.status < 400;
  const onPath = recordOnPath(segments);
  if (input.method !== "POST" || !last || ID_LIKE.test(last)) return onPath;
  const operation = graphqlOperation(input.requestBody);
  if (operation !== undefined && operation !== "mutation") return {};
  const named = idFromBody(input.body);
  let id = named.id;
  let collection = last;
  if (!id && !named.several && input.location) {
    const located = pathSegments(new URL(input.location, url).pathname);
    const locatedId = located.at(-1);
    if (locatedId && ID_LIKE.test(locatedId) && located.length >= 2) {
      id = locatedId;
      collection = located.at(-2)!;
    }
  }
  if (id && !requestIds(url, segments, input.requestBody).has(id)) return { id, record: `${collection}/${id}`.toLowerCase(), created: ok };
  // POST /items/17/archive that answers {"id": 17} acts on record 17, which its path names.
  if (id && segments.includes(id)) return onPath;
  // An ID the body named may be a record the request changed, such as a GraphQL update, or one the
  // client chose for a record it created: the ledger cannot tell which.
  if (id) return ok ? { id, unattributed: true } : { id };
  return ok ? { ...onPath, unattributed: true } : onPath;
}

/**
 * Lists every state-changing request (POST, PUT, PATCH, DELETE) that any browser context of the
 * run sends as the application's own traffic (isAppTraffic): to the target origin, or to its API on
 * another origin. It writes the list to writes.json in the run folder.
 * Teardown commands and people use it to find and remove what the run created.
 */
export class WriteLedger {
  readonly writes: WriteEntry[] = [];
  private file?: string;
  private meta: Omit<WriteLedgerFile, "writes">;
  private pending = new Set<Promise<void>>();

  constructor(origin: string, meta: { runId?: string; tag?: string } = {}) {
    this.meta = { runId: meta.runId ?? "", tag: meta.tag ?? "", origin };
  }

  /** Start writing the ledger to a file. Writes already seen are saved at once. */
  open(file: string, meta: { runId: string; tag: string }): void {
    this.file = file;
    this.meta = { ...this.meta, ...meta };
    this.save();
  }

  watch(context: BrowserContext): void {
    context.on("response", (response) => {
      const request = response.request();
      const method = request.method();
      if (!isWriteMethod(method, { withDelete: true }) || !isAppTraffic(response.url(), request.resourceType(), this.meta.origin)) return;
      const task = this.add(method, response).finally(() => this.pending.delete(task));
      this.pending.add(task);
    });
  }

  private async add(method: string, response: Response): Promise<void> {
    const entry: WriteEntry = { at: new Date().toISOString(), method, url: redactString(response.url()), status: response.status() };
    this.writes.push(entry);
    let body: unknown;
    try {
      if ((response.headers()["content-type"] ?? "").includes("json")) body = await response.json();
    } catch {
      // The body is gone when the page navigated or the context closed. The path and Location header are what is left.
    }
    try {
      const requestBody = response.request().postData() ?? undefined;
      Object.assign(entry, describeWrite({ method, url: response.url(), status: entry.status, body, requestBody, location: response.headers().location }));
    } catch {
      // An unparsable URL keeps the entry without a record.
    }
    this.save();
  }

  /** The records this run created, as "<collection>/<id>" in lower case. */
  createdRecords(): string[] {
    return [...new Set(this.writes.filter((entry) => entry.created && entry.record).map((entry) => entry.record!))];
  }

  /** The writes that may have created a record the ledger could not name, as "POST /api/login" or "POST api.example.com/graphql". */
  unattributed(): string[] {
    return [...new Set(this.writes.filter((entry) => entry.unattributed).map((entry) => `${entry.method} ${requestName(entry.url, this.meta.origin)}`))];
  }

  /** Wait for the responses still being read, then write the file. */
  async flush(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
    this.save();
  }

  toJSON(): WriteLedgerFile {
    return { ...this.meta, writes: this.writes };
  }

  private save(): void {
    if (this.file) writeFileSync(this.file, `${JSON.stringify(this.toJSON(), null, 2)}\n`);
  }
}
