import { describe, expect, it } from "vitest";
import type { BrowserSession } from "../../src/browser/session.js";
import type { PageRecord, TestConfig } from "../../src/core/types.js";
import { runDeletePass } from "../../src/explorer/deletes.js";

const config = { allowWrites: true, allowDeletes: true, viewport: "desktop", origin: "http://localhost:3000" } as TestConfig;
const page = { url: "http://localhost:3000/tasks", buttons: [{ name: "Delete" }] } as unknown as PageRecord;

async function pass(stops: Array<string | undefined>) {
  let opened = 0;
  let closed = false;
  const session = {
    ledger: { createdRecords: () => ["Task bma-1"] },
    newContext: async () => {
      opened += 1;
      return { close: async () => void (closed = true) };
    },
  } as unknown as BrowserSession;
  const covered: Array<[string | undefined, string | undefined]> = [];
  const deletes = await runDeletePass(session, config, [page], {
    onCandidate: async () => undefined,
    shouldStop: () => stops.shift(),
    cover: (url, skipped) => covered.push([url, skipped]),
    log: () => undefined,
  });
  return { deletes, opened, closed, covered };
}

describe("delete pass coverage", () => {
  it("says the run stopped when it stopped before the delete pass began", async () => {
    expect(await pass(["reached the time limit of 60s"])).toEqual({
      deletes: 0,
      opened: 0,
      closed: false,
      covered: [[undefined, "the run stopped first: reached the time limit of 60s"]],
    });
  });

  it("says the run stopped when it stops the delete pass before its pages are done", async () => {
    expect(await pass([undefined, "interrupted"])).toEqual({
      deletes: 0,
      opened: 1,
      closed: true,
      covered: [[undefined, "the run stopped first: interrupted"]],
    });
  });
});
