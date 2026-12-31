import { z } from "zod";

export const FINDINGS_SCHEMA_VERSION = 1;

const locatorSchema = z.object({
  role: z.string().optional(),
  name: z.string().optional(),
  css: z.string().optional(),
  label: z.string().optional(),
});

export const actionSchema = z.object({
  kind: z.enum(["navigate", "click", "fill", "select", "submit", "hover", "press", "scroll", "drag", "upload", "dialog"]),
  url: z.string().optional(),
  locator: locatorSchema.optional(),
  target: locatorSchema.optional(),
  value: z.string().optional(),
  text: z.string().optional(),
  description: z.string(),
  unique: z.boolean().optional(),
  today: z.boolean().optional(),
  via: locatorSchema.optional(),
  lands: z.string().optional(),
  guard: z.boolean().optional(),
});

const consoleEventSchema = z.object({
  type: z.string(),
  text: z.string(),
  url: z.string().optional(),
  stack: z.string().optional(),
});

const networkEventSchema = z.object({
  method: z.string(),
  url: z.string(),
  status: z.number().optional(),
  failure: z.string().optional(),
  resourceType: z.string(),
  mainFrame: z.boolean().optional(),
});

const assertionKinds = ["visible_text", "url_contains", "no_page_error", "http_status", "layout", "element_state", "element_count", "field_value", "console_error"] as const;

export const assertionSchema = z.object({
  kind: z.enum([...assertionKinds, "all"]),
  value: z.string(),
  method: z.string().optional(),
  url: z.string().optional(),
  element: locatorSchema.extend({ text: z.string().optional() }).optional(),
  get all() {
    return z.array(assertionSchema).optional();
  },
});

export const findingSchema = z.object({
  id: z.string().regex(/^BMA-\d{4}$/),
  title: z.string().min(1),
  category: z.enum(["javascript-error", "navigation", "http-failure", "resource-failure", "interaction", "form", "responsive"]),
  severity: z.enum(["critical", "high", "medium", "low", "informational"]),
  confidence: z.enum(["high", "medium", "low"]),
  status: z.enum(["confirmed", "suspected"]),
  url: z.string(),
  route: z.string(),
  browser: z.enum(["chromium", "firefox", "webkit"]),
  viewport: z.enum(["desktop", "mobile"]),
  description: z.string(),
  expected: z.string(),
  actual: z.string(),
  steps: z.array(actionSchema).min(1),
  evidence: z.object({
    screenshot: z.string().optional(),
    marked: z.string().optional(),
    trace: z.string().optional(),
    console: z.array(consoleEventSchema),
    network: z.array(networkEventSchema),
    element: locatorSchema.optional(),
    summary: z.string(),
  }),
  timestamp: z.string(),
  reproduction: z.object({
    attempted: z.boolean(),
    succeeded: z.boolean(),
    note: z.string(),
    storageState: z.string().optional(),
    signedOutUrl: z.string().optional(),
    firstNavLanded: z.string().optional(),
  }),
  testFile: z.string().optional(),
  assertion: assertionSchema.optional(),
  signature: z.string(),
  occurrences: z.array(z.string()).optional(),
  change: z.enum(["new", "open", "flaky"]).optional(),
  baselineId: z.string().optional(),
  ignored: z.string().optional(),
  proof: z
    .object({
      line: z.string(),
      observed: z.array(z.string()),
      before: z.array(z.string()).optional(),
      replays: z.number(),
      shown: z.number(),
      suspected: z.string().optional(),
    })
    .optional(),
  rationale: z.object({ basis: z.enum(["page_text", "brief", "convention", "other_page"]), text: z.string() }).optional(),
  impact: z.enum(["data_loss", "blocked_task", "wrong_information", "cosmetic"]).optional(),
});

export const pageRecordSchema = z.object({
  url: z.string(),
  route: z.string(),
  title: z.string(),
  status: z.number().optional(),
  depth: z.number(),
  source: z.string().optional(),
  viewport: z.enum(["desktop", "mobile"]),
  screenshot: z.string().optional(),
  links: z.array(z.string()),
  buttons: z.array(z.object({ role: z.string(), name: z.string(), locator: locatorSchema, href: z.string().optional() })),
  forms: z.array(z.any()),
  selects: z.array(z.any()),
  interactions: z.number(),
  findingIds: z.array(z.string()),
  loadMs: z.number(),
  redirectedTo: z.string().optional(),
});

export const summarySchema = z.object({
  schemaVersion: z.literal(1),
  version: z.string(),
  runId: z.string(),
  target: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  durationMs: z.number(),
  pages: z.number(),
  interactions: z.number(),
  viewports: z.array(z.enum(["desktop", "mobile"])),
  limits: z.object({ maxPages: z.number(), maxActions: z.number(), maxDepth: z.number(), timeoutMs: z.number() }),
  unlimited: z.boolean().optional(),
  accessibilityChecked: z.boolean().default(false),
  counts: z.object({
    critical: z.number(),
    high: z.number(),
    medium: z.number(),
    low: z.number(),
    informational: z.number(),
    confirmed: z.number(),
    suspected: z.number(),
    accessibility: z.number(),
    ignored: z.number().optional(),
  }),
  changes: z
    .object({ baseline: z.string(), new: z.number(), open: z.number(), fixed: z.number(), flaky: z.number(), unchecked: z.number() })
    .optional(),
  score: z.object({ value: z.number().nullable(), reason: z.string().optional(), pages: z.number(), interactions: z.number() }),
  timeToFirstFindingMs: z.number().nullable(),
  stoppedEarly: z.string().optional(),
  checks: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        ran: z.array(z.string()),
        skipped: z.array(z.object({ route: z.string().optional(), reason: z.string() })),
      }),
    )
    .optional(),
  unreadRequests: z.array(z.string()).optional(),
  rateLimitedRequests: z.array(z.string()).optional(),
  notTested: z.object({ count: z.number(), routes: z.array(z.string()), origins: z.array(z.string()).optional() }).optional(),
  unattributedWrites: z.array(z.string()).optional(),
  agent: z.string().optional(),
  agentTokens: z.object({ input: z.number(), cachedInput: z.number(), cacheWrite: z.number(), output: z.number(), total: z.number() }).optional(),
  agentCostUsd: z.number().optional(),
  agentConfirmed: z.number().optional(),
  agentError: z.string().optional(),
  projectDir: z.string().optional(),
  prioritizedRoutes: z.array(z.string()).optional(),
  brief: z.string().optional(),
});

export const a11yViolationSchema = z.object({
  id: z.string(),
  rule: z.string(),
  impact: z.enum(["critical", "serious", "moderate", "minor"]),
  description: z.string(),
  help: z.string(),
  helpUrl: z.string(),
  url: z.string(),
  route: z.string(),
  viewport: z.enum(["desktop", "mobile"]),
  nodes: z.array(z.object({ target: z.string(), html: z.string(), failure: z.string() })),
});

const baselineEntrySchema = z.object({
  id: z.string(),
  title: z.string(),
  severity: z.enum(["critical", "high", "medium", "low", "informational"]),
  route: z.string(),
  viewport: z.enum(["desktop", "mobile"]),
  signature: z.string(),
  note: z.string(),
});

export const baselineSchema = z.object({
  runId: z.string(),
  target: z.string(),
  startedAt: z.string(),
  fixed: z.array(baselineEntrySchema),
  open: z.array(baselineEntrySchema),
  unchecked: z.array(baselineEntrySchema),
});

export const findingsFileSchema = z.object({
  schemaVersion: z.literal(FINDINGS_SCHEMA_VERSION),
  summary: summarySchema,
  findings: z.array(findingSchema),
  pages: z.array(pageRecordSchema),
  accessibility: z.array(a11yViolationSchema),
  /** With `--baseline`: the confirmed findings of that run that this run did not see. */
  baseline: baselineSchema.optional(),
});

export type FindingsFile = z.infer<typeof findingsFileSchema>;
