import { describe, expect, it } from "vitest";
import { checkBudget, checkClick, checkDialog, checkFill, checkNavigation } from "../../src/agent/policy.js";
import { TOOLS, toolJsonSchema } from "../../src/agent/tools.js";

describe("agent policy", () => {
  it("keeps navigation on the target origin", () => {
    expect(checkNavigation("/settings", "http://app.test").allowed).toBe(true);
    expect(checkNavigation("http://app.test/x", "http://app.test").allowed).toBe(true);
    expect(checkNavigation("https://evil.test/", "http://app.test")).toMatchObject({ allowed: false });
    expect(checkNavigation("http://app.test:81/", "http://app.test").allowed).toBe(false);
  });

  it("refuses destructive clicks, session-ending or payment dialogs, and state-changing submits without --allow-writes", () => {
    expect(checkClick("Delete account", { allowWrites: true, submitsStateChangingForm: false }).allowed).toBe(false);
    expect(checkClick("Remove item", { allowWrites: true, submitsStateChangingForm: false }).allowed).toBe(false);
    expect(checkClick("Refund", { allowWrites: true, submitsStateChangingForm: false }).allowed).toBe(false);
    expect(checkClick("Sign up", { allowWrites: false, submitsStateChangingForm: true }).allowed).toBe(false);
    expect(checkClick("Sign up", { allowWrites: true, submitsStateChangingForm: true }).allowed).toBe(true);
    expect(checkClick("Open menu", { allowWrites: false, submitsStateChangingForm: false }).allowed).toBe(true);
    expect(checkDialog(true, { type: "confirm", message: "Sign off now?" }, true)).toMatchObject({ allowed: false, reason: expect.stringMatching(/ends the session/) });
    expect(checkDialog(true, { type: "confirm", message: "Refund this order?" }, true)).toMatchObject({ allowed: false, reason: expect.stringMatching(/destructive or financial/) });
    expect(checkDialog(true, { type: "confirm", message: "Archive this project?" }, true).allowed).toBe(true);
  });

  it("refuses secrets and oversized values", () => {
    expect(checkFill("O'Brien").allowed).toBe(true);
    expect(checkFill("sk-abcdefghijklmnopqrstuvwxyz").allowed).toBe(false);
    expect(checkFill("x".repeat(2001)).allowed).toBe(false);
  });

  it("stops at the action budget", () => {
    expect(checkBudget(3, 4).allowed).toBe(true);
    expect(checkBudget(4, 4).allowed).toBe(false);
  });
});

describe("tool definitions", () => {
  it("expose the section 7.3 toolbox with JSON schemas", () => {
    const names = TOOLS.map((tool) => tool.name);
    for (const expected of [
      "get_page_state",
      "list_interactive_elements",
      "click_element",
      "fill_input",
      "select_option",
      "navigate_internal",
      "take_screenshot",
      "get_console_errors",
      "get_network_failures",
      "inspect_element",
      "propose_bug",
      "request_reproduction",
      "get_findings",
    ]) {
      expect(names).toContain(expected);
    }
    const schema = toolJsonSchema(TOOLS.find((tool) => tool.name === "propose_bug")!);
    expect(schema.type).toBe("object");
    expect((schema.properties as Record<string, unknown>).impact).toBeDefined();
    expect((schema.properties as Record<string, unknown>).why_expected).toBeDefined();
    expect(schema.required).toEqual(expect.arrayContaining(["impact", "why_expected", "basis"]));
  });
});
