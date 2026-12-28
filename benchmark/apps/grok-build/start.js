import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const expressInstalled = existsSync(join(root, "node_modules", "express"));

if (!expressInstalled) {
  const result = spawnSync("npm", ["install"], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

await import("./server.js");
