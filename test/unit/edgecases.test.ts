import { describe, expect, it } from "vitest";
import { EDGE_VARIANTS, KIND_VARIANTS, edgeValue, fieldKind, formVariants, freshEmail, freshText, suggestedVariants } from "../../src/agent/edgecases.js";
import { anchorOf, matchEchoes, tagTokenOf, watchValue, type WatchedValue } from "../../src/agent/echoes.js";
import { checkFill } from "../../src/agent/policy.js";
import { toolByName } from "../../src/agent/tools.js";
import type { FormField, FormRecord } from "../../src/core/types.js";
import { applicableVariants, fillActions, syntheticValue, VARIANTS } from "../../src/explorer/forms.js";

const TAG = "bma-7f3a1c";

describe("edge-case field kinds", () => {
  it("reads the kind from the type first, then the name and label", () => {
    expect(fieldKind({ name: "email", label: "Email", type: "text" })).toBe("email");
    expect(fieldKind({ label: "Work address", type: "email" })).toBe("email");
    expect(fieldKind({ name: "due", label: "Due date (optional)", type: "text" })).toBe("date");
    expect(fieldKind({ label: "Starts", type: "date" })).toBe("date");
    expect(fieldKind({ label: "Quantity", type: "text" })).toBe("number");
    expect(fieldKind({ label: "Seats", type: "number" })).toBe("number");
    expect(fieldKind({ name: "name", label: "Display name", type: "text" })).toBe("text");
    expect(fieldKind({ label: "Notes", type: "textarea" })).toBe("text");
    // A field that is about emails holds no address.
    expect(fieldKind({ name: "email_subjects", label: "Email subjects", type: "textarea" })).toBe("text");
    expect(fieldKind({ name: "notify_by_email", label: "Email me", type: "checkbox" })).toBe("other");
  });

  it("calls a field a date field exactly when the crawler does, and types the same impossible date", () => {
    // The crawler probes a typed date with the impossible-date variant and leaves a date picker to the browser;
    // the agent suggests feb_30 for both. Each field goes through both callers, so the two cannot drift apart.
    const fields: Array<{ name: string; type: string; label: string; date: "text" | "picker" | false }> = [
      { name: "due", type: "text", label: "Due date (YYYY-MM-DD)", date: "text" },
      { name: "DOB", type: "text", label: "DOB", date: "text" },
      { name: "deadline", type: "TEXT", label: "Deadline", date: "text" },
      { name: "birthday", type: "", label: "Birthday", date: "text" },
      { name: "starts", type: "date", label: "Starts", date: "picker" },
      { name: "at", type: "datetime-local", label: "Meeting time", date: "picker" },
      { name: "month", type: "month", label: "Billing month", date: false },
      { name: "days", type: "number", label: "Days until due", date: false },
      { name: "notes", type: "textarea", label: "Notes on the due date", date: false },
      { name: "updated", type: "text", label: "Update notes", date: false },
      { name: "title", type: "text", label: "Title", date: false },
    ];
    const impossible = VARIANTS.find((variant) => variant.name === "impossible-date")!;
    for (const { date, ...rest } of fields) {
      const field: FormField = { ...rest, required: false, locator: { css: `#${rest.name}` } };
      const form: FormRecord = { index: 1, method: "post", action: "http://a.test/tasks", fields: [field], stateChanging: true };
      const crawlerProbes = applicableVariants(form).includes(impossible);
      expect.soft(crawlerProbes, field.label).toBe(date === "text");
      expect.soft(fieldKind(field) === "date", field.label).toBe(date !== false);
      if (date === "text") {
        const typed = fillActions(form, impossible, TAG)[0];
        expect.soft(typed && "value" in typed ? typed.value : undefined, field.label).toBe(edgeValue("feb_30", "date", { tag: TAG }));
        expect.soft(syntheticValue(field, TAG), field.label).toBe("2026-01-15");
      }
    }
  });

  it("gives passwords, phones, files, and search boxes no edge cases", () => {
    for (const field of [
      { label: "Password", type: "password" },
      { label: "Phone number", type: "text" },
      { label: "Avatar", type: "file" },
      { label: "Search", type: "search" },
      { label: "Website", type: "url" },
    ]) {
      expect(fieldKind(field), field.label).toBe("other");
      expect(suggestedVariants(fieldKind(field))).toEqual([]);
    }
  });

  it("suggests two variants per field, the telling ones first", () => {
    expect(suggestedVariants("email")).toEqual(["apostrophe", "duplicate"]);
    expect(suggestedVariants("text")).toEqual(["apostrophe", "html"]);
    // Today comes right after the impossible date: no other value shows an application that is a day off.
    expect(suggestedVariants("date")).toEqual(["feb_30", "today"]);
    expect(suggestedVariants("number")).toEqual(["negative", "non_numeric"]);
  });

  it("gives each variant in a form to its riskiest field, so the apostrophe goes in the email", () => {
    // Signup: name, email, password.
    expect(formVariants(["text", "email", "other"])).toEqual([["html", "long"], ["apostrophe", "duplicate"], []]);
    // Settings: a display name alone keeps the apostrophe.
    expect(formVariants(["text"])).toEqual([["apostrophe", "html"]]);
    // Two text fields share out the text variants in field order.
    expect(formVariants(["text", "text", "date"])).toEqual([["apostrophe", "html"], ["long", "whitespace"], ["feb_30", "today"]]);
  });

  it("falls back to a kind's own variants once the form has used them all", () => {
    const many = formVariants(["email", "email", "email"]);
    expect(many[0]).toEqual(["apostrophe", "duplicate"]);
    expect(many[1]).toEqual(["plus", "missing_at"]);
    expect(many[2]).toEqual(["apostrophe", "duplicate"]);
  });

  it("covers every variant in some kind, and the tool accepts each of them", () => {
    const covered = new Set(Object.values(KIND_VARIANTS).flat());
    const schema = toolByName("fill_input")!.schema;
    for (const variant of EDGE_VARIANTS) {
      expect(covered.has(variant), variant).toBe(true);
      expect(schema.safeParse({ ref: "f1.email", variant }).success, variant).toBe(true);
    }
    expect(schema.safeParse({ ref: "f1.email", variant: "sql_injection" }).success).toBe(false);
  });
});

describe("edge-case values", () => {
  it("tags every value the application may store", () => {
    for (const variant of ["apostrophe", "plus", "duplicate", "missing_at", "html", "long", "non_latin"] as const) {
      for (const kind of ["email", "text"] as const) {
        const value = edgeValue(variant, kind, { tag: TAG });
        expect(value, `${variant} ${kind}`).toContain(TAG);
        expect(checkFill(value).allowed).toBe(true);
      }
    }
  });

  it("makes emails with an apostrophe, plus addressing, or no @", () => {
    expect(edgeValue("apostrophe", "email", { tag: TAG })).toBe(`o'brien+${TAG}@example.com`);
    expect(edgeValue("plus", "email", { tag: TAG })).toBe(`qa.tester+edge+${TAG}@example.com`);
    expect(edgeValue("missing_at", "email", { tag: TAG })).not.toContain("@");
    expect(edgeValue("apostrophe", "text", { tag: TAG })).toBe(`O'Brien ${TAG}`);
  });

  it("makes a fresh address when the run already typed this edge-case email", () => {
    const first = `o'brien+${TAG}@example.com`;
    expect(edgeValue("apostrophe", "email", { tag: TAG, usedEmails: new Set([first]) })).toBe(`o'brien+${TAG}.2@example.com`);
    expect(edgeValue("apostrophe", "email", { tag: TAG, usedEmails: new Set([first, `o'brien+${TAG}.2@example.com`]) })).toBe(`o'brien+${TAG}.3@example.com`);
    // duplicate repeats on purpose.
    expect(edgeValue("duplicate", "email", { tag: TAG, lastEmail: first, usedEmails: new Set([first]) })).toBe(first);
    // freshEmail also avoids colliding with qa.tester addresses registered earlier in the run.
    const defaultEmail = `qa.tester+${TAG}@example.com`;
    expect(freshEmail("qa.tester", TAG, new Set([defaultEmail]))).toBe(`qa.tester+${TAG}.2@example.com`);
  });

  it("makes fresh run-tagged text values when the run already used one", () => {
    const first = `O'Brien ${TAG}`;
    expect(freshText("O'Brien", TAG)).toBe(first);
    expect(edgeValue("apostrophe", "text", { tag: TAG, usedValues: new Set([first]) })).toBe(`O'Brien ${TAG}.2`);
    expect(edgeValue("apostrophe", "text", { tag: TAG, usedValues: new Set([first, `O'Brien ${TAG}.2`]) })).toBe(`O'Brien ${TAG}.3`);
    expect(edgeValue("html", "text", { tag: TAG, usedValues: new Set([`<b>Bold ${TAG}</b>`]) })).toBe(`<b>Bold ${TAG}.2</b>`);
    const firstLong = edgeValue("long", "text", { tag: TAG });
    const secondLong = edgeValue("long", "text", { tag: TAG, usedValues: new Set([firstLong]) });
    expect(secondLong).toContain(`${TAG}.2`);
    expect(secondLong).toHaveLength(300);
  });

  it("reuses an address or value the run already typed for duplicate, else the default", () => {
    const used = `qa.tester+${TAG}@example.com`;
    expect(edgeValue("duplicate", "email", { tag: TAG, lastEmail: "first@example.com", fallback: used })).toBe("first@example.com");
    expect(edgeValue("duplicate", "email", { tag: TAG, fallback: used })).toBe(used);
    expect(edgeValue("duplicate", "text", { tag: TAG, lastValue: `Launch ${TAG}`, lastEmail: "first@example.com" })).toBe(`Launch ${TAG}`);
  });

  it("makes boundary dates and numbers, a long value, and whitespace", () => {
    expect(edgeValue("feb_30", "date", {})).toBe("2026-02-30");
    expect(edgeValue("leap_day", "date", {})).toBe("2028-02-29");
    expect(edgeValue("past_date", "date", {})).toBe("2020-01-15");
    // Today is the browser's day when the session gives it, and this process's day otherwise.
    expect(edgeValue("today", "date", { today: "2026-11-09" })).toBe("2026-11-09");
    const now = new Date();
    expect(edgeValue("today", "date", {})).toBe(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`);
    expect(["zero", "negative", "huge", "non_numeric"].map((variant) => edgeValue(variant as "zero", "number", {}))).toEqual(["0", "-5", "99999999999999999999", "abc"]);
    expect(edgeValue("long", "text", { tag: TAG })).toHaveLength(300);
    expect(edgeValue("whitespace", "text", { tag: TAG }).trim()).toBe("");
    expect(edgeValue("html", "text", { tag: TAG })).toBe(`<b>Bold ${TAG}</b>`);
  });
});

describe("edge-case values shown again", () => {
  const watched: WatchedValue[] = [
    { value: `O'Brien ${TAG}`, variant: "apostrophe", field: "Display name" },
    { value: `<b>Bold ${TAG}</b>`, variant: "html", field: "Title" },
  ];

  it("anchors on the letters just before the tag", () => {
    expect(anchorOf(`O'Brien ${TAG}`, TAG)).toBe("obrien");
    expect(anchorOf(`o'brien+${TAG}@example.com`, TAG)).toBe("obrien");
    expect(anchorOf(`<b>Bold ${TAG}</b>`, TAG)).toBe("bold");
    expect(anchorOf("2026-02-30", TAG)).toBe("");
  });

  it("flags a greeting that shows the apostrophe as an HTML entity", () => {
    const echoes = matchEchoes([{ where: "#greeting in header", text: `Hi, O&#39;Brien ${TAG}` }], watched, TAG);
    expect(echoes).toEqual([{ typed: `O'Brien ${TAG}`, where: "#greeting in header", shown: `Hi, O&#39;Brien ${TAG}`, differs: true }]);
  });

  it("reports a faithful sighting without differs, and skips a field that holds what was typed", () => {
    const echoes = matchEchoes(
      [
        { where: "li in ul", text: `O'Brien  ${TAG} — added today` },
        { where: 'field "Display name"', text: `O'Brien ${TAG}`, field: true },
        { where: 'field "Display name"', text: `O&#39;Brien ${TAG}`, field: true },
      ],
      watched,
      TAG,
    );
    expect(echoes).toEqual([
      { typed: `O'Brien ${TAG}`, where: "li in ul", shown: `O'Brien ${TAG} — added today` },
      { typed: `O'Brien ${TAG}`, where: 'field "Display name"', shown: `O&#39;Brien ${TAG}`, differs: true },
    ]);
  });

  it("flags markup the page rendered instead of showing, and ignores other tagged text", () => {
    const echoes = matchEchoes(
      [
        { where: "h1", text: `Bold ${TAG}` },
        { where: "td in table", text: `Test value ${TAG}` },
      ],
      watched,
      TAG,
    );
    expect(echoes).toEqual([{ typed: `<b>Bold ${TAG}</b>`, where: "h1", shown: `Bold ${TAG}`, differs: true }]);
  });

  it("watches only the latest few values that carry the tag", () => {
    let list: WatchedValue[] = [];
    list = watchValue(list, { value: "2026-02-30", variant: "feb_30", field: "Due" }, TAG);
    expect(list).toEqual([]);
    for (const name of ["A", "B", "C", "D", "E"]) list = watchValue(list, { value: `${name}'x ${TAG}`, variant: "apostrophe", field: "Name" }, TAG);
    expect(list.map((item) => item.value[0])).toEqual(["B", "C", "D", "E"]);
    expect(watchValue([], { value: "O'Brien", variant: "apostrophe", field: "Name" }, undefined)).toEqual([]);
  });

  it("keeps repeat-suffixed edge values from echoing earlier crawler or agent writes", () => {
    expect(tagTokenOf(`O'Brien ${TAG}`, TAG)).toBe(TAG);
    expect(tagTokenOf(`O'Brien ${TAG}.2`, TAG)).toBe(`${TAG}.2`);
    expect(tagTokenOf(`<b>Bold ${TAG}.12</b>`, TAG)).toBe(`${TAG}.12`);
    const agentWatched: WatchedValue[] = [{ value: `O'Brien ${TAG}.2`, variant: "apostrophe", field: "Display name" }];
    // Crawler renamed a project with the base tag; agent saved Display name with .2.
    expect(
      matchEchoes(
        [
          { where: "li in ul", text: `O'Brien ${TAG}` },
          { where: "#greeting in header", text: `Hi, O&#39;Brien ${TAG}.2` },
        ],
        agentWatched,
        TAG,
      ),
    ).toEqual([{ typed: `O'Brien ${TAG}.2`, where: "#greeting in header", shown: `Hi, O&#39;Brien ${TAG}.2`, differs: true }]);
    // Base-tag watch must not match a later .2 or trailing-digit sighting, and .2 must not match .20.
    const baseWatched: WatchedValue[] = [{ value: `O'Brien ${TAG}`, variant: "apostrophe", field: "Project name" }];
    expect(matchEchoes([{ where: "#greeting in header", text: `Hi, O'Brien ${TAG}.2` }], baseWatched, TAG)).toEqual([]);
    expect(matchEchoes([{ where: "#greeting in header", text: `Hi, O'Brien ${TAG}2` }], baseWatched, TAG)).toEqual([]);
    expect(matchEchoes([{ where: "#greeting in header", text: `Hi, O'Brien ${TAG}.20` }], agentWatched, TAG)).toEqual([]);
    expect(matchEchoes([{ where: "#greeting in header", text: `Hi, O'Brien ${TAG}.2.` }], agentWatched, TAG)).toEqual([
      { typed: `O'Brien ${TAG}.2`, where: "#greeting in header", shown: `Hi, O'Brien ${TAG}.2.` },
    ]);
  });
});
