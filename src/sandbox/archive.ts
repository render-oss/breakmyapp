import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

/** Packs `paths` (defaulting to `.`) inside `sourceDir` into a POSIX tar archive at `tarFile`. */
export function packTar(sourceDir: string, tarFile: string, paths: readonly string[] = ["."]): void {
  execFileSync("tar", ["-cf", tarFile, "-C", sourceDir, ...paths], {
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function hasUnsafeSegment(entry: string): boolean {
  const normalized = entry.split("\\").join("/");
  if (normalized.startsWith("/") || normalized.includes("\0")) return true;
  for (const segment of normalized.split("/")) {
    if (segment === "..") return true;
  }
  return false;
}

/**
 * Validates `tar -tvf` and `tar -tf` output before extraction so an archive from a remote sandbox
 * can contain only regular files and directories confined within `destDir`.
 */
export function validateTarEntries(verboseListing: string, nameListing: string, destDir: string): void {
  const resolvedDest = path.resolve(destDir);
  const verboseLines = verboseListing.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line)).filter((line) => line.length > 0);
  for (const line of verboseLines) {
    const kind = line[0];
    if (kind !== "-" && kind !== "d") {
      throw new Error(`Refusing to extract archive entry with unsupported file type "${kind ?? ""}".`);
    }
  }
  const names = nameListing.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line)).filter((line) => line.length > 0);
  if (names.length !== verboseLines.length) {
    throw new Error("Refusing to extract archive: entry listing count mismatch.");
  }
  for (const name of names) {
    if (hasUnsafeSegment(name)) {
      throw new Error(`Refusing to extract unsafe archive path "${name}".`);
    }
    const target = path.resolve(resolvedDest, name);
    if (target !== resolvedDest && !target.startsWith(`${resolvedDest}${path.sep}`)) {
      throw new Error(`Refusing to extract archive path outside destination: "${name}".`);
    }
  }
}

/** Validates every entry in `tarFile` and extracts regular files and directories into `destDir`. */
export function extractTar(tarFile: string, destDir: string): void {
  const verboseListing = execFileSync("tar", ["-tvf", tarFile], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const nameListing = execFileSync("tar", ["-tf", tarFile], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  validateTarEntries(verboseListing, nameListing, destDir);
  mkdirSync(destDir, { recursive: true });
  execFileSync("tar", ["-xf", tarFile, "-C", destDir, "--no-same-owner", "--no-same-permissions"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
}
