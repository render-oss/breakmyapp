import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { findingsFileSchema, FINDINGS_SCHEMA_VERSION, type FindingsFile } from "../findings/schema.js";
import type { A11yViolation, BaselineComparison, Finding, PageRecord, RunSummary } from "../core/types.js";

export function buildFindingsFile(
  summary: RunSummary,
  findings: Finding[],
  pages: PageRecord[],
  accessibility: A11yViolation[] = [],
  baseline?: BaselineComparison,
): FindingsFile {
  const file = { schemaVersion: FINDINGS_SCHEMA_VERSION, summary, findings, pages, accessibility, ...(baseline ? { baseline } : {}) } satisfies FindingsFile;
  return findingsFileSchema.parse(file);
}

export function writeFindingsFile(dir: string, file: FindingsFile): string {
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "findings.json");
  writeFileSync(target, `${JSON.stringify(file, null, 2)}\n`);
  return target;
}
