// Parse the BUGS variable into the set of planted bugs that are on.
// BUGS=all turns every bug on, BUGS= (or no BUGS) turns all off, BUGS=a,b turns on the bugs a and b.
import { readFileSync } from "node:fs";

export const manifest = JSON.parse(readFileSync(new URL("./bugs.json", import.meta.url), "utf8"));
export const BUG_IDS = manifest.bugs.map((bug) => bug.id);

/** Returns the set of bug IDs that are on. Throws for an unknown ID, so a typo cannot give a clean build by accident. */
export function parseBugs(value = "") {
  const text = value.trim();
  if (text === "") return new Set();
  if (text === "all") return new Set(BUG_IDS);
  const ids = text.split(",").map((id) => id.trim()).filter(Boolean);
  const unknown = ids.filter((id) => !BUG_IDS.includes(id));
  if (unknown.length > 0) throw new Error(`Unknown bug ID in BUGS: ${unknown.join(", ")}. See benchmark/bugbench/bugs.json.`);
  return new Set(ids);
}
