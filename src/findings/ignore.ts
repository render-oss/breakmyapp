import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Finding } from "../core/types.js";
import { checkKey, stableSignature } from "./baseline.js";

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

/** The entry that ignores this finding, if any. */
export function ignoreEntryFor(finding: Finding, ignored: IgnoreEntry[]): IgnoreEntry | undefined {
  const signature = stableSignature(finding);
  const check = checkKey(finding);
  return ignored.find((entry) => entry.signature === signature) ?? (check ? ignored.find((entry) => entry.check === check) : undefined);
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

/** Adds a finding to the ignore file, or replaces the reason of the entry that already ignores it. Returns the file. */
export function addIgnore(projectDir: string, finding: Finding, reason: string, now = new Date()): string {
  const ignored = loadIgnores(projectDir);
  const existing = ignoreEntryFor(finding, ignored);
  const entry: IgnoreEntry = { signature: stableSignature(finding), check: checkKey(finding), title: finding.title, reason, added: now.toISOString().slice(0, 10) };
  return saveIgnores(projectDir, existing ? ignored.map((item) => (item === existing ? entry : item)) : [...ignored, entry]);
}

/** Removes the entry that ignores this finding. Returns the file, or undefined when nothing ignored it. */
export function removeIgnore(projectDir: string, finding: Finding): string | undefined {
  const ignored = loadIgnores(projectDir);
  const existing = ignoreEntryFor(finding, ignored);
  if (!existing) return undefined;
  return saveIgnores(projectDir, ignored.filter((item) => item !== existing));
}
