import { describe, expect, it } from "vitest";
import { checkBudget, checkClick, checkDialog, checkFill, checkNavigation } from "../../src/agent/policy.js";
import { formLocksSession, isSafeForm, isSafeToClick, isSafeToFollow, locksSessionControl, pathActionWords, unsafeFormMessage } from "../../src/explorer/priority.js";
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

  it("guards destructive form actions and credential or MFA lockout forms while allowing signup and unlock forms", () => {
    expect(pathActionWords("http://app.test/logout")).toBe("log out");
    expect(pathActionWords("http://app.test/items/17/delete")).toBe("items 17 delete");
    expect(pathActionWords("http://app.test/how-to-delete-your-data")).toBe("");

    expect(locksSessionControl("Enable 2FA")).toBe(true);
    expect(locksSessionControl("Set up two-factor auth")).toBe(true);
    expect(locksSessionControl("Change password")).toBe(true);
    expect(isSafeToClick("Add passkey", true)).toBe(false);

    // Generic submit button on destructive or session-ending action path is blocked.
    expect(isSafeForm({ action: "http://app.test/logout", fields: [], submitLocator: { name: "Continue" } }, true)).toBe(false);
    expect(isSafeForm({ action: "http://app.test/account/delete", fields: [], submitLocator: { name: "Confirm" } }, true)).toBe(false);

    // Password-only multi-field form in any language is blocked structurally.
    const pwField = (name: string, label: string) => ({ name, type: "password", label, required: true, locator: { css: `#${name}` } });
    const textField = (name: string, type: string, label: string) => ({ name, type, label, required: true, locator: { css: `#${name}` } });
    expect(
      formLocksSession({
        action: "http://app.test/settings",
        fields: [pwField("p1", "Passwort"), pwField("p2", "Neues Passwort")],
        submitLocator: { name: "Speichern" },
      }),
    ).toBe(true);
    expect(
      formLocksSession({
        action: "http://app.test/settings",
        fields: [textField("email", "email", "Email"), pwField("current_password", "Current password"), pwField("pw", "Password")],
        submitLocator: { name: "Save" },
      }),
    ).toBe(true);
    expect(
      isSafeForm(
        { action: "http://app.test/settings/totp", fields: [textField("code", "text", "Code")], submitLocator: { name: "Verify" } },
        true,
      ),
    ).toBe(false);

    // Legitimate signup (even with "New password" label), single-password unlock, archive with --allow-writes, and shop stay allowed.
    expect(
      isSafeForm(
        {
          action: "http://app.test/api/signup",
          fields: [textField("email", "email", "Email"), pwField("password", "New password"), pwField("confirm", "Confirm password")],
          submitLocator: { name: "Sign up" },
        },
        true,
      ),
    ).toBe(true);
    expect(
      isSafeForm(
        {
          action: "http://app.test/login",
          fields: [textField("email", "email", "Email"), pwField("current-password", "Current password")],
          submitLocator: { name: "Sign in" },
        },
        true,
      ),
    ).toBe(true);
    expect(
      isSafeForm(
        { action: "http://app.test/share/unlock", fields: [pwField("passcode", "Passcode")], submitLocator: { name: "Unlock" } },
        true,
      ),
    ).toBe(true);
    expect(isSafeForm({ action: "http://app.test/board/archive", fields: [], submitLocator: { name: "Archive board" } }, true)).toBe(true);
    expect(isSafeForm({ action: "http://app.test/board/archive", fields: [], submitLocator: { name: "Archive board" } }, false)).toBe(false);
    expect(isSafeForm({ action: "http://app.test/good/shop", fields: [textField("note", "text", "Gift note")], submitLocator: { name: "Add to cart" } }, true)).toBe(true);

    // Query-free form refusal labels and accurate --allow-writes messaging.
    const logoutMsg = unsafeFormMessage({ action: "http://app.test/logout?token=secret_tok_999", fields: [] }, true);
    expect(logoutMsg).toContain("/logout");
    expect(logoutMsg).not.toContain("secret_tok_999");
    expect(logoutMsg).toContain("BreakMyApp never submits it");
    const archiveReadOnly = unsafeFormMessage({ action: "http://app.test/board/archive", fields: [], submitLocator: { name: "Archive board" } }, false);
    expect(archiveReadOnly).toContain("Rerun with --allow-writes");
    expect(archiveReadOnly).not.toContain("never submits it");
    const postReadOnly = unsafeFormMessage({ action: "http://app.test/items", fields: [], submitLocator: { name: "Create" }, stateChanging: true }, false);
    expect(postReadOnly).toContain("Rerun with --allow-writes");
    expect(unsafeFormMessage({ action: "http://app.test/items/17/delete", fields: [], submitLocator: { name: "Delete" }, stateChanging: true }, true, true)).toBeUndefined();
    expect(isSafeForm({ action: "http://app.test/account/notes/17/delete", fields: [], submitLocator: { name: "Delete" } }, true, true)).toBe(true);
    expect(isSafeForm({ action: "http://app.test/accounts/5/projects/17/delete", fields: [], submitLocator: { name: "Delete" } }, true, true)).toBe(true);
    for (const blockedAction of [
      "http://app.test/billing/cards/17/delete",
      "http://app.test/cards/17/delete",
      "http://app.test/invoices/17/delete",
      "http://app.test/payments/17/delete",
      "http://app.test/items/wipe",
      "http://app.test/items/wipe-all-items",
      "http://app.test/items/delete-all",
      "http://app.test/items/delete-all-items",
      "http://app.test/remove-payment-method/17",
      "http://app.test/items/drop",
      "http://app.test/account/delete",
      "http://app.test/account/delete/confirm",
      "http://app.test/account/settings/delete",
      "http://app.test/account/close",
      "http://app.test/accounts/17/delete",
      "http://app.test/delete-account",
      "http://app.test/account",
    ]) {
      expect(isSafeForm({ action: blockedAction, fields: [], submitLocator: { name: "Delete" } }, true, true), blockedAction).toBe(false);
    }
    expect(isSafeToFollow("/settings/2fa", "Two-factor auth", true)).toBe(true);
    expect(isSafeToFollow("/change-password", "Change password", false)).toBe(true);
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
    const props = schema.properties as Record<string, { enum?: string[] }>;
    expect(props.impact).toBeDefined();
    expect(props.why_expected).toBeDefined();
    expect(props.basis?.enum).toEqual(["page_text", "brief", "convention", "other_page"]);
    expect(schema.required).toEqual(expect.arrayContaining(["impact", "why_expected", "basis"]));
  });
});
