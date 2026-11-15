import { describe, expect, it } from "vitest";
import type { BrowserAction, FormField, FormRecord } from "../../src/core/types.js";
import { wrongDeleteCandidate } from "../../src/explorer/deletes.js";
import {
  brokenTextCandidate,
  duplicateSignupCandidate,
  genericDuplicateMessage,
  escapedForms,
  IMPOSSIBLE_DATE,
  isDateTextField,
  newMatches,
  refusesAllowedType,
  refusesEmailFormat,
  rolledDateCandidate,
  uploadActions,
  type Shown,
} from "../../src/explorer/contentchecks.js";
import { applicableVariants, fillActions, VARIANTS } from "../../src/explorer/forms.js";

const field = (name: string, type = "text", label = name): FormField => ({ name, type, label, required: false, locator: { css: `#${name}` } });
const form = (fields: FormField[]): FormRecord => ({ index: 1, method: "post", action: "http://a.test/tasks", fields, submitLocator: { role: "button", name: "Add" }, stateChanging: true });
const shown = (match: string, text = match): Shown => ({ match, text });
const steps: BrowserAction[] = [{ kind: "navigate", url: "http://a.test/dashboard", description: "/dashboard" }, { kind: "submit", description: 'click "Create"' }];

describe("new matches", () => {
  it("keeps a match the page shows more often than before, once", () => {
    const before = [shown("NaN", "NaN tasks")];
    const after = [shown("NaN", "NaN tasks"), shown("NaN", "NaN tasks"), shown("NaN", "NaN tasks"), shown("&#39;", "Hi, O&#39;Brien")];
    expect(newMatches(before, after)).toEqual([shown("NaN", "NaN tasks"), shown("&#39;", "Hi, O&#39;Brien")]);
  });

  it("drops text the page already showed as often", () => {
    expect(newMatches([shown("undefined")], [shown("undefined")])).toEqual([]);
  });
});

describe("broken text candidate", () => {
  it("counts the element that shows it, so a replay after earlier ones still holds", () => {
    const candidate = brokenTextCandidate({ pageUrl: "http://a.test/dashboard", steps, action: 'submitting the "Create" form', shown: shown("NaN", "NaN tasks"), category: "form" });
    expect(candidate.title).toBe('After submitting the "Create" form, /dashboard shows "NaN" in "NaN tasks"');
    expect(candidate.assertion).toEqual({ kind: "element_count", value: "1", element: { text: "NaN tasks" } });
    expect(candidate.signature).toBe("content:/dashboard:broken:NaN");
  });

  it("checks for the text alone in a long element", () => {
    const long = `${"word ".repeat(40)}undefined`;
    expect(brokenTextCandidate({ pageUrl: "http://a.test/", steps, action: "x", shown: shown("undefined", long), category: "interaction" }).assertion).toEqual({ kind: "visible_text", value: "undefined" });
  });

  it("gives every entity one signature", () => {
    const signature = (match: string) => brokenTextCandidate({ pageUrl: "http://a.test/", steps, action: "x", shown: shown(match), category: "form" }).signature;
    expect(signature("&#39;")).toBe(signature("&amp;"));
  });
});

describe("escaped forms", () => {
  it("lists what a value with an apostrophe looks like escaped twice", () => {
    expect(escapedForms("O'Brien")).toEqual(["O&#39;Brien", "O&#x27;Brien", "O&apos;Brien", "O&#039;Brien"]);
  });

  it("escapes ampersands and brackets", () => {
    expect(escapedForms("A & <b>")).toContain("A &amp; &lt;b&gt;");
  });

  it("has none for a value with nothing to escape", () => {
    expect(escapedForms("Test User bma-1")).toEqual([]);
  });
});

describe("impossible date", () => {
  it("is typed into a date field that takes text, not into a date picker", () => {
    expect(isDateTextField(field("due", "text", "Due date"))).toBe(true);
    expect(isDateTextField(field("due", "date"))).toBe(false);
    expect(isDateTextField(field("title"))).toBe(false);
  });

  it("is a variant only of a form with such a field", () => {
    const names = (fields: FormField[]) => applicableVariants(form(fields)).map((variant) => variant.name);
    expect(names([field("title"), field("due", "text", "Due date")])).toContain("impossible-date");
    expect(names([field("title"), field("due", "date")])).not.toContain("impossible-date");
  });

  it("fills only the date with it, and the other fields as usual", () => {
    const variant = VARIANTS.find((entry) => entry.name === "impossible-date")!;
    const fills = fillActions(form([field("title"), field("due", "text", "Due date")]), variant, "bma-1");
    expect(fills.map((fill) => fill.value)).toEqual(["Test title bma-1", IMPOSSIBLE_DATE]);
  });

  it("names the date the application saved instead", () => {
    const candidate = rolledDateCandidate({ formLabel: '"Add" form', pageUrl: "http://a.test/projects/3", steps, field: "Due date", shown: shown("2026-03-02", "Probe · due 2026-03-02") });
    expect(candidate.title).toBe('The "Add" form saves the date 2026-02-30, which does not exist, as 2026-03-02 without a warning');
    expect(candidate.signature).toBe("content:/projects/:id:date-rollover:Due date");
  });
});

describe("refusals", () => {
  it("takes a message about the address's format as a refused email", () => {
    expect(refusesEmailFormat("Please enter a valid email address")).toBe(true);
    expect(refusesEmailFormat("That doesn't look like an e-mail")).toBe(true);
  });

  it("leaves a refusal of credentials or a taken address alone", () => {
    expect(refusesEmailFormat("Invalid email or password")).toBe(false);
    expect(refusesEmailFormat("An account with this email already exists")).toBe(false);
    expect(refusesEmailFormat("Email is already registered")).toBe(false);
  });

  it("finds an upload refused with a message that allows its type", () => {
    expect(refusesAllowedType("Only JPG and PNG images are allowed", "png")).toBe(true);
    expect(refusesAllowedType("Avatar updated: breakmyapp-test.png", "png")).toBe(false);
    expect(refusesAllowedType("Only JPG images are allowed", "png")).toBe(false);
  });
});

describe("uploads", () => {
  it("uploads a valid image to each file field", () => {
    expect(uploadActions(form([field("name"), field("avatar", "file", "Avatar")]))).toEqual([
      { kind: "upload", locator: { css: "#avatar" }, value: "image", description: "upload breakmyapp-test.png to Avatar" },
    ]);
  });
});

describe("second signup", () => {
  it("takes a generic failure that says nothing about the address", () => {
    expect(genericDuplicateMessage(["Something went wrong. Try again later."])).toBe("Something went wrong. Try again later.");
  });

  it("leaves a message that says the address is taken", () => {
    expect(genericDuplicateMessage(["That email is already registered."])).toBeUndefined();
    expect(genericDuplicateMessage(["Something went wrong", "An account with this email exists"])).toBeUndefined();
  });

  it("leaves a message that only asks to try again, as a rate limit says", () => {
    expect(genericDuplicateMessage(["Please try again later."])).toBeUndefined();
    expect(genericDuplicateMessage(["Too many requests. Try again later."])).toBeUndefined();
  });

  it("leaves a refusal about something else", () => {
    expect(genericDuplicateMessage(["Password must be at least 8 characters."])).toBeUndefined();
  });

  it("names the address and the message", () => {
    const candidate = duplicateSignupCandidate({ formLabel: '"Sign up" form', pageUrl: "http://a.test/signup?plan=free", steps, address: "qa+bma-1@example.com", message: "Something went wrong." });
    expect(candidate.title).toBe('The "Sign up" form answers a second signup with qa+bma-1@example.com with "Something went wrong.", not that the address is taken');
    expect(candidate.assertion).toEqual({ kind: "visible_text", value: "Something went wrong." });
  });
});

describe("wrong row deleted", () => {
  it("checks that the deleted row is still shown and the other is gone", () => {
    const candidate = wrongDeleteCandidate({ pageUrl: "http://a.test/projects/3", steps, control: "Delete", deleted: "Delete check first bma-1", removed: "Delete check second bma-1" });
    expect(candidate.severity).toBe("critical");
    expect(candidate.signature).toBe("content:/projects/:id:delete-wrong-row");
    expect(candidate.assertion?.all).toEqual([
      { kind: "visible_text", value: "Delete check first bma-1" },
      { kind: "element_count", value: "0", element: { text: "Delete check second bma-1" } },
    ]);
  });
});
