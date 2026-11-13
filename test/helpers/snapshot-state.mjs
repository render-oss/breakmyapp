// Used as the first part of a --teardown command in the tests: save the fixture's data as it
// is after the run and before teardown, so a test can check what the run left.
import { writeFileSync } from "node:fs";
import path from "node:path";

const response = await fetch(new URL("/api/state", process.env.BREAKMYAPP_ORIGIN));
writeFileSync(path.join(process.env.BREAKMYAPP_RUN_DIR, "state-before-teardown.json"), await response.text());
