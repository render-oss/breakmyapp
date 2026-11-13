import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WriteLedgerFile } from "../../src/core/ledger.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";
import { ScriptedProvider } from "../helpers/scriptedprovider.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

interface Item {
  id: number;
  title: string;
}
interface State {
  accounts: Array<{ id: number; items: Item[] }>;
}

function runCli(args: string[], cwd = root, interruptAfterMs?: number): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "src", "cli", "index.ts"), ...args], {
      cwd,
      env: { ...process.env, BREAKMYAPP_TELEMETRY: "0" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    if (interruptAfterMs !== undefined) {
      // Interrupt once setup has started, as Ctrl-C or a cancelled CI job would.
      const timer = setInterval(() => {
        if (stderr.includes("Running setup")) {
          clearInterval(timer);
          setTimeout(() => child.kill("SIGINT"), interruptAfterMs);
        }
      }, 50);
      child.on("exit", () => clearInterval(timer));
    }
    child.on("exit", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

describe("safe writes", () => {
  let fixture: Fixture;
  const state = async (): Promise<State> => (await fetch(new URL("/api/state", fixture.url))).json() as Promise<State>;

  beforeAll(async () => {
    fixture = await startFixture("writes", 4418);
  });

  afterAll(async () => {
    await fixture.stop();
  });

  it("creates, edits, and deletes on a test account, lists each write, and tears down to the data it started with", async () => {
    const before = await state();
    const outDir = mkdtempSync(path.join(os.tmpdir(), "bma-writes-"));
    const { code, stderr } = await runCli([
      "test",
      fixture.url,
      "--ai",
      "none",
      "--viewport",
      "desktop",
      "--allow-writes",
      "--allow-deletes",
      "--setup",
      "node fixtures/writes/setup.mjs",
      "--teardown",
      "node test/helpers/snapshot-state.mjs && node fixtures/writes/teardown.mjs",
      "--out",
      outDir,
    ]);
    expect(code, stderr).toBe(0);

    const runDir = path.join(outDir, "latest");
    const ledger = JSON.parse(readFileSync(path.join(runDir, "writes.json"), "utf8")) as WriteLedgerFile;
    expect(ledger.tag).toMatch(/^bma-[0-9a-f]{6}$/);
    const created = new Set(ledger.writes.filter((write) => write.created).map((write) => write.record));
    const edited = ledger.writes.filter((write) => write.method === "PUT" && write.status === 200).map((write) => write.record);
    const deleted = ledger.writes.filter((write) => write.method === "DELETE" && write.status === 204).map((write) => write.record);
    expect(created.size).toBeGreaterThan(0);
    expect(edited.some((record) => created.has(record))).toBe(true);
    expect(deleted.length).toBeGreaterThan(0);
    // Deletes touch only records the run created.
    for (const record of deleted) expect(created.has(record), `${record} was deleted but not created by the run`).toBe(true);

    // After the run and before teardown: the seeded items of the test account survive, the run's
    // own items are gone, and what the run wrote carries its tag.
    const mid = JSON.parse(readFileSync(path.join(runDir, "state-before-teardown.json"), "utf8")) as State;
    const testAccount = mid.accounts.find((account) => !before.accounts.some((existing) => existing.id === account.id));
    expect(testAccount).toBeDefined();
    const left = testAccount!.items.map((item) => `items/${item.id}`);
    expect(left.filter((record) => !created.has(record))).toHaveLength(2);
    expect(left.filter((record) => created.has(record))).toEqual([]);
    expect(testAccount!.items.every((item) => item.title.includes(ledger.tag))).toBe(true);

    expect(stderr).toMatch(/Teardown removed \d+ leftover items/);
    expect(await state()).toEqual(before);
  });

  it("refuses --allow-writes against a remote origin missing from writeOrigins, before it sends anything", async () => {
    const cwd = mkdtempSync(path.join(os.tmpdir(), "bma-config-"));
    const missing = await runCli(["test", "https://staging.example.invalid", "--allow-writes", "--yes"], cwd);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toMatch(/Refusing to write to https:\/\/staging\.example\.invalid: .*writeOrigins/);
    expect(missing.stderr).not.toMatch(/Cannot reach/);

    writeFileSync(path.join(cwd, "breakmyapp.config.json"), JSON.stringify({ writeOrigins: ["https://staging.example.org"] }));
    const typo = await runCli(["test", "https://staging.example.invalid", "--allow-writes", "--yes"], cwd);
    expect(typo.code).toBe(2);
    expect(typo.stderr).toMatch(/Add it to "writeOrigins" in .*breakmyapp\.config\.json/);
  });

  it("runs teardown when setup fails, and does not start the run", async () => {
    const outDir = mkdtempSync(path.join(os.tmpdir(), "bma-writes-"));
    const { code, stderr } = await runCli(["test", fixture.url, "--ai", "none", "--setup", "node -e \"process.exit(3)\"", "--teardown", "node -e \"console.error('teardown ran')\"", "--out", outDir]);
    expect(code).toBe(2);
    expect(stderr).toMatch(/Setup exited with code 3/);
    expect(stderr).toMatch(/teardown ran/);
    expect(stderr).not.toMatch(/BreakMyApp \d/);
  });

  it("runs teardown when the run is interrupted during setup", async () => {
    const outDir = mkdtempSync(path.join(os.tmpdir(), "bma-writes-"));
    const { code, stderr } = await runCli(
      ["test", fixture.url, "--ai", "none", "--setup", "node -e \"setTimeout(() => {}, 20000)\"", "--teardown", "node -e \"console.error('teardown ran')\"", "--out", outDir],
      root,
      1_000,
    );
    expect(stderr).toMatch(/Setup was interrupted/);
    expect(stderr).toMatch(/teardown ran/);
    expect(code).toBe(130);
  });

  it("lets the agent delete only a record it created, and types tagged values when it gives none", async () => {
    const seed = (await (await fetch(new URL("/api/seed", fixture.url), { method: "POST" })).json()) as { token: string; items: number[] };
    const stateFile = path.join(mkdtempSync(path.join(os.tmpdir(), "bma-state-")), "state.json");
    writeFileSync(stateFile, JSON.stringify({ cookies: [{ name: "session", value: seed.token, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] }));

    const provider = new ScriptedProvider([
      { calls: [{ name: "navigate_internal", input: { path: "/items" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "click_element", input: { ref: "b1" } }] },
      { calls: [{ name: "fill_input", input: { ref: "f1.title" } }] },
      { calls: [{ name: "click_element", input: { ref: "f1.submit" } }] },
      { calls: [{ name: "list_interactive_elements", input: {} }] },
      { calls: [{ name: "click_element", input: { ref: "b1" } }] },
    ]);
    const result = await runAgainst(fixture.url, {
      maxPages: 1,
      allowDeletes: true,
      runTag: "bma-test01",
      storageStatePath: stateFile,
      agent: { provider, maxSteps: 20, maxTokens: 1_000_000, maxActions: 20 },
    });

    const refused = provider.resultData(2, 0);
    expect(String(refused.error)).toMatch(/not on a record this run created/);
    const deleted = provider.resultData(6, 0);
    expect(deleted.error, JSON.stringify(deleted)).toBeUndefined();
    expect(deleted.url).toMatch(/\/items$/);

    const writes = result.ledger.writes;
    const created = writes.find((write) => write.created);
    expect(created?.record).toMatch(/^items\/\d+$/);
    expect(writes.filter((write) => write.method === "DELETE").map((write) => write.record)).toEqual([created?.record]);

    const account = (await state()).accounts.find((entry) => entry.items.some((item) => seed.items.includes(item.id)));
    expect(account?.items.map((item) => item.id)).toEqual(seed.items);
    await fetch(new URL("/api/account", fixture.url), { method: "DELETE", headers: { cookie: `session=${seed.token}` } });
  });
});
