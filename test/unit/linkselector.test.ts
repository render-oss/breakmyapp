import { describe, expect, it } from "vitest";
import { linkSelector } from "../../src/agent/session.js";

describe("linkSelector", () => {
  it("matches the absolute and the relative form of the address", () => {
    expect(linkSelector("https://app.test/blog/post?x=1")).toBe('a[href="https://app.test/blog/post?x=1"], a[href="/blog/post?x=1"]');
  });

  it("escapes quotes in the address", () => {
    expect(linkSelector('https://app.test/a"b')).toBe('a[href="https://app.test/a%22b"], a[href="/a%22b"]');
  });
});
