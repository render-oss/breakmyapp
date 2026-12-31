import { describe, expect, it } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { compactionBoundary, compactTranscript, countResultTurns, moveCacheBreakpoint } from "../../src/agent/anthropic.js";
import { fallbackSuffixSequences, isInputStep, reproductionSequences } from "../../src/findings/reproduce.js";
import { COMPACT_ABOVE_TOKENS, CompactionPolicy, MIN_TURNS_BETWEEN_COMPACTIONS } from "../../src/agent/provider.js";
import type { BrowserAction } from "../../src/core/types.js";

type Block = { type: string; cache_control?: { type: "ephemeral" } };
const blocks = (message: Anthropic.Beta.BetaMessageParam): Block[] => (typeof message.content === "string" ? [] : (message.content as Block[]));

describe("moveCacheBreakpoint", () => {
  it("marks the newest user message and clears the mark on older ones", () => {
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: "start" }];
    moveCacheBreakpoint(messages);
    expect(blocks(messages[0]!)).toEqual([{ type: "text", text: "start", cache_control: { type: "ephemeral" } }]);

    messages.push({ role: "assistant", content: [{ type: "tool_use", id: "t1", name: "get_page_state", input: {} }] });
    messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "{}" }] });
    moveCacheBreakpoint(messages);
    expect(blocks(messages[0]!)[0]?.cache_control).toBeUndefined();
    expect(blocks(messages[2]!)[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(messages.flatMap(blocks).filter((block) => block.cache_control).length).toBe(1);
  });

  it("leaves a transcript that ends with an assistant turn alone", () => {
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      { role: "user", content: [{ type: "text", text: "start" }] },
      { role: "assistant", content: [{ type: "text", text: "done" }] },
    ];
    moveCacheBreakpoint(messages);
    expect(messages.flatMap(blocks).filter((block) => block.cache_control)).toEqual([]);
  });
});

describe("compaction anchors", () => {
  const turn = (index: number): Anthropic.Beta.BetaMessageParam[] => [
    { role: "assistant", content: [{ type: "tool_use", id: `call-${index}`, name: "get_page_state", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: `call-${index}`, content: "x".repeat(3000) }] },
  ];

  it("finds the last message that compaction may change", () => {
    const messages = [{ role: "user" as const, content: "start" }, ...[1, 2, 3, 4].flatMap(turn)];
    // Result turns sit at 2, 4, 6, 8. Keeping two leaves 4 as the last elided one.
    expect(compactionBoundary(messages, 2)).toBe(4);
    expect(compactionBoundary(messages, 4)).toBeUndefined();
  });

  it("marks the anchors and the newest message, and nothing else", () => {
    const messages = [{ role: "user" as const, content: "start" }, ...[1, 2, 3, 4].flatMap(turn)];
    moveCacheBreakpoint(messages, [2, 4]);
    const marked = messages.flatMap((message, index) => (blocks(message).some((block) => block.cache_control) ? [index] : []));
    expect(marked).toEqual([2, 4, 8]);
    moveCacheBreakpoint(messages, [4]);
    expect(messages.flatMap((message, index) => (blocks(message).some((block) => block.cache_control) ? [index] : []))).toEqual([4, 8]);
  });
});

describe("compactTranscript", () => {
  const turn = (index: number, chars: number): Anthropic.Beta.BetaMessageParam[] => [
    { role: "assistant", content: [{ type: "tool_use", id: `call-${index}`, name: "list_interactive_elements", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: `call-${index}`, content: "x".repeat(chars) }] },
  ];

  it("elides large results outside the recent turns and names the tool", () => {
    const messages = [{ role: "user" as const, content: "start" }, ...[1, 2, 3, 4].flatMap((i) => turn(i, 3000))];
    expect(compactTranscript(messages, 2)).toBe(2);
    const results = messages.filter((m) => m.role === "user" && typeof m.content !== "string");
    const text = (m: Anthropic.Beta.BetaMessageParam) => ((m.content as Anthropic.Beta.BetaToolResultBlockParam[])[0]!.content as string);
    expect(text(results[0]!)).toMatch(/^Result elided .*3000 characters from list_interactive_elements/);
    expect(text(results[1]!)).toMatch(/^Result elided/);
    expect(text(results[2]!)).toHaveLength(3000);
    expect(text(results[3]!)).toHaveLength(3000);
  });

  it("counts the turns that carry tool results", () => {
    const messages = [{ role: "user" as const, content: "start" }, ...turn(1, 10), ...turn(2, 10)];
    expect(countResultTurns(messages)).toBe(2);
  });

  it("keeps small results and does not elide twice", () => {
    const messages = [...turn(1, 100), ...turn(2, 3000), ...turn(3, 10)];
    expect(compactTranscript(messages, 1)).toBe(1);
    expect(compactTranscript(messages, 1)).toBe(0);
    const first = messages[1]!.content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(first[0]!.content).toHaveLength(100);
  });

  it("strips signed thinking blocks after the first elided result while keeping earlier ones", () => {
    const thinkingTurn = (index: number, chars: number, redacted = false): Anthropic.Beta.BetaMessageParam[] => [
      {
        role: "assistant",
        content: [
          redacted
            ? { type: "redacted_thinking", data: `enc-${index}` }
            : { type: "thinking", thinking: `step ${index}`, signature: `sig-${index}` },
          { type: "tool_use", id: `call-${index}`, name: "list_interactive_elements", input: {} },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: `call-${index}`, content: "x".repeat(chars) }] },
    ];
    // Turn 1 has a small result (not elided); turn 2 is the first elided result; turns 3 and 4 are inside keepTurns.
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      { role: "user", content: "start" },
      ...thinkingTurn(1, 100),
      ...thinkingTurn(2, 3000),
      ...thinkingTurn(3, 3000, true),
      ...thinkingTurn(4, 3000),
    ];
    expect(compactTranscript(messages, 2)).toBe(1);
    // Assistant turns before the first elided result (indices 1 and 3) keep their thinking blocks.
    expect(blocks(messages[1]!).map((b) => b.type)).toEqual(["thinking", "tool_use"]);
    expect(blocks(messages[3]!).map((b) => b.type)).toEqual(["thinking", "tool_use"]);
    // Assistant turns after the first elided result (indices 5 and 7, inside keepTurns) lose bound thinking blocks.
    expect(blocks(messages[5]!).map((b) => b.type)).toEqual(["tool_use"]);
    expect(blocks(messages[7]!).map((b) => b.type)).toEqual(["tool_use"]);
  });

  it("replaces a thinking-only assistant message after an elided result with non-empty text", () => {
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      { role: "user", content: "start" },
      ...turn(1, 3000),
      { role: "assistant", content: [{ type: "thinking", thinking: "hit max_tokens", signature: "sig-only" }] },
      { role: "user", content: "go on" },
      ...turn(2, 100),
    ];
    expect(compactTranscript(messages, 1)).toBe(1);
    expect(messages[3]!.content).toEqual([{ type: "text", text: "(continued)" }]);
  });

  it("leaves the anchored prefix unchanged on a later compaction", () => {
    const thinkingTurn = (index: number, chars: number): Anthropic.Beta.BetaMessageParam[] => [
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: `step ${index}`, signature: `sig-${index}` },
          { type: "tool_use", id: `call-${index}`, name: "list_interactive_elements", input: {} },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: `call-${index}`, content: "x".repeat(chars) }] },
    ];
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      { role: "user", content: "start" },
      ...thinkingTurn(1, 100),
      ...thinkingTurn(2, 3000),
      ...thinkingTurn(3, 3000),
      ...thinkingTurn(4, 3000),
    ];
    expect(compactTranscript(messages, 2)).toBe(1);
    const anchor = compactionBoundary(messages, 2)!;
    const prefixBefore = structuredClone(messages.slice(0, anchor + 1));

    messages.push(...thinkingTurn(5, 3000), ...thinkingTurn(6, 3000));
    expect(compactTranscript(messages, 2)).toBe(2);
    expect(messages.slice(0, anchor + 1)).toEqual(prefixBefore);
    // New assistant turns after the second compaction's first elided result also lose thinking blocks.
    expect(blocks(messages[messages.length - 2]!).map((b) => b.type)).toEqual(["tool_use"]);
  });
});

describe("reproductionSequences", () => {
  const nav = (path: string): BrowserAction => ({ kind: "navigate", url: `http://app.test${path}`, description: path });
  const fill: BrowserAction = { kind: "fill", locator: { strategy: "css", value: "#name" }, value: "Ada", description: "fill Name" };

  it("tries the steps since the last navigation first, then everything", () => {
    expect(reproductionSequences([nav("/a"), fill, nav("/b")])).toEqual([[nav("/b")], [nav("/a"), fill, nav("/b")]]);
  });

  it("has nothing to trim when the only navigation is the first step", () => {
    expect(reproductionSequences([nav("/a"), fill])).toEqual([[nav("/a"), fill]]);
  });

  it("leaves the link that led to a record out of the short steps, which do not load the page with the link", () => {
    const viaLink: BrowserAction = { ...nav("/projects/4"), via: { role: "link", name: "Roadmap" } };
    const steps = [nav("/a"), fill, viaLink, fill];
    expect(reproductionSequences(steps)).toEqual([[nav("/projects/4"), fill], steps]);
    // The step itself keeps it, for the whole sequence.
    expect(steps[2]).toBe(viaLink);
    expect(viaLink.via).toEqual({ role: "link", name: "Roadmap" });
  });
});

describe("fallbackSuffixSequences", () => {
  const nav = (path: string): BrowserAction => ({ kind: "navigate", url: `http://app.test${path}`, description: path });
  const click: BrowserAction = { kind: "click", locator: { css: "#go" }, description: 'click "Go"' };
  const fill: BrowserAction = { kind: "fill", locator: { css: "#name" }, value: "Ada", description: "fill Name" };
  const submit: BrowserAction = { kind: "submit", locator: { css: "#save" }, description: 'click "Save"' };

  it("picks navigable suffixes after the failed step that keep at least one interaction step and skips trailing reload-only slices", () => {
    const steps = [nav("/a"), click, nav("/b"), fill, submit, nav("/b")];
    expect(fallbackSuffixSequences(steps, 1)).toEqual([[nav("/b"), fill, submit, nav("/b")]]);
  });

  it("orders multiple actionable suffixes shortest-first and strips via on the first step", () => {
    const viaB: BrowserAction = { ...nav("/b"), via: { role: "link", name: "B" } };
    const viaC: BrowserAction = { ...nav("/c"), via: { role: "link", name: "C" } };
    const steps = [nav("/a"), click, viaB, fill, viaC, submit];
    expect(fallbackSuffixSequences(steps, 1)).toEqual([
      [nav("/c"), submit],
      [nav("/b"), fill, viaC, submit],
    ]);
    expect(viaB.via).toEqual({ role: "link", name: "B" });
    expect(viaC.via).toEqual({ role: "link", name: "C" });
  });

  it("returns empty when the failure happened after the last navigation or only pure navigations follow", () => {
    expect(fallbackSuffixSequences([nav("/a"), click, nav("/b")], 1)).toEqual([]);
    expect(fallbackSuffixSequences([nav("/a"), click, nav("/b"), nav("/c")], 1)).toEqual([]);
    expect(fallbackSuffixSequences([nav("/a"), nav("/b"), click], 2)).toEqual([]);
  });

  it("classifies fill, submit, upload, select, and accepted prompt dialogs with text as input steps", () => {
    expect(isInputStep(fill)).toBe(true);
    expect(isInputStep(submit)).toBe(true);
    expect(isInputStep({ kind: "upload", locator: { css: "#file" }, value: "image", description: "upload" })).toBe(true);
    expect(isInputStep({ kind: "select", locator: { css: "#role" }, value: "Admin", description: "select" })).toBe(true);
    expect(isInputStep({ kind: "dialog", value: "accept", text: "secret", description: "accept prompt" })).toBe(true);
    expect(isInputStep({ kind: "dialog", value: "accept", description: "accept confirm" })).toBe(false);
    expect(isInputStep({ kind: "dialog", value: "dismiss", text: "ignored", description: "dismiss prompt" })).toBe(false);
    expect(isInputStep(click)).toBe(false);
    expect(isInputStep(nav("/a"))).toBe(false);
  });
});

describe("CompactionPolicy", () => {
  it("compacts above the threshold, then waits the minimum number of turns", () => {
    const policy = new CompactionPolicy();
    policy.observe(COMPACT_ABOVE_TOKENS - 1);
    expect(policy.shouldCompact(MIN_TURNS_BETWEEN_COMPACTIONS)).toBe(false);
    policy.observe(COMPACT_ABOVE_TOKENS + 1);
    expect(policy.shouldCompact(MIN_TURNS_BETWEEN_COMPACTIONS)).toBe(true);
    policy.observe(COMPACT_ABOVE_TOKENS + 1);
    expect(policy.shouldCompact(2 * MIN_TURNS_BETWEEN_COMPACTIONS - 1)).toBe(false);
    expect(policy.shouldCompact(2 * MIN_TURNS_BETWEEN_COMPACTIONS)).toBe(true);
  });
});
