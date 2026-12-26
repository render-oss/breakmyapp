import { describe, expect, it } from "vitest";
import { ElementLists, LIST_LINKS } from "../../src/agent/elements.js";
import type { Discovery } from "../../src/explorer/discover.js";

const origin = "http://app.test";

function page(links: string[], buttons: string[] = [], extra: Partial<Discovery> = {}): Discovery {
  return {
    title: "",
    links: links.map((path) => `${origin}${path}`),
    linkText: new Map(links.map((path) => [`${origin}${path}`, path.slice(1) || "Home"])),
    linkVisible: new Map(),
    buttons: buttons.map((name) => ({ role: "button", name, locator: { role: "button", name } })),
    forms: [],
    selects: [],
    targets: [],
    keys: false,
    ...extra,
  };
}

type Listed = { buttons: Array<{ ref: string; text: string }>; links: Array<{ ref: string; path: string }>; left_out?: Record<string, number> };

describe("ElementLists", () => {
  it("sends an element once while the transcript still holds it, and keeps its ref", () => {
    const lists = new ElementLists();
    const first = lists.list(`${origin}/`, page(["/a", "/b"], ["Save"]), 1, new Set(), {}, false);
    const data = first.data as unknown as Listed;
    expect(data.links.map((link) => link.path)).toEqual(["/a", "/b"]);
    expect(data.buttons).toEqual([{ ref: "b1", text: "Save" }]);

    // A menu opened: one new link. Only it is sent; the old refs still resolve.
    const second = lists.list(`${origin}/`, page(["/a", "/b", "/c"], ["Save"]), 2, new Set(), {}, false);
    const again = second.data as unknown as Listed;
    expect(again.links.map((link) => link.path)).toEqual(["/c"]);
    expect(again.links[0]!.ref).toBe("l3");
    expect(again.left_out).toMatchObject({ links_unchanged: 2, buttons_unchanged: 1 });
    expect(second.refs.get("l1")?.href).toBe(`${origin}/a`);

    // Long after, the earlier list may be elided, so the page is sent again with the same refs.
    const later = lists.list(`${origin}/`, page(["/a", "/b", "/c"], ["Save"]), 20, new Set(), {}, false).data as unknown as Listed;
    expect(later.links.map((link) => link.ref)).toEqual(["l1", "l2", "l3"]);
  });

  it("leaves out links listed on another page and counts them", () => {
    const lists = new ElementLists();
    lists.list(`${origin}/`, page(["/pricing", "/docs"]), 1, new Set(), {}, false);
    const other = lists.list(`${origin}/docs`, page(["/pricing", "/docs", "/docs/intro"]), 2, new Set(), {}, false).data as unknown as Listed;
    expect(other.links.map((link) => link.path)).toEqual(["/docs/intro"]);
    expect(other.left_out).toMatchObject({ links_listed_on_other_pages: 2 });
  });

  it("keeps a body link whose label is new even when a nav link on another page used the same path", () => {
    const lists = new ElementLists();
    const home = page(["/login"], [], {
      anchors: [{ href: `${origin}/login`, name: "Log in", locator: { role: "link", name: "Log in" }, visible: true }],
    });
    lists.list(`${origin}/`, home, 1, new Set(), {}, false);
    const pricing = page(["/login", "/signup"], [], {
      anchors: [
        { href: `${origin}/login`, name: "Log in", locator: { role: "link", name: "Log in" }, visible: true },
        { href: `${origin}/login`, name: "Start Team trial", locator: { role: "link", name: "Start Team trial" }, visible: true },
      ],
    });
    const res = lists.list(`${origin}/pricing`, pricing, 2, new Set(), {}, false);
    const data = res.data as unknown as { links: Array<{ ref: string; text: string; path: string }>; left_out?: Record<string, number> };
    expect(data.links).toEqual([{ ref: "l2", text: "Start Team trial", path: "/login" }]);
    expect(data.left_out).toMatchObject({ links_listed_on_other_pages: 1 });
    expect(res.refs.get("l2")?.locator).toEqual({ role: "link", name: "Start Team trial" });
  });

  it("ranks unvisited pages first, caps the list, and finds the rest by text", () => {
    const lists = new ElementLists();
    const paths = Array.from({ length: LIST_LINKS + 5 }, (_, i) => `/p${i}`);
    const visited = new Set([`${origin}/p0`]);
    const listed = lists.list(`${origin}/`, page(paths), 1, visited, {}, false).data as unknown as Listed;
    expect(listed.links).toHaveLength(LIST_LINKS);
    expect(listed.links.map((link) => link.path)).not.toContain("/p0");
    expect(listed.left_out).toMatchObject({ more_links: 5 });

    const found = lists.list(`${origin}/`, page(paths), 2, visited, { match: "p0" }, false).data as unknown as Listed;
    expect(found.links.map((link) => link.path)).toEqual(["/p0"]);
    const full = lists.list(`${origin}/`, page(paths), 3, visited, { full: true }, false).data as unknown as Listed;
    expect(full.links).toHaveLength(LIST_LINKS + 5);
  });

  it("puts controls the policy refuses after the others", () => {
    const lists = new ElementLists();
    const listed = lists.list(`${origin}/`, page([], ["Delete project", "Save"]), 1, new Set(), {}, false).data as unknown as Listed;
    expect(listed.buttons.map((button) => button.text)).toEqual(["Save", "Delete project"]);
  });
});
