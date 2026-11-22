import { describe, expect, it } from "vitest";
import type { BrowserSession } from "../../src/browser/session.js";
import type { PageRecord, TestConfig } from "../../src/core/types.js";
import { runDeletePass } from "../../src/explorer/deletes.js";

describe("delete pass coverage", () => {
  it("says the run stopped when it stops the delete pass before its pages are done", async () => {
    let closed = false;
    const session = {
      ledger: { createdRecords: () => ["Task bma-1"] },
      newContext: async () => ({ close: async () => void (closed = true) }),
    } as unknown as BrowserSession;
    const config = { allowWrites: true, allowDeletes: true, viewport: "desktop", origin: "http://localhost:3000" } as TestConfig;
    const page = { url: "http://localhost:3000/tasks", buttons: [{ name: "Delete" }] } as unknown as PageRecord;
    const covered: Array<[string | undefined, string | undefined]> = [];
    const deletes = await runDeletePass(session, config, [page], {
      onCandidate: async () => undefined,
      shouldStop: () => "reached the time limit of 60s",
      cover: (url, skipped) => covered.push([url, skipped]),
      log: () => undefined,
    });
    expect(deletes).toBe(0);
    expect(closed).toBe(true);
    expect(covered).toEqual([[undefined, "the run stopped first: reached the time limit of 60s"]]);
  });
});
