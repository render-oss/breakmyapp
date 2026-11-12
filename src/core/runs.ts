import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { findingsFileSchema, type FindingsFile } from "../findings/schema.js";
import { findProjectDir, fixContext, type FixContext } from "../fix/prompt.js";
import type { Finding } from "./types.js";

export interface LoadedRun {
  /** The run's own folder. */
  dir: string;
  data: FindingsFile;
}

/** Reads a run's findings.json from a run folder. */
export function loadRunDir(dir: string): LoadedRun {
  const file = path.join(dir, "findings.json");
  if (!existsSync(file)) throw new Error(`No run found at ${dir}. Run "breakmyapp test <url>" first.`);
  return { dir, data: findingsFileSchema.parse(JSON.parse(readFileSync(file, "utf8"))) };
}

/** Reads a run by its ID under the output directory, or the latest run. */
export function loadRun(outDir: string, runId?: string): LoadedRun {
  const { dir, data } = loadRunDir(path.resolve(outDir, runId ?? "latest"));
  // The run's own folder, not "latest": a later run moves "latest", and paths in a brief must stay valid.
  const own = path.resolve(outDir, data.summary.runId);
  return { dir: existsSync(path.join(own, "findings.json")) ? own : dir, data };
}

/** Paths for the fix prompts of a run: the project folder the run recorded, when it still exists. */
export function runFixContext(run: LoadedRun): FixContext {
  const recorded = run.data.summary.projectDir;
  return fixContext(run.dir, run.data.summary.runId, recorded && existsSync(recorded) ? recorded : findProjectDir());
}

export function findFinding(data: FindingsFile, findingId: string): Finding | undefined {
  return data.findings.find((item) => item.id === findingId.toUpperCase());
}
