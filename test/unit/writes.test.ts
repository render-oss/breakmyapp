import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkClick } from "../../src/agent/policy.js";
import { checkWriteOrigin, loadProjectConfig } from "../../src/core/config.js";
import { describeWrite, idFromBody } from "../../src/core/ledger.js";
import { makeRunTag } from "../../src/core/recorder.js";
import { VARIANTS, syntheticValue } from "../../src/explorer/forms.js";
import { isDeleteControl, isSafeToClick, isSafeToFollow } from "../../src/explorer/priority.js";

const field = (type: string, name = type) => ({ name, label: name, type, required: false, locator: {} });

describe("write ledger", () => {
  it("finds the record ID in common response shapes", () => {
    expect(idFromBody({ id: 17, title: "x" })).toBe("17");
    expect(idFromBody({ data: { id: "a1b2" } })).toBe("a1b2");
    expect(idFromBody({ item: { _id: "65f0c1" } })).toBe("65f0c1");
    expect(idFromBody([{ id: 1 }])).toBeUndefined();
    expect(idFromBody({ ok: true })).toBeUndefined();
  });

  it("marks a successful POST to a collection as a creation", () => {
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 201, bodyId: "17" })).toEqual({ id: "17", record: "items/17", created: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/items", status: 302, location: "/items/42" })).toEqual({ id: "42", record: "items/42", created: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 400, bodyId: "17" }).created).toBe(false);
  });

  it("does not count a change to an existing record as a creation", () => {
    expect(describeWrite({ method: "POST", url: "http://app.test/items/17", status: 200, bodyId: "17" })).toEqual({ id: "17", record: "items/17" });
    expect(describeWrite({ method: "DELETE", url: "http://app.test/api/items/17", status: 204 })).toEqual({ id: "17", record: "items/17" });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items/17/archive", status: 200 })).toEqual({ id: "17", record: "items/17" });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items/17/archive", status: 200, bodyId: "17" })).toEqual({ id: "17", record: "items/17" });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/projects/5/tasks", status: 201, bodyId: "9" })).toEqual({ id: "9", record: "tasks/9", created: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/login", status: 200 })).toEqual({});
  });
});

describe("write origins", () => {
  it("allows local origins and listed remote origins only", () => {
    const config = { writeOrigins: ["https://staging.example.com"] };
    expect(checkWriteOrigin("http://127.0.0.1:3000", true, config).ok).toBe(true);
    expect(checkWriteOrigin("https://staging.example.com", false, config).ok).toBe(true);
    expect(checkWriteOrigin("https://example.com", false, config)).toMatchObject({ ok: false, reason: expect.stringMatching(/writeOrigins/) });
  });

  it("reads origins from breakmyapp.config.json and rejects entries that are not URLs", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-config-"));
    expect(loadProjectConfig(dir).writeOrigins).toEqual([]);
    writeFileSync(path.join(dir, "breakmyapp.config.json"), JSON.stringify({ writeOrigins: ["https://staging.example.com/app"] }));
    expect(loadProjectConfig(dir).writeOrigins).toEqual(["https://staging.example.com"]);
    writeFileSync(path.join(dir, "breakmyapp.config.json"), JSON.stringify({ writeOrigins: ["staging.example.com"] }));
    expect(() => loadProjectConfig(dir)).toThrow(/not a URL/);
  });
});

describe("tagged test data", () => {
  it("puts the run tag in names, emails, titles, and free text, and nowhere else", () => {
    const tag = makeRunTag();
    expect(tag).toMatch(/^bma-[0-9a-f]{6}$/);
    expect(syntheticValue(field("email"), tag)).toBe(`qa.tester+${tag}@example.com`);
    expect(syntheticValue(field("text", "full_name"), tag)).toBe(`Test User ${tag}`);
    expect(syntheticValue(field("text", "title"), tag)).toBe(`Test title ${tag}`);
    expect(syntheticValue(field("textarea"), tag)).toContain(tag);
    expect(syntheticValue(field("password"), tag)).toBe("Passw0rd!Test");
    expect(syntheticValue(field("search"), tag)).toBe("test");
    expect(VARIANTS.find((variant) => variant.name === "apostrophe")!.value(field("text", "name"), tag)).toBe(`O'Brien ${tag}`);
    expect(VARIANTS.find((variant) => variant.name === "invalid-email")!.value(field("email"), tag)).toBe("not-an-email");
    expect(syntheticValue(field("email"))).toBe("qa.tester@example.com");
  });
});

describe("delete policy", () => {
  it("permits a delete only on a record the run created, and never a financial control", () => {
    expect(isDeleteControl("Delete")).toBe(true);
    expect(isDeleteControl("Remove item")).toBe(true);
    expect(isDeleteControl("Delete all")).toBe(false);
    expect(isDeleteControl("Delete account")).toBe(false);
    expect(isDeleteControl("Remove payment method")).toBe(false);
    expect(isSafeToClick("Delete", true)).toBe(false);
    expect(isSafeToClick("Delete", true, true)).toBe(true);
    expect(isSafeToClick("Delete", false, true)).toBe(false);
    expect(isSafeToClick("Buy now", true, true)).toBe(false);
    expect(checkClick("Delete", { allowWrites: true, allowDeletes: true, ownedRecord: false, submitsStateChangingForm: false }).reason).toMatch(/not on a record this run created/);
    expect(checkClick("Delete", { allowWrites: true, allowDeletes: true, ownedRecord: true, submitsStateChangingForm: false }).allowed).toBe(true);
    expect(checkClick("Delete", { allowWrites: true, ownedRecord: true, submitsStateChangingForm: false }).allowed).toBe(false);
  });
});

describe("link policy", () => {
  it("never follows a link that deletes, and treats sign-out links like sign-out buttons", () => {
    expect(isSafeToFollow("/items/17/delete", "Remove", true)).toBe(false);
    expect(isSafeToFollow("/items/17/delete", "", true)).toBe(false);
    expect(isSafeToFollow("/items/17/destroy", "Item 17", true)).toBe(false);
    expect(isSafeToFollow("/logout", "", false)).toBe(false);
    expect(isSafeToFollow("/users/sign_out", "Account", false)).toBe(false);
    // Logging out ends the session the rest of the run needs, so --allow-writes does not allow it.
    expect(isSafeToFollow("/logout", "", true)).toBe(false);
    expect(isSafeToClick("Log out", true)).toBe(false);
    expect(isSafeToClick("Sign out", true)).toBe(false);
    expect(isSafeToClick("Archive", true)).toBe(true);
    expect(isSafeToFollow("/items/17", "Test title", false)).toBe(true);
    expect(isSafeToFollow("/blog/how-to-delete-your-data", "How to delete your data", true)).toBe(false);
    expect(isSafeToFollow("/blog/how-to-delete-your-data", "Privacy guide", true)).toBe(true);
    expect(isSafeToFollow("/pricing?plan=pro", "Pricing", false)).toBe(true);
  });
});

