import { describe, expect, it } from "vitest";
import { canonicalUrl, checkTarget, inScope, isLocalHost, isPrivateNetworkHost, normalizeTargetUrl, routeHash, routePath, routePattern, sameDocument } from "../../src/core/scope.js";

describe("checkTarget", () => {
  it("accepts localhost without a protocol", () => {
    const result = checkTarget("localhost:3000");
    expect(result.ok).toBe(true);
    expect(result.local).toBe(true);
    expect(result.origin).toBe("http://localhost:3000");
  });

  it("accepts a public https origin as remote", () => {
    const result = checkTarget("https://example.com/app");
    expect(result).toMatchObject({ ok: true, local: false, origin: "https://example.com" });
  });

  it("rejects private-network and metadata hosts", () => {
    for (const target of ["http://10.0.0.5", "http://192.168.1.1:8080", "http://169.254.169.254/latest", "http://metadata.google.internal"]) {
      expect(checkTarget(target).ok, target).toBe(false);
    }
  });

  it("rejects unsupported schemes and garbage", () => {
    expect(checkTarget("ftp://example.com").ok).toBe(false);
    expect(checkTarget("not a url at all").ok).toBe(false);
  });
});

describe("host classification", () => {
  it("treats loopback names as local", () => {
    expect(isLocalHost("localhost")).toBe(true);
    expect(isLocalHost("app.localhost")).toBe(true);
    expect(isLocalHost("127.0.0.1")).toBe(true);
    expect(isLocalHost("127.0.0.2")).toBe(true);
    expect(isLocalHost("127.example.com")).toBe(false);
    expect(isLocalHost("example.com")).toBe(false);
    expect(checkTarget("http://127.example.com")).toMatchObject({ ok: true, local: false, origin: "http://127.example.com" });
  });

  it("flags private ranges", () => {
    expect(isPrivateNetworkHost("172.16.0.1")).toBe(true);
    expect(isPrivateNetworkHost("8.8.8.8")).toBe(false);
    expect(isPrivateNetworkHost("fd00::1")).toBe(true);
  });
});

describe("scope and canonical URLs", () => {
  it("keeps only the exact origin in scope", () => {
    expect(inScope("http://localhost:3000/about", "http://localhost:3000")).toBe(true);
    expect(inScope("http://localhost:3001/about", "http://localhost:3000")).toBe(false);
    expect(inScope("https://localhost:3000/about", "http://localhost:3000")).toBe(false);
  });

  it("canonicalizes hashes, trailing slashes, and query order", () => {
    expect(canonicalUrl("http://a.test/x/#top")).toBe("http://a.test/x");
    expect(canonicalUrl("http://a.test/x?b=2&a=1")).toBe("http://a.test/x?a=1&b=2");
    expect(canonicalUrl("http://a.test/")).toBe("http://a.test/");
  });

  it("replaces identifiers in route patterns", () => {
    expect(routePattern("http://a.test/projects/42/tasks")).toBe("/projects/:id/tasks");
    expect(routePattern("http://a.test/u/550e8400-e29b-41d4-a716-446655440000")).toBe("/u/:id");
    expect(routePattern("http://a.test/")).toBe("/");
  });
});

describe("hash routes", () => {
  it("tells a hash route from a hash that points inside a page", () => {
    expect(routeHash("#/projects/3")).toBe("#/projects/3");
    expect(routeHash("#!/inbox")).toBe("#!/inbox");
    expect(routeHash("#pricing")).toBe("");
    expect(routeHash("")).toBe("");
  });

  it("keeps a hash route in the canonical address, so each view is a page", () => {
    expect(canonicalUrl("http://a.test/#/projects")).toBe("http://a.test/#/projects");
    expect(canonicalUrl("http://a.test/#/projects")).not.toBe(canonicalUrl("http://a.test/#/settings"));
    expect(canonicalUrl("http://a.test/app/#/projects")).toBe("http://a.test/app#/projects");
    expect(canonicalUrl("http://a.test/#pricing")).toBe("http://a.test/");
    expect(normalizeTargetUrl("a.test/#/login")).toBe("http://a.test/#/login");
    expect(normalizeTargetUrl("a.test/#top")).toBe("http://a.test/");
  });

  it("shows a hash route in the route path and replaces its identifiers in the pattern", () => {
    expect(routePath("http://a.test/#/projects/3")).toBe("/#/projects/3");
    expect(routePath("http://a.test/docs?x=1#install")).toBe("/docs?x=1");
    expect(routePattern("http://a.test/#/projects/3")).toBe("/#/projects/:id");
    expect(routePattern("http://a.test/app#/projects/3?tab=tasks")).toBe("/app#/projects/:id");
    expect(routePattern("http://a.test/docs#install")).toBe("/docs");
  });

  it("knows two addresses of one document", () => {
    expect(sameDocument("http://a.test/#/projects", "http://a.test/#/settings")).toBe(true);
    expect(sameDocument("http://a.test/", "http://a.test/#/settings")).toBe(true);
    expect(sameDocument("http://a.test/a#/x", "http://a.test/b#/x")).toBe(false);
    expect(sameDocument("about:blank", "http://a.test/#/x")).toBe(false);
  });
});
