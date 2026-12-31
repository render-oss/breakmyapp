import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_AUTH_FILE, ensureAuthGitignored, inspectAuthFile, loginCommandHint, prepareAuthDestination } from "../../src/core/auth.js";
import { hasSignInForm } from "../../src/explorer/priority.js";
import { deniedRequest } from "../../src/findings/assertion.js";

describe("inspectAuthFile", () => {
  it("throws clear errors without echoing file contents when missing, invalid JSON, or invalid Playwright schema", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-auth-unit-"));
    expect(() => inspectAuthFile(path.join(dir, "missing.json"))).toThrow(/Storage state file not found/);

    const badJson = path.join(dir, "bad.json");
    writeFileSync(badJson, '{"token":"super-secret-value-999"');
    let jsonErr = "";
    try {
      inspectAuthFile(badJson);
    } catch (error) {
      jsonErr = error instanceof Error ? error.message : String(error);
    }
    expect(jsonErr).toContain("not valid JSON");
    expect(jsonErr).not.toContain("super-secret-value-999");

    const badShape = path.join(dir, "shape.json");
    writeFileSync(badShape, JSON.stringify({ hello: "world" }));
    expect(() => inspectAuthFile(badShape)).toThrow(/not a valid Playwright storage state/);

    // Rejects cookies missing value or path, and origins missing localStorage.
    const missingCookieFields = path.join(dir, "missing-cookie-fields.json");
    writeFileSync(missingCookieFields, JSON.stringify({ cookies: [{ name: "sid", domain: "app.example.com" }], origins: [] }));
    expect(() => inspectAuthFile(missingCookieFields)).toThrow(/not a valid Playwright storage state/);

    const missingLocalStorage = path.join(dir, "missing-ls.json");
    writeFileSync(missingLocalStorage, JSON.stringify({ cookies: [], origins: [{ origin: "https://app.example.com" }] }));
    expect(() => inspectAuthFile(missingLocalStorage)).toThrow(/not a valid Playwright storage state/);

    // Accepts cookies-only storage state files (Playwright treats origins as optional).
    const cookiesOnly = path.join(dir, "cookies-only.json");
    writeFileSync(cookiesOnly, JSON.stringify({ cookies: [{ name: "sid", value: "ok", domain: "app.example.com", path: "/" }] }));
    expect(inspectAuthFile(cookiesOnly, "https://app.example.com").cookies).toBe(1);
    expect(inspectAuthFile(cookiesOnly, "https://app.example.com").origins).toBe(0);
  });

  it("honors host-only vs leading-dot cookie domains and warns on empty or expired sessions", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-auth-inspect-"));
    const nowMs = Date.UTC(2026, 11, 31, 12, 0, 0);
    const past = Math.floor(nowMs / 1000) - 60;
    const future = Math.floor(nowMs / 1000) + 3600;

    const emptyFile = path.join(dir, "empty.json");
    writeFileSync(emptyFile, JSON.stringify({ cookies: [], origins: [] }));
    expect(inspectAuthFile(emptyFile, "https://app.example.com", nowMs).warning).toContain("contains no cookies or localStorage");

    // Host-only cookie for example.com does NOT match app.example.com.
    const hostOnlyOther = path.join(dir, "host-only.json");
    writeFileSync(
      hostOnlyOther,
      JSON.stringify({
        cookies: [{ name: "sid", value: "x", domain: "example.com", path: "/", expires: past }],
        origins: [],
      }),
    );
    expect(inspectAuthFile(hostOnlyOther, "https://app.example.com", nowMs).warning).toBeUndefined();
    expect(inspectAuthFile(hostOnlyOther, "https://example.com", nowMs).warning).toContain("All saved cookies for example.com");

    // Leading-dot domain cookie matches subdomains.
    const allExpired = path.join(dir, "expired.json");
    writeFileSync(
      allExpired,
      JSON.stringify({
        cookies: [{ name: "sid", value: "x", domain: ".example.com", path: "/", expires: past }],
        origins: [],
      }),
    );
    const expiredHint = inspectAuthFile(allExpired, "https://app.example.com/private?token=secret", nowMs).warning ?? "";
    expect(expiredHint).toContain("All saved cookies for app.example.com");
    expect(expiredHint).toContain("npx breakmyapp login https://app.example.com --out");
    expect(expiredHint).not.toContain("token=secret");

    const partialExpired = path.join(dir, "partial.json");
    writeFileSync(
      partialExpired,
      JSON.stringify({
        cookies: [
          { name: "old", value: "x", domain: "app.example.com", path: "/", expires: past },
          { name: "live", value: "y", domain: "app.example.com", path: "/", expires: future },
        ],
        origins: [],
      }),
    );
    expect(inspectAuthFile(partialExpired, "https://app.example.com", nowMs).warning).toContain("1 saved cookie for app.example.com");

    const liveSession = path.join(dir, "live.json");
    writeFileSync(
      liveSession,
      JSON.stringify({
        cookies: [{ name: "sid", value: "ok", domain: "app.example.com", path: "/", expires: -1 }],
        origins: [{ origin: "https://app.example.com", localStorage: [{ name: "token", value: "abc" }] }],
      }),
    );
    const inspected = inspectAuthFile(liveSession, "https://app.example.com", nowMs);
    expect(inspected.warning).toBeUndefined();
    expect(inspected.cookies).toBe(1);
    expect(inspected.origins).toBe(1);
    expect(inspected.localStorageEntries).toBe(1);
  });
});

describe("loginCommandHint", () => {
  it("strips paths and query strings and adds --out for non-default paths", () => {
    const cwd = "/tmp/demo-app";
    expect(loginCommandHint("https://app.example.com/dashboard?token=abc#sec", DEFAULT_AUTH_FILE, cwd)).toBe(
      "npx breakmyapp login https://app.example.com",
    );
    expect(loginCommandHint("https://app.example.com/dashboard?token=abc", "sessions/staging.json", cwd)).toBe(
      "npx breakmyapp login https://app.example.com --out sessions/staging.json",
    );
  });
});

describe("ensureAuthGitignored and prepareAuthDestination", () => {
  it("adds /auth.json to .breakmyapp/.gitignore without ignoring ignore.json or badge.json and refuses git-tracked files", () => {
    const repo = mkdtempSync(path.join(os.tmpdir(), "bma-auth-git-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q");

    const out = path.join(repo, DEFAULT_AUTH_FILE);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, "{}\n");
    writeFileSync(path.join(repo, ".breakmyapp", "ignore.json"), "{}\n");
    writeFileSync(path.join(repo, ".breakmyapp", "badge.json"), "{}\n");

    const first = prepareAuthDestination(DEFAULT_AUTH_FILE, repo);
    expect(first.gitignored).toBe(true);
    expect(readFileSync(path.join(repo, ".breakmyapp", ".gitignore"), "utf8")).toBe("/auth.json\n");

    // Calling twice does not duplicate the entry.
    ensureAuthGitignored(DEFAULT_AUTH_FILE, repo);
    expect(readFileSync(path.join(repo, ".breakmyapp", ".gitignore"), "utf8")).toBe("/auth.json\n");

    // Git ignores .breakmyapp/auth.json while keeping ignore.json and badge.json trackable.
    expect(() => git("check-ignore", "-q", ".breakmyapp/auth.json")).not.toThrow();
    expect(() => git("check-ignore", "-q", ".breakmyapp/ignore.json")).toThrow();
    expect(() => git("check-ignore", "-q", ".breakmyapp/badge.json")).toThrow();

    // A git-tracked destination is refused upfront.
    const tracked = path.join(repo, "tracked-auth.json");
    writeFileSync(tracked, "{}\n");
    git("add", "tracked-auth.json");
    expect(() => prepareAuthDestination("tracked-auth.json", repo)).toThrow(/Refusing to write live session cookies to git-tracked file/);

    // A custom untracked path outside .breakmyapp/ warns when unignored in a git repo.
    const custom = path.join(repo, "custom-auth.json");
    writeFileSync(custom, "{}\n");
    const customRes = prepareAuthDestination("custom-auth.json", repo);
    expect(customRes.gitignored).toBe(false);
    expect(customRes.warning).toContain("Keep custom-auth.json out of version control");

    // Propagates errors when .breakmyapp/.gitignore cannot be written or when destination is an existing directory.
    expect(() => prepareAuthDestination(path.join(repo, ".breakmyapp"), repo)).toThrow(/Cannot write storage state to directory/);
    const lockedRepo = mkdtempSync(path.join(os.tmpdir(), "bma-auth-ro-"));
    const lockedDir = path.join(lockedRepo, ".breakmyapp");
    mkdirSync(lockedDir, { recursive: true });
    chmodSync(lockedDir, 0o555);
    try {
      expect(() => prepareAuthDestination(DEFAULT_AUTH_FILE, lockedRepo)).toThrow();
    } finally {
      chmodSync(lockedDir, 0o755);
    }
  });
});

describe("deniedRequest and hasSignInForm", () => {
  it("flags 401/403 on failure-valued checks, ignores success-valued 200 checks, and distinguishes sign-in from password-change forms", () => {
    const origin = "http://app.test";
    expect(
      deniedRequest(
        { kind: "http_status", method: "GET", url: `${origin}/api/report`, value: "500" },
        [{ method: "GET", url: `${origin}/api/report`, status: 401, resourceType: "fetch" }],
        origin,
      ),
    ).toContain("HTTP 401");
    // Success-valued check (for example "DELETE /api/users/1 should not return 200"): 403 is the fix, not session loss.
    expect(
      deniedRequest(
        { kind: "http_status", method: "DELETE", url: `${origin}/api/users/1`, value: "200" },
        [{ method: "DELETE", url: `${origin}/api/users/1`, status: 403, resourceType: "fetch" }],
        origin,
      ),
    ).toBeUndefined();
    // Mixed 401 then 200 (token refresh) is not denied.
    expect(
      deniedRequest(
        { kind: "http_status", method: "GET", url: `${origin}/api/report`, value: "500" },
        [
          { method: "GET", url: `${origin}/api/report`, status: 401, resourceType: "fetch" },
          { method: "GET", url: `${origin}/api/report`, status: 200, resourceType: "fetch" },
        ],
        origin,
      ),
    ).toBeUndefined();
    expect(
      hasSignInForm([
        {
          action: `${origin}/login`,
          fields: [
            { name: "email", label: "Email", type: "email", required: true, locator: {} },
            { name: "password", label: "Password", type: "password", required: true, locator: {} },
          ],
          submitLocator: { name: "Sign in" },
        },
      ]),
    ).toBe(true);
    expect(
      hasSignInForm([
        {
          action: `${origin}/change-password`,
          fields: [
            { name: "current", label: "Current password", type: "password", required: true, locator: {} },
            { name: "next", label: "New password", type: "password", required: true, locator: {} },
          ],
          submitLocator: { name: "Change password" },
        },
      ]),
    ).toBe(false);
  });
});
