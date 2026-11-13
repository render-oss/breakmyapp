import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionOptions } from "../../src/browser/session.js";
import type { Finding } from "../../src/core/types.js";

// Records the options of each browser launch and stops there, so no browser starts.
const launches: SessionOptions[] = [];
vi.mock("../../src/browser/session.js", () => ({
  BrowserSession: {
    launch: async (options: SessionOptions) => {
      launches.push(options);
      throw new Error("no browser in unit tests");
    },
  },
}));

const { verifyFinding } = await import("../../src/findings/verify.js");
const { buildProgram } = await import("../../src/cli/index.js");

afterEach(() => {
  launches.length = 0;
  process.exitCode = undefined;
});

describe("the engine of a launch", () => {
  it("verify replays a finding in the engine that found it", async () => {
    const finding = {
      id: "BMA-0001",
      url: "http://app.test/",
      browser: "webkit",
      viewport: "mobile",
      steps: [{ kind: "navigate", url: "http://app.test/", description: "/" }],
      reproduction: { attempted: true, succeeded: true, note: "ok" },
      assertion: { kind: "no_page_error", value: "TypeError: x" },
    } as unknown as Finding;
    await expect(verifyFinding(finding, "/tmp/run")).rejects.toThrow("no browser in unit tests");
    expect(launches).toEqual([expect.objectContaining({ browser: "webkit", viewport: "mobile" })]);
  });

  it("mcp refuses an engine it does not know", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await buildProgram().parseAsync(["node", "breakmyapp", "mcp", "--browser", "edge"]);
    expect(process.exitCode).toBe(2);
    expect(stderr).toHaveBeenCalledWith('--browser must be chromium, firefox, or webkit, not "edge".\n');
    expect(launches).toEqual([]);
    stderr.mockRestore();
  });
});
