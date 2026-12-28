import { describe, expect, it } from "vitest";
import { APP_TRAFFIC_SOURCE, isAppTraffic, isIgnored, thirdPartyVendor } from "../../src/detectors/thirdparty.js";
import { detect, type DetectInput } from "../../src/detectors/index.js";
import { replayValues } from "../../src/findings/identity.js";
import { deterministicVerifier } from "../../src/findings/reproduce.js";
import type { Capture } from "../../src/core/types.js";

const origin = "http://app.test";
const empty = (): Capture => ({ pageErrors: [], consoleErrors: [], network: [], navigations: [] });
const load = (pageUrl: string, capture: Capture, ignore: string[] = []): DetectInput => ({
  capture,
  pageUrl,
  origin,
  steps: [{ kind: "navigate", url: pageUrl, description: pageUrl }],
  context: { kind: "load" },
  isLanding: false,
  ignore,
});

describe("thirdPartyVendor", () => {
  it("recognizes vendors by host and by proxied path", () => {
    expect(thirdPartyVendor("https://cdn.segment.com/analytics.js/v1/abc/analytics.min.js")).toBe("Segment");
    expect(thirdPartyVendor("http://localhost:3000/seg/cdn/v1/projects/fJmVw6k6XUNdrBUw6HjdrLJ8QZrQZsGE/settings")).toBe("Segment");
    expect(thirdPartyVendor("http://localhost:3000/oc/cdn/AzZf4RUVBUPZc66vt/5eef/osano.js")).toBe("Osano");
    expect(thirdPartyVendor("https://www.googletagmanager.com/gtm.js?id=GTM-1")).toBe("Google Tag Manager");
    expect(thirdPartyVendor("https://app.lovable.app/__l5e/trackevents")).toBe("Lovable Analytics");
    expect(thirdPartyVendor("https://app.lovable.app/__l5e/events.1aaeb38f4bee2c20.js")).toBe("Lovable Analytics");
    expect(thirdPartyVendor("https://i.replit.com/script.js")).toBe("Replit Analytics");
    expect(thirdPartyVendor("https://i.replit.com/api/send")).toBe("Replit Analytics");
    expect(thirdPartyVendor("https://team-task-hub-bma.replit.app/api/projects")).toBeUndefined();
    expect(thirdPartyVendor("https://api.replit.com/v1/repls")).toBeUndefined();
    expect(thirdPartyVendor("https://evil-i.replit.com/api/send")).toBeUndefined();
    expect(thirdPartyVendor("https://bright-flow-sync-pro.base44.app/api/app-logs/6b32d49a771a6d2a60e85c53/log-user-in-app/Home")).toBe("Base44 Analytics");
    expect(thirdPartyVendor("https://bright-flow-sync-pro.base44.app/api/apps/6b32d49a771a6d2a60e85c53/analytics/track/batch")).toBe("Base44 Analytics");
    expect(thirdPartyVendor("https://bright-flow-sync-pro.base44.app/api/apps/6b32d49a771a6d2a60e85c53/entities/Project")).toBeUndefined();
    expect(thirdPartyVendor("http://localhost:3000/api/app-logs/list")).toBeUndefined();
    expect(thirdPartyVendor("http://localhost:3000/api/bookmarks?url=https://i.replit.com/script.js")).toBeUndefined();
    expect(thirdPartyVendor("http://localhost:3000/api/bookmarks?next=/api/app-logs/6b32d49a771a6d2a60e85c53/log-user-in-app/Home")).toBeUndefined();
    expect(thirdPartyVendor("http://localhost:3000/api/projects")).toBeUndefined();
    expect(thirdPartyVendor("http://localhost:3000/settings")).toBeUndefined();
  });

});

describe("isAppTraffic", () => {
  const origin = "http://localhost:3000";

  it("counts every request to the target's origin, and a fetch or XHR to another origin unless its host is a vendor's", () => {
    expect(isAppTraffic(`${origin}/ingest/batch`, "fetch", origin)).toBe(true);
    expect(isAppTraffic(`${origin}/logo.png`, "image", origin)).toBe(true);
    // On another origin only the host is matched: /ingest/ and /browser-logs/ there are the application's own API.
    expect(isAppTraffic("https://api.myapp.com/ingest/batch", "fetch", origin)).toBe(true);
    expect(isAppTraffic("https://api.myapp.com/v1/browser-logs", "xhr", origin)).toBe(true);
    expect(isAppTraffic("https://us.i.posthog.com/e/?ip=1", "fetch", origin)).toBe(false);
    expect(isAppTraffic("https://api.segment.io/v1/batch", "fetch", origin)).toBe(false);
    expect(isAppTraffic("https://i.replit.com/api/send", "fetch", origin)).toBe(false);
    expect(isAppTraffic("https://sub.i.replit.com:8443/api/send", "xhr", origin)).toBe(false);
    expect(isAppTraffic("https://api.replit.com/v1/repls", "fetch", origin)).toBe(true);
    expect(isAppTraffic("https://evil-i.replit.com/api/send", "fetch", origin)).toBe(true);
    expect(isAppTraffic("https://cdn.example.com/app.js", "script", origin)).toBe(false);
  });

  it("is the same rule as the source the exported test embeds", () => {
    expect(APP_TRAFFIC_SOURCE).toMatch(/^function isAppTraffic\(url, resourceType, origin\)/);
    expect(new Function(`return ${APP_TRAFFIC_SOURCE}`)()("https://api.myapp.com/ingest/batch", "fetch", origin)).toBe(true);
  });
});

describe("thirdPartyVendor for proxied telemetry", () => {
  it("recognizes a Sentry tunnel on the application's own origin", () => {
    expect(thirdPartyVendor("https://app.test/mon/api/3583608/envelope/?sentry_version=7&sentry_key=6d42&sentry_client=sentry.javascript.react")).toBe("Sentry");
    expect(thirdPartyVendor("https://app.test/api/3583608/envelope/")).toBe("Sentry");
    expect(thirdPartyVendor("https://app.test/api/envelopes")).toBeUndefined();
  });
});

describe("isIgnored", () => {
  it("matches substrings and globs against the URL and the path", () => {
    expect(isIgnored("http://a.test/seg/cdn/v1/x", ["/seg/"])).toBe(true);
    expect(isIgnored("http://a.test/seg/cdn/v1/x", ["/seg/*"])).toBe(true);
    expect(isIgnored("http://a.test/oc/cdn/osano.js", ["osano"])).toBe(true);
    expect(isIgnored("http://a.test/api/x", ["/seg/*", "osano"])).toBe(false);
    expect(isIgnored("http://a.test/api/x", [])).toBe(false);
  });
});

describe("noise handling in detect", () => {
  it("keys a load-time failure by the request, so the same script on two pages shares a signature", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: `${origin}/vendor/flags.js`, status: 500, resourceType: "script" });
    const a = detect(load(`${origin}/`, capture));
    const b = detect(load(`${origin}/pricing`, capture));
    expect(a[0]?.signature).toBe(b[0]?.signature);
    expect(a[0]?.signature).toBe("net:GET:/vendor/flags.js:500");
  });

  it("keys an interaction failure by the request too, so one endpoint failing from two pages is one finding", () => {
    const capture = empty();
    capture.network.push({ method: "POST", url: `${origin}/api/save`, status: 500, resourceType: "fetch" });
    const input = (page: string): DetectInput => ({ ...load(page, capture), context: { kind: "click", elementName: "Save" } });
    expect(detect(input(`${origin}/a`))[0]?.signature).toBe(detect(input(`${origin}/b`))[0]?.signature);
    expect(detect(input(`${origin}/a`))[0]?.signature).toBe("net:POST:/api/save:500");
  });

  it("gives a console error seen during a click the signature it has at load, so one bug is one finding", () => {
    const capture = empty();
    capture.consoleErrors.push({ type: "console", text: `Refused to execute script from '${origin}/chunk.js'`, url: `${origin}/docs` });
    const atLoad = detect(load(`${origin}/docs`, capture))[0];
    const atClick = detect({ ...load(`${origin}/docs`, capture), context: { kind: "click", elementName: "Compute" } })[0];
    expect(atLoad?.signature).toMatch(/^console:load:/);
    expect(atLoad?.loadSignature).toBeUndefined();
    expect(atClick?.signature).not.toBe(atLoad?.signature);
    expect(atClick?.loadSignature).toBe(atLoad?.signature);
  });

  it("rates a failed Next.js prefetch low and keys it without the random _rsc value", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: `${origin}/deploy/api/start?_rsc=abc123`, status: 400, resourceType: "fetch" });
    const other = empty();
    other.network.push({ method: "GET", url: `${origin}/deploy/api/start?_rsc=zzz999`, status: 400, resourceType: "fetch" });
    const a = detect(load(`${origin}/templates/one`, capture));
    const b = detect({ ...load(`${origin}/templates/two`, other), context: { kind: "click", elementName: "Copy prompt" } });
    expect(a[0]?.severity).toBe("low");
    expect(a[0]?.category).toBe("resource-failure");
    expect(a[0]?.description).toContain("prefetch");
    expect(a[0]?.signature).toBe(b[0]?.signature);
  });

  it("rates known vendors low, one finding per vendor, even behind a first-party proxy", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: `${origin}/seg/cdn/v1/projects/abc123/settings`, status: 500, resourceType: "fetch" });
    capture.network.push({ method: "GET", url: `${origin}/seg/cdn/v1/projects/abc123/settings`, status: 500, resourceType: "fetch" });
    capture.network.push({ method: "GET", url: `${origin}/oc/cdn/x/osano.js`, status: 500, resourceType: "script" });
    const findings = detect(load(`${origin}/`, capture));
    expect(findings.map((f) => [f.title.split(":")[0], f.severity])).toEqual([
      ["Segment request fails", "low"],
      ["Osano request fails", "low"],
    ]);
    expect(findings[0]?.description).toContain('--ignore "/seg/cdn*"');

    const base44 = empty();
    base44.network.push({ method: "POST", url: `${origin}/api/apps/6b32d49a771a6d2a60e85c53/analytics/track/batch`, status: 500, resourceType: "fetch" });
    const [b44] = detect(load(`${origin}/`, base44));
    expect(b44?.title).toContain("Base44 Analytics request fails:");
    expect(b44?.severity).toBe("low");
    expect(b44?.description).toContain('--ignore "/api/apps/6b32d49a771a6d2a60e85c53/analytics*"');
  });

  it("pins multi-endpoint vendor replay confirmation to the original endpoint and outcome", async () => {
    const logUrl = `${origin}/api/app-logs/6b32d49a771a6d2a60e85c53/log-user-in-app/Home`;
    const batchUrl = `${origin}/api/apps/6b32d49a771a6d2a60e85c53/analytics/track/batch`;
    const crawl = empty();
    crawl.network.push({ method: "POST", url: logUrl, status: 500, resourceType: "fetch" });
    const [candidate] = detect(load(`${origin}/`, crawl));
    expect(candidate?.assertion).toEqual({ kind: "http_status", method: "POST", url: logUrl, value: "500" });

    const verify = deterministicVerifier(candidate!, { kind: "load" }, origin, false);
    const values = replayValues(candidate!.steps);

    // Original endpoint succeeds while another endpoint of the same vendor fails: must not confirm.
    const swapped = empty();
    swapped.network.push({ method: "POST", url: logUrl, status: 200, resourceType: "fetch" });
    swapped.network.push({ method: "POST", url: batchUrl, status: 500, resourceType: "fetch" });
    expect(await verify(swapped, undefined, undefined as never, values)).toBe(false);

    // Both endpoints fail with the sibling first: confirms with the candidate's own endpoint assertion.
    const both = empty();
    both.network.push({ method: "POST", url: batchUrl, status: 500, resourceType: "fetch" });
    both.network.push({ method: "POST", url: logUrl, status: 500, resourceType: "fetch" });
    expect(await verify(both, undefined, undefined as never, values)).toEqual(candidate!.assertion);
  });

  it("leaves out requests matching --ignore patterns", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: `${origin}/seg/cdn/v1/projects/abc123/settings`, status: 500, resourceType: "fetch" });
    capture.network.push({ method: "GET", url: `${origin}/api/projects`, status: 500, resourceType: "fetch" });
    const findings = detect(load(`${origin}/`, capture, ["/seg/*", "/api/projects"]));
    expect(findings).toEqual([]);
  });

  it("reads the source of an exception from its stack frames, not from a link in its message", () => {
    const capture = empty();
    const react = "Error: Minified React error #418; visit https://react.dev/errors/418?args[]=text&args[]= for the full message";
    capture.pageErrors.push({ type: "pageerror", text: react, stack: `${react}\n    at r1 (${origin}/_next/static/chunks/main.js:32:46297)` });
    // A script from another origin stays out, also when its message names the application.
    capture.pageErrors.push({ type: "pageerror", text: "Error: widget failed", stack: `Error: widget failed for ${origin}/\n    at w (https://widget.example/w.js:1:10)` });
    const findings = detect(load(`${origin}/workflows`, capture));
    expect(findings.map((f) => f.title)).toEqual([`Loading /workflows throws Error: Minified React error #418; visit https://react.dev/errors/418?args[]=text&args[]= for the full message`]);
    expect(findings[0]?.assertion?.kind).toBe("no_page_error");
  });

  it("merges an exception into a failed request only when that request is the single candidate cause", () => {
    const capture = empty();
    capture.network.push({ method: "GET", url: `${origin}/api/reports`, status: 500, resourceType: "fetch" });
    capture.network.push({ method: "GET", url: `${origin}/api/flags`, status: 500, resourceType: "fetch" });
    capture.pageErrors.push({ type: "pageerror", text: "TypeError: reports.map is not a function" });
    const findings = detect(load(`${origin}/reports`, capture));
    expect(findings.map((f) => f.category).sort()).toEqual(["http-failure", "http-failure", "javascript-error"]);
    expect(findings.every((f) => !f.title.includes("then throws"))).toBe(true);
  });

  it("assigns a route-independent sharedSignature for shared-handler interaction errors while keeping finding.signature unchanged and distinct callers separate", () => {
    const sharedStack = [
      "TypeError: Cannot read properties of null (reading 'data')",
      `    at insertSelectedItem (${origin}/assets/js/app.min.js?1797810908:207:106)`,
      `    at HTMLDocument.onKeyDown (${origin}/assets/js/app.min.js?1797810908:201:335)`,
    ].join("\n");
    const enterContext = { kind: "input", action: 'Pressing Enter in "Display another project"', submitted: true } as const;
    const capture = empty();
    capture.pageErrors.push({ type: "pageerror", text: "TypeError: Cannot read properties of null (reading 'data')", stack: sharedStack });
    const onHome = detect({ ...load(`${origin}/`, capture), context: enterContext })[0];
    const onUser = detect({ ...load(`${origin}/user/show/1`, capture), context: enterContext })[0];
    // Primary signatures stay engine-neutral and per-route; sharedSignature deduplicates across routes in Recorder.
    expect(onHome?.signature).toBe("js:/:input:pressing:typeerror: cannot access properties of null");
    expect(onUser?.signature).toBe("js:/user/show/:id:input:pressing:typeerror: cannot access properties of null");
    expect(onHome?.sharedSignature).toBe(onUser?.sharedSignature);
    expect(onHome?.sharedSignature).toBe(
      "js:shared:input:pressing:/assets/js/app.min.js:207:106|/assets/js/app.min.js:201:335:typeerror: cannot access properties of null",
    );

    // Different submit variants on the same handler keep the same signature and sharedSignature.
    const submitValid = { kind: "submit", formLabel: '"Save" form', variant: "valid input", variantName: "valid", formIndex: 0 } as const;
    const submitApostrophe = { kind: "submit", formLabel: '"Save" form', variant: "an apostrophe", variantName: "apostrophe", formIndex: 0 } as const;
    expect(detect({ ...load(`${origin}/projects`, capture), context: submitValid })[0]?.signature).toBe(
      detect({ ...load(`${origin}/projects`, capture), context: submitApostrophe })[0]?.signature,
    );
    expect(detect({ ...load(`${origin}/projects`, capture), context: submitValid })[0]?.sharedSignature).toBe(
      detect({ ...load(`${origin}/projects`, capture), context: submitApostrophe })[0]?.sharedSignature,
    );

    // Different route handlers calling a shared helper stay distinct.
    const capA = empty();
    capA.pageErrors.push({
      type: "pageerror",
      text: "TypeError: Cannot read properties of null (reading 'id')",
      stack: `TypeError\n    at unwrap (${origin}/assets/utils.js:12:4)\n    at saveProject (${origin}/assets/projects.js:50:3)`,
    });
    const capB = empty();
    capB.pageErrors.push({
      type: "pageerror",
      text: "TypeError: Cannot read properties of null (reading 'name')",
      stack: `TypeError\n    at unwrap (${origin}/assets/utils.js:12:4)\n    at saveSettings (${origin}/assets/settings.js:80:3)`,
    });
    const clickSave = { kind: "click", elementName: "Save" } as const;
    expect(detect({ ...load(`${origin}/projects`, capA), context: clickSave })[0]?.sharedSignature).not.toBe(
      detect({ ...load(`${origin}/settings`, capB), context: clickSave })[0]?.sharedSignature,
    );

    // Inline scripts on different HTML pages keep distinct route paths in their stack signature.
    const inlineA = empty();
    inlineA.pageErrors.push({ type: "pageerror", text: "ReferenceError: boom is not defined", stack: `ReferenceError\n    at onclick (${origin}/projects:15:10)` });
    const inlineB = empty();
    inlineB.pageErrors.push({ type: "pageerror", text: "ReferenceError: boom is not defined", stack: `ReferenceError\n    at onclick (${origin}/settings:15:10)` });
    expect(detect({ ...load(`${origin}/projects`, inlineA), context: clickSave })[0]?.sharedSignature).not.toBe(
      detect({ ...load(`${origin}/settings`, inlineB), context: clickSave })[0]?.sharedSignature,
    );

    // Stackless errors have no sharedSignature.
    const noStack = empty();
    noStack.pageErrors.push({ type: "pageerror", text: "TypeError: boom" });
    expect(detect({ ...load(`${origin}/a`, noStack), context: clickSave })[0]?.sharedSignature).toBeUndefined();

    // Stacked console errors from the same shared handler share one sharedSignature across routes.
    const consoleCap = empty();
    consoleCap.consoleErrors.push({ type: "console", text: `Error: invalid state\n    at handle (${origin}/assets/app.js:44:9)`, url: `${origin}/assets/app.js` });
    expect(detect({ ...load(`${origin}/a`, consoleCap), context: clickSave })[0]?.sharedSignature).toBe(
      detect({ ...load(`${origin}/b`, consoleCap), context: clickSave })[0]?.sharedSignature,
    );

    // Firefox and WebKit stack traces (fn@url:line:col) produce the same sharedSignature format as Chromium.
    const geckoStack = `insertSelectedItem@${origin}/assets/js/app.min.js?1797810908:207:106\nonKeyDown@${origin}/assets/js/app.min.js?1797810908:201:335`;
    const geckoCap = empty();
    geckoCap.pageErrors.push({ type: "pageerror", text: "TypeError: element is null", stack: geckoStack });
    expect(detect({ ...load(`${origin}/`, geckoCap), context: enterContext })[0]?.sharedSignature).toBe(onHome?.sharedSignature);
  });
});
