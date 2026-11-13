// Teardown for the writes fixture: delete every item the run created that still exists, then
// the test account that setup created. It reads the write ledger at $BREAKMYAPP_WRITES.
import { readFileSync } from "node:fs";

const origin = process.env.BREAKMYAPP_ORIGIN;
const statePath = process.env.BREAKMYAPP_STORAGE_STATE;
const ledgerPath = process.env.BREAKMYAPP_WRITES;
if (!origin || !statePath || !ledgerPath) {
  console.error("Run this from breakmyapp --teardown: BREAKMYAPP_ORIGIN, BREAKMYAPP_STORAGE_STATE, and BREAKMYAPP_WRITES must be set.");
  process.exit(2);
}

let state;
try {
  state = JSON.parse(readFileSync(statePath, "utf8"));
} catch {
  console.log("No storage state: setup did not create an account, so there is nothing to remove.");
  process.exit(0);
}
const token = state.cookies.find((cookie) => cookie.name === "session")?.value;
const headers = { cookie: `session=${token}` };

const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
const created = [...new Set(ledger.writes.filter((write) => write.created && write.record?.startsWith("items/")).map((write) => write.record))];
let removed = 0;
for (const record of created) {
  const response = await fetch(new URL(`/api/${record}`, origin), { method: "DELETE", headers });
  if (response.status === 204) removed += 1;
  else if (response.status !== 404) {
    console.error(`Could not delete ${record}: HTTP ${response.status}.`);
    process.exit(1);
  }
}
const account = await fetch(new URL("/api/account", origin), { method: "DELETE", headers });
if (account.status !== 204) {
  console.error(`Could not delete the test account: HTTP ${account.status}.`);
  process.exit(1);
}
console.log(`Teardown removed ${removed} leftover items of ${created.length} created, and the test account.`);
