import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserContext } from "playwright";
import { describe, expect, it } from "vitest";
import { checkClick } from "../../src/agent/policy.js";
import { checkWriteOrigin, loadProjectConfig, writeAllowed } from "../../src/core/config.js";
import { describeWrite, idFromBody, WriteLedger } from "../../src/core/ledger.js";
import { makeRunTag } from "../../src/core/recorder.js";
import { APOSTROPHE_ADDRESS_ONLY, VARIANTS, syntheticValue } from "../../src/explorer/forms.js";
import { isDeleteControl, isSafeToClick, isSafeToFollow } from "../../src/explorer/priority.js";

const field = (type: string, name = type) => ({ name, label: name, type, required: false, locator: {} });

describe("write ledger", () => {
  it("finds the record ID at the shallowest level of the response that names one", () => {
    expect(idFromBody({ id: 17, title: "x" })).toEqual({ id: "17" });
    expect(idFromBody({ data: { id: "a1b2" } })).toEqual({ id: "a1b2" });
    expect(idFromBody({ item: { _id: "65f0c1" } })).toEqual({ id: "65f0c1" });
    // A GraphQL answer nests the record under data and the mutation; the record's owner, deeper, does not count.
    expect(idFromBody({ data: { createServer: { id: "srv-9f2", owner: { id: "usr-1" } } } })).toEqual({ id: "srv-9f2" });
    expect(idFromBody({ id: 5, project: { id: 2 } })).toEqual({ id: "5" });
    // Two records side by side are not about one record, and a list names no one of them as the record made.
    expect(idFromBody({ data: { a: { id: 1 }, b: { id: 2 } } })).toEqual({ several: true });
    expect(idFromBody([{ id: 1 }])).toEqual({});
    expect(idFromBody({ results: [{ id: 1 }] })).toEqual({});
    expect(idFromBody({ ok: true })).toEqual({});
  });

  it("marks a successful POST to a collection as a creation", () => {
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 201, body: { id: 17 } })).toEqual({ id: "17", record: "items/17", created: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/items", status: 302, location: "/items/42" })).toEqual({ id: "42", record: "items/42", created: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 400, body: { id: 17 } }).created).toBe(false);
    // On the application's API on another origin, the record is named the same way.
    expect(describeWrite({ method: "POST", url: "http://api.app.test/v1/items", status: 201, body: { item: { id: 17 } } })).toEqual({ id: "17", record: "items/17", created: true });
  });

  it("marks a GraphQL mutation that answers one new record as a creation, and nothing else", () => {
    const url = "http://api.app.test/graphql";
    const create = JSON.stringify({ query: "mutation ($name: String!) { createServer(name: $name) { id owner { id } } }", variables: { name: "Test bma-1a2b3c" } });
    expect(describeWrite({ method: "POST", url, status: 200, requestBody: create, body: { data: { createServer: { id: "srv-9f2", owner: { id: "usr-1" } } } } })).toEqual({
      id: "srv-9f2",
      record: "graphql/srv-9f2",
      created: true,
    });
    // An update or a delete names its record in the request, in its variables or in the document: it is
    // never listed as created. It may as well be a create whose ID the client chose, so it is unattributed.
    const remove = JSON.stringify({ query: "mutation ($id: ID!) { deleteServer(id: $id) { id } }", variables: { id: "srv-1" } });
    expect(describeWrite({ method: "POST", url, status: 200, requestBody: remove, body: { data: { deleteServer: { id: "srv-1" } } } })).toEqual({ id: "srv-1", unattributed: true });
    const inline = JSON.stringify({ query: 'mutation { archiveServer(serverId: "srv-1") { id } }' });
    expect(describeWrite({ method: "POST", url, status: 200, requestBody: inline, body: { data: { archiveServer: { id: "srv-1" } } } })).toEqual({ id: "srv-1", unattributed: true });
    // A mutation whose answer names two records, or none, may have created one the ledger cannot name.
    expect(describeWrite({ method: "POST", url, status: 200, requestBody: create, body: { data: { a: { id: 1 }, b: { id: 2 } } } })).toEqual({ unattributed: true });
    expect(describeWrite({ method: "POST", url, status: 200, requestBody: create, body: { data: { createServer: { ok: true } } } })).toEqual({ unattributed: true });
    expect(describeWrite({ method: "POST", url, status: 200, requestBody: create, body: { errors: [{ message: "taken" }], data: null } })).toEqual({ unattributed: true });
  });

  it("does not count a change to an existing record as a creation", () => {
    expect(describeWrite({ method: "POST", url: "http://app.test/items/17", status: 200, body: { id: 17 } })).toEqual({ id: "17", record: "items/17" });
    expect(describeWrite({ method: "DELETE", url: "http://app.test/api/items/17", status: 204 })).toEqual({ id: "17", record: "items/17" });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items/17/archive", status: 200, body: { id: 17 } })).toEqual({ id: "17", record: "items/17" });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/projects/5/tasks", status: 201, body: { id: 9 } })).toEqual({ id: "9", record: "tasks/9", created: true });
    // An ID the request body names in an ID field is not a new record the server made: an update, or a
    // record whose ID the client chose. The ledger cannot tell which, so it is unattributed, not created.
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items/archive", status: 200, requestBody: '{"id":17}', body: { id: 17 } })).toEqual({ id: "17", unattributed: true });
    const chosen = "0b6f3c1e-8d7a-4c1f-9a51-6a2f0d4e9b10";
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 201, requestBody: JSON.stringify({ item: { uuid: chosen, title: "Milk" } }), body: { uuid: chosen } })).toEqual({ id: chosen, unattributed: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/tasks", status: 201, requestBody: "projectId=5&title=Call", body: { id: 5 } })).toEqual({ id: "5", unattributed: true });
  });

  it("lists a create whose new ID equals a value the request sent in a field that names no record", () => {
    const requestBody = JSON.stringify({ title: "Milk 3", quantity: 3 });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 201, requestBody, body: { id: 3 } })).toEqual({ id: "3", record: "items/3", created: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 201, requestBody: "title=Milk&quantity=3", body: { id: 3 } })).toEqual({ id: "3", record: "items/3", created: true });
  });

  it("marks a successful POST to a collection that names no new record as unattributed", () => {
    expect(describeWrite({ method: "POST", url: "http://app.test/api/login", status: 200 })).toEqual({ unattributed: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items/17/archive", status: 200 })).toEqual({ id: "17", record: "items/17", unattributed: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 200, body: [{ id: 1 }] })).toEqual({ unattributed: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/items", status: 422 })).toEqual({});
  });
  it("skips API version prefixes when reading a record ID from a path", () => {
    expect(describeWrite({ method: "POST", url: "http://app.test/api/v2/user/token/refresh", status: 200 })).toEqual({ unattributed: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/v2/user/token/refresh", status: 401 })).toEqual({});
    expect(describeWrite({ method: "POST", url: "http://app.test/api/v2/projects", status: 201, body: { id: 3 } })).toEqual({ id: "3", record: "projects/3", created: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/v2/projects", status: 422 })).toEqual({});
    expect(describeWrite({ method: "PATCH", url: "http://app.test/api/v2/projects/2", status: 200 })).toEqual({ id: "2", record: "projects/2" });
    expect(describeWrite({ method: "POST", url: "http://app.test/rest/v1/auth", status: 200 })).toEqual({ unattributed: true });
    expect(describeWrite({ method: "POST", url: "http://app.test/api/v1", status: 201, body: { id: 5 } })).toEqual({ id: "5", record: "v1/5", created: true });
    // A version-like ID under a real resource collection stays a record.
    expect(describeWrite({ method: "DELETE", url: "http://app.test/releases/v2", status: 204 })).toEqual({ id: "v2", record: "releases/v2" });
  });

  it("excludes cross-origin and same-origin proxied third-party vendor writes from the ledger", async () => {
    const ledger = new WriteLedger("http://app.test", { runId: "test", tag: "bma-000000" });
    const context = new EventEmitter();
    ledger.watch(context as unknown as BrowserContext);
    const emit = (url: string, status: number, body?: unknown) => {
      context.emit("response", {
        url: () => url,
        status: () => status,
        headers: () => (body !== undefined ? { "content-type": "application/json" } : {}),
        json: async () => body,
        request: () => ({
          method: () => "POST",
          resourceType: () => "fetch",
          url: () => url,
          headers: () => ({}),
          postData: () => null,
        }),
      });
    };
    emit("https://i.replit.com/api/send", 200);
    emit("http://app.test/__l5e/trackevents", 202);
    emit("http://app.test/api/app-logs/6b32d49a771a6d2a60e85c53/log-user-in-app/Home", 200);
    emit("http://app.test/api/apps/6b32d49a771a6d2a60e85c53/analytics/track/batch", 200);
    emit("http://app.test/api/items", 201, { id: 9 });
    // Cross-origin app API whose path matches a vendor pattern (/ingest/) stays in the ledger (host-only rule).
    emit("https://api.myapp.com/ingest/batch", 201, { id: 42 });
    // Same-origin app endpoint carrying a vendor URL in a query parameter stays in the ledger.
    emit("http://app.test/api/bookmarks?url=https://i.replit.com/script.js", 201, { id: 10 });
    await ledger.flush();
    expect(ledger.writes.map((entry) => ({ url: entry.url, record: entry.record, created: entry.created }))).toEqual([
      { url: "http://app.test/api/items", record: "items/9", created: true },
      { url: "https://api.myapp.com/ingest/batch", record: "batch/42", created: true },
      { url: "http://app.test/api/bookmarks?url=https://i.replit.com/script.js", record: "bookmarks/10", created: true },
    ]);
    expect(ledger.createdRecords()).toEqual(["items/9", "batch/42", "bookmarks/10"]);
    expect(ledger.unattributed()).toEqual([]);
  });
});

describe("write origins", () => {
  it("allows local origins and listed remote origins only", () => {
    const config = { writeOrigins: ["https://staging.example.com"] };
    expect(checkWriteOrigin("http://127.0.0.1:3000", true, config).ok).toBe(true);
    expect(checkWriteOrigin("https://staging.example.com", false, config).ok).toBe(true);
    expect(checkWriteOrigin("https://example.com", false, config)).toMatchObject({ ok: false, reason: expect.stringMatching(/writeOrigins/) });
  });

  it("lets --allow-writes write to the application's API on another origin only as it may write to a target there", () => {
    const policy = { origin: "http://127.0.0.1:3000", allowWrites: true, writeOrigins: ["https://api.staging.example.com"] };
    expect(writeAllowed("http://127.0.0.1:3000/api/items", "fetch", policy)).toBe(true);
    expect(writeAllowed("http://127.0.0.1:4000/items", "xhr", policy)).toBe(true);
    expect(writeAllowed("https://api.staging.example.com/items", "fetch", policy)).toBe(true);
    expect(writeAllowed("https://api.example.com/items", "fetch", policy)).toBe(false);
    expect(writeAllowed("https://api.example.com/graphql", "xhr", policy)).toBe(false);
    // Not the application's own traffic (isAppTraffic): a vendor's host, or a request that is not a fetch or XHR.
    expect(writeAllowed("https://api.segment.io/v1/t", "fetch", policy)).toBe(true);
    expect(writeAllowed("https://i.replit.com/api/send", "fetch", policy)).toBe(true);
    expect(writeAllowed("https://other.replit.app/api/items", "fetch", policy)).toBe(false);
    expect(writeAllowed("https://i.replit.com/api/send", "fetch", { ...policy, allowWrites: false })).toBe(false);
    expect(writeAllowed("https://api.example.com/items", "document", policy)).toBe(true);
    expect(writeAllowed("http://127.0.0.1:3000/api/items", "fetch", { ...policy, allowWrites: false })).toBe(false);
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
    expect(syntheticValue(field("text", "username"), tag)).toBe(`tester-${tag}`);
    expect(syntheticValue(field("text", "user_name"), tag)).toBe(`tester-${tag}`);
    expect(syntheticValue(field("text", "login_username"), tag)).toBe(`tester-${tag}`);
    expect(syntheticValue(field("text", "txtUsername"), tag)).toBe(`tester-${tag}`);
    expect(syntheticValue(field("text", "username"))).toBe("tester");
    expect(syntheticValue(field("text", "title"), tag)).toBe(`Test title ${tag}`);
    expect(syntheticValue(field("textarea"), tag)).toContain(tag);
    expect(syntheticValue(field("password"), tag)).toBe("Passw0rd!Test");
    expect(syntheticValue(field("search"), tag)).toBe("test");
    expect(VARIANTS.find((variant) => variant.name === "apostrophe")!.value(field("text", "name"), tag)).toBe(`O'Brien ${tag}`);
    expect(VARIANTS.find((variant) => variant.name === "apostrophe")!.value(field("text", "username"), tag)).toBe(`O'Brien ${tag}`);
    expect(APOSTROPHE_ADDRESS_ONLY.value(field("text", "username"), tag)).toBe(`tester-${tag}`);
    expect(VARIANTS.find((variant) => variant.name === "invalid-email")!.value(field("email"), tag)).toBe("not-an-email");
    expect(syntheticValue(field("email"))).toBe("qa.tester@example.com");
  });
});

describe("delete policy", () => {
  it("permits a delete only on a record the run created, and never a financial or session-ending control", () => {
    expect(isDeleteControl("Delete")).toBe(true);
    expect(isDeleteControl("Remove item")).toBe(true);
    expect(isDeleteControl("Move to trash")).toBe(true);
    expect(isDeleteControl("Delete all")).toBe(false);
    expect(isDeleteControl("Delete account")).toBe(false);
    expect(isDeleteControl("Remove payment method")).toBe(false);
    expect(isDeleteControl("Delete session and sign out")).toBe(false);
    expect(isSafeToClick("Delete", true)).toBe(false);
    expect(isSafeToClick("Delete", true, true)).toBe(true);
    expect(isSafeToClick("Delete", false, true)).toBe(false);
    expect(isSafeToClick("Remove item", true)).toBe(false);
    expect(isSafeToClick("Remove item", true, true)).toBe(true);
    expect(isSafeToClick("Move to trash", false)).toBe(false);
    expect(isSafeToClick("Move to trash", true)).toBe(false);
    expect(isSafeToClick("Move to trash", true, true)).toBe(true);
    expect(isSafeToClick("Remove payment method", true)).toBe(false);
    expect(isSafeToClick("Remove payment method", true, true)).toBe(false);
    expect(isSafeToClick("Buy now", true, true)).toBe(false);
    expect(isSafeToClick("Refund order", true)).toBe(false);
    expect(isSafeToClick("Charge customer", true)).toBe(false);
    expect(isSafeToClick("Submit payment", true)).toBe(false);
    expect(isSafeToClick("Sign off", false)).toBe(false);
    expect(isSafeToClick("Sign off", true)).toBe(false);
    expect(isSafeToClick("Add card", true)).toBe(true);
    expect(checkClick("Delete", { allowWrites: true, allowDeletes: true, ownedRecord: false, submitsStateChangingForm: false }).reason).toMatch(/not on a record this run created/);
    expect(checkClick("Remove item", { allowWrites: true, allowDeletes: true, ownedRecord: false, submitsStateChangingForm: false }).reason).toMatch(/not on a record this run created/);
    expect(checkClick("Remove item", { allowWrites: true, allowDeletes: true, ownedRecord: true, submitsStateChangingForm: false }).allowed).toBe(true);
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

