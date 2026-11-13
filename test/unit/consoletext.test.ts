import { describe, expect, it } from "vitest";
import { detect, type DetectInput } from "../../src/detectors/index.js";
import type { Capture } from "../../src/core/types.js";

const origin = "http://app.test";
const empty = (): Capture => ({ pageErrors: [], consoleErrors: [], network: [], navigations: [] });
const load = (capture: Capture): DetectInput => ({
  capture,
  pageUrl: `${origin}/docs`,
  origin,
  steps: [{ kind: "navigate", url: `${origin}/docs`, description: "/docs" }],
  context: { kind: "load" },
  isLanding: false,
});

describe("console messages that name third parties", () => {
  it("drops a CSP block of a vendor script", () => {
    const capture = empty();
    capture.consoleErrors.push({
      type: "console",
      text: "Loading the script 'https://static.ads-twitter.com/uwt.js' violates the following Content Security Policy directive: \"script-src 'self'\".",
      url: `${origin}/docs`,
    });
    expect(detect(load(capture))).toEqual([]);
  });

  it("drops a load error that names only a foreign URL", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: "Refused to load https://cdn.example-widgets.com/w.js because it is not allowed", url: `${origin}/docs` });
    expect(detect(load(capture))).toEqual([]);
  });

  it("keeps a CSP block of the application's own script", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: `Loading the script '${origin}/static/app.js' violates the following Content Security Policy directive`, url: `${origin}/docs` });
    expect(detect(load(capture))).toHaveLength(1);
  });

  it("keeps a console error that names no URL at all", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: "Warning: Each child in a list should have a unique key prop", url: `${origin}/app.js` });
    expect(detect(load(capture))).toHaveLength(1);
  });
});
