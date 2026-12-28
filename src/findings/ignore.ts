import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Finding } from "../core/types.js";
import { checkKey, occurrenceSignatures, stableSignature } from "./baseline.js";

/** The team's list of findings to leave out, in the project folder. Commit it, so it is reviewed like code. */
export const IGNORE_FILE = path.join(".breakmyapp", "ignore.json");

const entrySchema = z.object({
  /** The finding's signature without its origin and run tag, as two runs share it. */
  signature: z.string(),
  /** The page pattern, viewport, and saved check, for a finding whose signature changes between runs. */
  check: z.string().optional(),
  title: z.string(),
  reason: z.string().min(1),
  added: z.string(),
});

const fileSchema = z.object({
  version: z.literal(1),
  ignored: z.array(entrySchema),
});

export type IgnoreEntry = z.infer<typeof entrySchema>;

/** Reads the ignore file of a project folder. A missing file ignores nothing. */
export function loadIgnores(projectDir: string): IgnoreEntry[] {
  const file = path.join(projectDir, IGNORE_FILE);
  if (!existsSync(file)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = fileSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`${file} is not valid: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  return parsed.data.ignored;
}

function saveIgnores(projectDir: string, ignored: IgnoreEntry[]): string {
  const file = path.join(projectDir, IGNORE_FILE);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ version: 1, ignored }, null, 2)}\n`);
  return file;
}

function matchesIgnoreEntry(signatures: ReadonlySet<string>, check: string | undefined, entry: IgnoreEntry): boolean {
  return signatures.has(entry.signature) || (check !== undefined && entry.check === check);
}

/** The entry that ignores this finding, if any (matching its primary route or any folded occurrence route). */
export function ignoreEntryFor(finding: Finding, ignored: IgnoreEntry[]): IgnoreEntry | undefined {
  const signatures = new Set([stableSignature(finding), ...occurrenceSignatures(finding)]);
  const bySignature = ignored.find((entry) => signatures.has(entry.signature));
  if (bySignature) return bySignature;
  const check = checkKey(finding);
  return check !== undefined ? ignored.find((entry) => entry.check === check) : undefined;
}

/** Marks the ignored findings with their reason, in place, and clears the mark from the others. Returns the number ignored. */
export function applyIgnores(findings: Finding[], ignored: IgnoreEntry[]): number {
  let count = 0;
  for (const finding of findings) {
    const entry = ignoreEntryFor(finding, ignored);
    if (entry) {
      finding.ignored = entry.reason;
      count += 1;
    } else {
      delete finding.ignored;
    }
  }
  return count;
}

/** Adds a finding to the ignore file, or replaces any matching entries with one updated entry. Returns the file. */
export function addIgnore(projectDir: string, finding: Finding, reason: string, now = new Date()): string {
  const ignored = loadIgnores(projectDir);
  const signatures = new Set([stableSignature(finding), ...occurrenceSignatures(finding)]);
  const check = checkKey(finding);
  const entry: IgnoreEntry = { signature: stableSignature(finding), check, title: finding.title, reason, added: now.toISOString().slice(0, 10) };
  let replaced = false;
  const next: IgnoreEntry[] = [];
  for (const item of ignored) {
    if (matchesIgnoreEntry(signatures, check, item)) {
      if (!replaced) {
        next.push(entry);
        replaced = true;
      }
      continue;
    }
    next.push(item);
  }
  if (!replaced) next.push(entry);
  return saveIgnores(projectDir, next);
}

/** Removes every entry that ignores this finding. Returns the file, or undefined when nothing ignored it. */
export function removeIgnore(projectDir: string, finding: Finding): string | undefined {
  const ignored = loadIgnores(projectDir);
  const signatures = new Set([stableSignature(finding), ...occurrenceSignatures(finding)]);
  const check = checkKey(finding);
  const next = ignored.filter((item) => !matchesIgnoreEntry(signatures, check, item));
  if (next.length === ignored.length) return undefined;
  return saveIgnores(projectDir, next);
}
