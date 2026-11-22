import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResult } from "../../src/core/run.js";
import type { Finding } from "../../src/core/types.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";
import { runAgainst } from "../helpers/run.js";

// The state fixture has bugs that throw nothing and fail no request until the crawler does more
// than click: a saved value that is gone after a reload, one Enter that saves twice, a drag that
// fails, a stored view that breaks the next visit, and a dialog that acts when it is dismissed.
// Each has a correct twin under /good.
describe("state fixture", () => {
  let fixture: Fixture;
  let result: RunResult & { log: string };
  let requests: string[];

  beforeAll(async () => {
    fixture = await startFixture("state", 4427);
    result = await runAgainst(fixture.url);
    requests = (await (await fetch(new URL("/__log", fixture.url))).json()) as string[];
  });

  afterAll(async () => {
    await fixture.stop();
  });

  const on = (route: string, pattern: RegExp): Finding | undefined => result.findings.find((finding) => finding.route === route && pattern.test(finding.title));

  it("confirms a select of a saved form that is back at its old value after a reload", () => {
    const finding = on("/broken/settings", /does not save Timezone/);
    expect(finding).toMatchObject({ status: "confirmed", category: "form", assertion: { kind: "field_value", value: "UTC" } });
    // The name of the same form is kept, so it is not part of the finding.
    expect(finding?.title).not.toContain("Display name");
    expect(finding?.steps.at(-1)).toMatchObject({ kind: "navigate", description: "reload /broken/settings" });
  });

  it("confirms a rename that says Saved and keeps nothing", () => {
    const finding = on("/broken/board", /does not save Board name/);
    expect(finding).toMatchObject({ status: "confirmed", assertion: { kind: "field_value", value: "Roadmap" } });
    expect(finding?.evidence.network.map((event) => `${event.method} ${new URL(event.url).pathname} ${event.status}`)).toContain("POST /broken/board/rename 200");
  });

  it("confirms one Enter that adds the card twice", () => {
    const finding = on("/broken/board", /Pressing Enter in Card title submits the "Add card" form twice/);
    expect(finding).toMatchObject({ status: "confirmed", assertion: { kind: "element_count", value: "2" } });
    expect(finding?.steps.at(-1)).toMatchObject({ kind: "press", value: "Enter" });
  });

  it("confirms the failed request of a drag", () => {
    const finding = on("/broken/board", /^Dragging .* fails: POST \/broken\/board\/order → 500/);
    expect(finding).toMatchObject({ status: "confirmed" });
    expect(finding?.steps.at(-1)).toMatchObject({ kind: "drag" });
  });

  it("confirms the crash that a stored view causes on the next visit, with the choice in its steps", () => {
    const finding = on("/broken/board", /^Loading \/broken\/board throws TypeError/);
    expect(finding).toMatchObject({ status: "confirmed" });
    expect(finding?.steps.map((step) => step.kind)).toEqual(["navigate", "select", "navigate"]);
    expect(finding?.description).toContain('It shows only on a visit after "select View "Compact""');
  });

  it("confirms a dialog that archives when it is dismissed, and holds the request back", async () => {
    const finding = on("/broken/board", /^Dismissing "Archive this board\?" still sends POST \/broken\/board\/archive/);
    expect(finding).toMatchObject({ status: "confirmed", category: "interaction", assertion: { kind: "http_status", method: "POST" } });
    expect(finding?.steps.at(-1)).toMatchObject({ kind: "dialog", value: "dismiss", guard: true });
    // Not the run, not the replay: the request never reached the server, and the board is as it was.
    expect(requests).not.toContain("POST /broken/board/archive");
    expect(await (await fetch(new URL("/broken/board", fixture.url))).text()).toContain('<p id="status">Active</p>');
    // The exported test holds the request back too.
    const spec = readFileSync(path.join(result.dir, finding!.testFile!), "utf8");
    expect(spec).toContain('route.abort("blockedbyclient")');
    expect(spec).toContain("return dialog.dismiss();");
  });

  it("goes on with a page that works after the stored view broke it", () => {
    // The rename and the cards come after the view in the crawl of the page: they still ran.
    expect(requests).toContain("POST /broken/board/rename");
    expect(requests).toContain("POST /broken/board/cards");
  });

  it("reports nothing on the correct twins", () => {
    expect(result.findings.filter((finding) => finding.route.startsWith("/good")).map((finding) => `${finding.status} ${finding.route} ${finding.title}`)).toEqual([]);
    // The twins were exercised the same way: saved, added with Enter, dragged.
    expect(requests).toEqual(expect.arrayContaining(["POST /good/settings", "POST /good/board/rename", "POST /good/board/cards", "POST /good/board/order", "POST /good/shop", "POST /good/notes"]));
  });

  it("finds the six bugs and nothing else", () => {
    expect(result.findings.map((finding) => `${finding.status} ${finding.route}`).sort()).toEqual([
      "confirmed /broken/board",
      "confirmed /broken/board",
      "confirmed /broken/board",
      "confirmed /broken/board",
      "confirmed /broken/board",
      "confirmed /broken/settings",
    ]);
  });

  it("says it left a button that may ask to confirm alone without --allow-writes, not that no page had one", async () => {
    const readOnly = await runAgainst(fixture.url, { allowWrites: false });
    const dismissed = readOnly.summary.checks?.find((check) => check.id === "dismissed-confirm");
    expect(dismissed?.ran).toEqual([]);
    expect(dismissed?.skipped).toContainEqual({ route: "/broken/board", reason: 'does not click "Archive board" without --allow-writes' });
    expect(dismissed?.skipped.map((skip) => skip.reason)).not.toContain("found no click that asks to confirm");
    const reload = readOnly.summary.checks?.find((check) => check.id === "reload");
    expect(reload?.skipped).toContainEqual({ route: "/broken/board", reason: 'does not click "Archive board" without --allow-writes' });
  });
});
