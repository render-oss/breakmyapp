import { z } from "zod";

// The payload documented in docs/telemetry.md and built by src/core/telemetry.ts.
// The schema is strict: a field that is not documented is refused, not stored.
const label = z.string().regex(/^[a-z][a-z-]{0,39}$/);
const count = z.number().int().nonnegative().max(1_000_000_000);

export const payloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    version: z.string().regex(/^[0-9A-Za-z.+-]{1,40}$/),
    os: z.string().min(1).max(100),
    nodeVersion: z.string().regex(/^v[0-9.]{1,20}$/),
    durationMs: count,
    pages: count,
    interactions: count,
    findings: z.array(z.object({ category: label, severity: label, status: label }).strict()).max(1_000),
    accessibility: count,
    timeToFirstFindingMs: count.nullable(),
    ai: z.object({ ran: z.boolean(), mode: z.enum(["standalone", "mcp"]).optional() }).strict(),
  })
  .strict();

/** The payload when it matches the documented schema, else undefined. */
export function parsePayload(value) {
  const result = payloadSchema.safeParse(value);
  return result.success ? result.data : undefined;
}
