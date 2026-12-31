import { describe, expect, it } from "vitest";
import type { FormRecord, PageRecord } from "../../src/core/types.js";
import { routesFromChangedFiles } from "../../src/explorer/diff.js";
import { mobileSubset } from "../../src/explorer/mobile.js";

const form: FormRecord = { index: 0, method: "post", action: "http://a.test/x", fields: [], stateChanging: true };

function page(url: string, route: string, forms = 0): PageRecord {
  return { url, route, title: "", depth: 1, viewport: "desktop", links: [], buttons: [], forms: Array.from({ length: forms }, () => form), selects: [], interactions: 0, findingIds: [], loadMs: 1 };
}

describe("mobile subset", () => {
  it("takes one page of each route before a second page of the same template", () => {
    const pages = [
      page("http://a.test/", "/"),
      page("http://a.test/projects/1", "/projects/:id", 4),
      page("http://a.test/projects/2", "/projects/:id", 4),
      page("http://a.test/projects/3", "/projects/:id", 4),
      page("http://a.test/settings", "/settings", 1),
      page("http://a.test/pricing", "/pricing"),
    ];
    expect(mobileSubset(pages, 4).map((item) => item.url)).toEqual(["http://a.test/", "http://a.test/projects/1", "http://a.test/settings", "http://a.test/pricing"]);
    // With room left, the repeats follow.
    expect(mobileSubset(pages, 6).map((item) => item.url)).toEqual([
      "http://a.test/",
      "http://a.test/projects/1",
      "http://a.test/settings",
      "http://a.test/pricing",
      "http://a.test/projects/2",
      "http://a.test/projects/3",
    ]);
  });

  it("prioritizes changed routes ahead of more interactive untouched routes while preserving auth prerequisites", () => {
    const pages = [
      page("http://a.test/", "/"),
      page("http://a.test/projects/1", "/projects/:id", 4),
      page("http://a.test/dashboard", "/dashboard", 3),
      page("http://a.test/signup", "/signup", 1),
      page("http://a.test/settings/billing", "/settings/billing", 0),
    ];
    const changed = routesFromChangedFiles(["app/settings/billing/page.tsx"]);
    // Without pre-loaded auth, /signup runs ahead of gated changed routes.
    expect(mobileSubset(pages, 3, changed, { hasAuth: false }).map((item) => item.url)).toEqual([
      "http://a.test/",
      "http://a.test/signup",
      "http://a.test/settings/billing",
    ]);
    // With pre-loaded auth, changed routes rank immediately after landing.
    expect(mobileSubset(pages, 3, changed, { hasAuth: true }).map((item) => item.url)).toEqual([
      "http://a.test/",
      "http://a.test/settings/billing",
      "http://a.test/projects/1",
    ]);
  });
});
