// Setup for the writes fixture: create a fresh test account through the app's own API and
// write its session as a Playwright storage state to $BREAKMYAPP_STORAGE_STATE.
// Usage: breakmyapp test http://127.0.0.1:4320 --setup "node fixtures/writes/setup.mjs" ...
import { writeFileSync } from "node:fs";

const origin = process.env.BREAKMYAPP_ORIGIN;
const statePath = process.env.BREAKMYAPP_STORAGE_STATE;
if (!origin || !statePath) {
  console.error("Run this from breakmyapp --setup: BREAKMYAPP_ORIGIN and BREAKMYAPP_STORAGE_STATE must be set.");
  process.exit(2);
}

const response = await fetch(new URL("/api/seed", origin), { method: "POST" });
if (!response.ok) {
  console.error(`Seeding failed with HTTP ${response.status}.`);
  process.exit(1);
}
const { token, account } = await response.json();
const { hostname } = new URL(origin);
writeFileSync(
  statePath,
  JSON.stringify({
    cookies: [{ name: "session", value: token, domain: hostname, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }],
    origins: [],
  }),
);
console.log(`Created test account ${account} for run ${process.env.BREAKMYAPP_RUN_TAG}.`);
