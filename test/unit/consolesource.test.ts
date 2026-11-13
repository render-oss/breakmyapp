import { describe, expect, it } from "vitest";
import { detect, type DetectInput } from "../../src/detectors/index.js";
import type { Capture } from "../../src/core/types.js";

const origin = "http://app.test";
const empty = (): Capture => ({ pageErrors: [], consoleErrors: [], network: [], navigations: [] });
const load = (capture: Capture): DetectInput => ({
  capture,
  pageUrl: `${origin}/contact`,
  origin,
  steps: [{ kind: "navigate", url: `${origin}/contact`, description: "/contact" }],
  context: { kind: "load" },
  isLanding: false,
});

describe("console and exception sources", () => {
  it("keeps console errors from the application's own scripts", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: "Warning: React does not recognize the `onNavigate` prop", url: `${origin}/_next/static/chunks/app.js` });
    expect(detect(load(capture))).toHaveLength(1);
  });

  it("drops console errors logged from another origin, such as a third-party iframe", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: "requestStorageAccess: Permission denied", url: "https://www.google.com/recaptcha/api2/anchor" });
    expect(detect(load(capture))).toEqual([]);
  });

  it("drops console errors logged by a known vendor script, even when proxied through the origin", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: "Internal Server Error", url: `${origin}/seg/cdn/analytics.min.js` });
    expect(detect(load(capture))).toEqual([]);
  });

  it("drops exceptions whose stack starts in a vendor or foreign script, and keeps the app's own", () => {
    const capture = empty();
    capture.pageErrors.push({ type: "pageerror", text: "TypeError: x is undefined", stack: `TypeError: x is undefined\n    at track (https://cdn.segment.com/analytics.js/v1/abc/analytics.min.js:1:200)` });
    capture.pageErrors.push({ type: "pageerror", text: "TypeError: y is undefined", stack: `TypeError: y is undefined\n    at render (${origin}/app.js:10:5)` });
    capture.pageErrors.push({ type: "pageerror", text: "ReferenceError: z is not defined" });
    const findings = detect(load(capture));
    expect(findings.map((finding) => finding.actual)).toEqual(["TypeError: y is undefined", "ReferenceError: z is not defined"]);
  });
});
