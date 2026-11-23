import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isAppTraffic } from "../detectors/thirdparty.js";
import { isLocalHost } from "./scope.js";

/** The project configuration file. Commit it, so the list of write origins is reviewed like code. */
export const CONFIG_FILE = "breakmyapp.config.json";

const configSchema = z.looseObject({
  writeOrigins: z.array(z.string()).default([]),
});

export interface ProjectConfig {
  file?: string;
  writeOrigins: string[];
}

/** Read breakmyapp.config.json from the given folder. A missing file is an empty configuration. */
export function loadProjectConfig(cwd = process.cwd()): ProjectConfig {
  const file = path.join(cwd, CONFIG_FILE);
  if (!existsSync(file)) return { writeOrigins: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`${file} is not valid: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  const writeOrigins = parsed.data.writeOrigins.map((entry) => {
    try {
      return new URL(entry).origin;
    } catch {
      throw new Error(`${file}: "${entry}" in writeOrigins is not a URL. Write an origin such as https://staging.example.com.`);
    }
  });
  return { file, writeOrigins };
}

/**
 * Writes to a remote origin need that origin in writeOrigins, so a typo in the URL cannot point
 * writes at production. Local origins need no entry.
 */
export function checkWriteOrigin(origin: string, local: boolean, config: ProjectConfig): { ok: true } | { ok: false; reason: string } {
  if (local || config.writeOrigins.includes(origin)) return { ok: true };
  const where = config.file ? `Add it to "writeOrigins" in ${config.file}` : `Create ${CONFIG_FILE} in this folder with {"writeOrigins": ["${origin}"]}`;
  return {
    ok: false,
    reason: `Refusing to write to ${origin}: it is not a local origin and it is not listed in writeOrigins. ${where} and commit it, or leave out --allow-writes.`,
  };
}

/**
 * Which writes the browser may send, in the run and in every replay of it. Without --allow-writes,
 * none. With it, every write but one to the application's API on another origin (isAppTraffic) that
 * is remote and not in writeOrigins: the target's origin passed checkWriteOrigin before the run, and
 * the API it writes to gets the same check, so a front end pointed at a production API cannot change
 * it. A write that is not the application's own, such as an analytics vendor's, goes through.
 */
export interface WritePolicy extends WriteFlags {
  /** The target's origin. */
  origin: string;
}

/** What a run may write, whatever its target: --allow-writes and the writeOrigins of breakmyapp.config.json. */
export interface WriteFlags {
  allowWrites: boolean;
  writeOrigins: readonly string[];
}

/** Whether the browser may send this write under the policy. See WritePolicy. */
export function writeAllowed(url: string, resourceType: string, policy: WritePolicy): boolean {
  if (!policy.allowWrites) return false;
  if (!isAppTraffic(url, resourceType, policy.origin)) return true;
  const target = new URL(url);
  return target.origin === policy.origin || checkWriteOrigin(target.origin, isLocalHost(target.hostname), { writeOrigins: [...policy.writeOrigins] }).ok;
}
