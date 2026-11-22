import { writeFileSync } from "node:fs";
import type { BrowserContext, Response } from "playwright";
import { redactString } from "../findings/redact.js";
import { isAppTraffic } from "../detectors/thirdparty.js";
import { fromForeignFrame } from "../browser/session.js";

/** One state-changing request of the application: to the target origin, or to its API on another (`isAppTraffic`). */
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
}

export interface WriteLedgerFile {
  runId: string;
  tag: string;
  origin: string;
  writes: WriteEntry[];
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const ID_LIKE = /^(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{1,64}$/;

function pathSegments(pathname: string): string[] {
  return pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
}

/** Find a record ID in a JSON response body: `id`, `_id`, or `uuid`, at the top level or one level down. */
export function idFromBody(body: unknown): string | undefined {
  const pick = (value: unknown): string | undefined => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    for (const key of ["id", "_id", "uuid"]) {
      const id = record[key];
      if (typeof id === "string" || typeof id === "number") return String(id);
    }
    return undefined;
  };
  const top = pick(body);
  if (top) return top;
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  for (const value of Object.values(body as Record<string, unknown>)) {
    const nested = pick(value);
    if (nested) return nested;
  }
  return undefined;
}

/**
 * Describe a write: which record it touched and whether it created that record.
 * A POST to a collection path (the last segment is not an ID) creates a record, when the
 * response names a new ID. A request to a path that ends in an ID changes or deletes that record.
 */
export function describeWrite(input: { method: string; url: string; status: number; bodyId?: string; location?: string }): Pick<WriteEntry, "id" | "record" | "created"> {
  const url = new URL(input.url);
  const segments = pathSegments(url.pathname);
  const last = segments.at(-1);
  const ok = input.status >= 200 && input.status < 400;
  if (input.method === "POST" && last && !ID_LIKE.test(last)) {
    let id = input.bodyId;
    let collection = last;
    if (!id && input.location) {
      const located = pathSegments(new URL(input.location, url).pathname);
      const locatedId = located.at(-1);
      if (locatedId && ID_LIKE.test(locatedId) && located.length >= 2) {
        id = locatedId;
        collection = located.at(-2)!;
      }
    }
    // POST /items/17/archive that answers {"id": 17} acts on record 17; it does not create one.
    if (id && !segments.includes(id)) return { id, record: `${collection}/${id}`.toLowerCase(), created: ok };
  }
  if (last && ID_LIKE.test(last) && segments.length >= 2) {
    return { id: last, record: `${segments.at(-2)}/${last}`.toLowerCase() };
  }
  // An action on a record, for example POST /items/17/archive.
  let index = segments.length - 1;
  while (index >= 0 && !ID_LIKE.test(segments[index]!)) index -= 1;
  if (index >= 1) return { id: segments[index], record: `${segments[index - 1]}/${segments[index]}`.toLowerCase() };
  return {};
}

/**
 * Lists every state-changing request (POST, PUT, PATCH, DELETE) of the application's that any browser
 * context of the run sends, to the target origin or to its API on another, and writes the list to
 * writes.json in the run folder.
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
      if (!WRITE_METHODS.has(method)) return;
      if (fromForeignFrame(request) || !isAppTraffic({ url: response.url(), resourceType: request.resourceType() }, this.meta.origin)) return;
      const task = this.add(method, response).finally(() => this.pending.delete(task));
      this.pending.add(task);
    });
  }

  private async add(method: string, response: Response): Promise<void> {
    const entry: WriteEntry = { at: new Date().toISOString(), method, url: redactString(response.url()), status: response.status() };
    this.writes.push(entry);
    let bodyId: string | undefined;
    try {
      if ((response.headers()["content-type"] ?? "").includes("json")) bodyId = idFromBody(await response.json());
    } catch {
      // The body is gone when the page navigated or the context closed. The path and Location header are enough.
    }
    try {
      Object.assign(entry, describeWrite({ method, url: response.url(), status: entry.status, bodyId, location: response.headers().location }));
    } catch {
      // An unparsable URL keeps the entry without a record.
    }
    this.save();
  }

  /** The records this run created, as "<collection>/<id>" in lower case. */
  createdRecords(): string[] {
    return [...new Set(this.writes.filter((entry) => entry.created && entry.record).map((entry) => entry.record!))];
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
