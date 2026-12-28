import { describe, expect, it } from "vitest";
import OpenAI from "openai";
import type { Response, ResponseCreateParamsNonStreaming, ResponseInputItem } from "openai/resources/responses/responses";
import { compactInput, countResultTurns, OpenAIProvider, type ResponsesClient } from "../../src/agent/openai.js";
import { TOOLS } from "../../src/agent/tools.js";

/** A fake Responses client that records every request and answers from a script. */
class FakeClient implements ResponsesClient {
  readonly requests: ResponseCreateParamsNonStreaming[] = [];
  constructor(private readonly replies: Array<Partial<Response>>) {}
  responses = {
    create: async (params: ResponseCreateParamsNonStreaming): Promise<Response> => {
      // Snapshot the input: the adapter keeps appending to the same array.
      this.requests.push({ ...params, input: structuredClone(params.input) });
      const reply = this.replies.shift();
      if (!reply) throw new Error("no scripted reply left");
      return { output: [], output_text: "", incomplete_details: null, ...reply } as Response;
    },
  };
}

const usage = (input: number, cached: number, written: number, output: number) =>
  ({
    input_tokens: input,
    input_tokens_details: { cached_tokens: cached, cache_write_tokens: written },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: input + output,
  }) as Response["usage"];

const reasoning = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "opaque" } as unknown as Response["output"][number];
const call = (id: string, name: string, args: string) => ({ type: "function_call", id: `fc_${id}`, call_id: id, name, arguments: args, status: "completed" }) as Response["output"][number];
const message = (content: Array<{ type: "output_text"; text: string } | { type: "refusal"; refusal: string }>) =>
  ({ type: "message", id: "msg_1", role: "assistant", status: "completed", content: content.map((part) => ({ annotations: [], ...part })) }) as unknown as Response["output"][number];

describe("OpenAIProvider", () => {
  it("sends a stateless request with every tool and maps the tool calls and usage", async () => {
    const client = new FakeClient([{ output: [reasoning, call("c1", "get_page_state", "{}")], usage: usage(2_000, 1_500, 300, 50) }]);
    const provider = new OpenAIProvider("gpt-6.2-sol", client);
    const turn = await provider.start("system prompt", "Explore http://app.test");

    const request = client.requests[0]!;
    expect(request.model).toBe("gpt-6.2-sol");
    expect(request.instructions).toBe("system prompt");
    expect(request.store).toBe(false);
    expect(request.include).toEqual(["reasoning.encrypted_content"]);
    expect(request.input).toEqual([{ role: "user", content: "Explore http://app.test" }]);
    expect(request.tools?.map((tool) => (tool as { name: string }).name)).toEqual(TOOLS.map((tool) => tool.name));

    expect(turn.toolCalls).toEqual([{ id: "c1", name: "get_page_state", input: {} }]);
    expect(turn.stop).toBe("tool_use");
    // input_tokens includes cache reads and writes, so the uncached part is what is left.
    expect(turn.usage).toEqual({ input: 200, cachedInput: 1_500, cacheWrite: 300, output: 50 });
  });

  it("sends the reasoning back unchanged with the tool results, and a screenshot as an image", async () => {
    const client = new FakeClient([
      { output: [reasoning, call("c1", "take_screenshot", "{}")], usage: usage(10, 0, 0, 5) },
      { output: [message([{ type: "output_text", text: "Done." }])], output_text: "Done.", usage: usage(20, 10, 0, 5) },
    ]);
    const provider = new OpenAIProvider("gpt-6.2-sol", client);
    await provider.start("system", "go");
    const turn = await provider.continue([{ id: "c1", content: '{"path":"shot.png"}', isError: false, image: { base64: "AAAA", mediaType: "image/png" } }]);

    const input = client.requests[1]!.input as ResponseInputItem[];
    expect(input.map((item) => ("type" in item ? item.type : "message"))).toEqual(["message", "reasoning", "function_call", "function_call_output"]);
    expect(input[1]).toMatchObject({ type: "reasoning", encrypted_content: "opaque" });
    expect(input[3]).toEqual({
      type: "function_call_output",
      call_id: "c1",
      output: [
        { type: "input_text", text: '{"path":"shot.png"}' },
        { type: "input_image", image_url: "data:image/png;base64,AAAA", detail: "auto" },
      ],
    });
    expect(turn).toMatchObject({ toolCalls: [], text: "Done.", stop: "end" });
  });

  it("maps a cut-off answer, a refusal, and unparsable arguments", async () => {
    const client = new FakeClient([
      { output: [], incomplete_details: { reason: "max_output_tokens" }, usage: usage(1, 0, 0, 1) },
      { output: [message([{ type: "refusal", refusal: "No." }])], usage: usage(1, 0, 0, 1) },
      { output: [call("c2", "click_element", "{not json")], usage: usage(1, 0, 0, 1) },
    ]);
    const provider = new OpenAIProvider("gpt-6.2-sol", client);
    expect((await provider.start("s", "a")).stop).toBe("max_tokens");
    expect((await provider.prompt("b")).stop).toBe("refusal");
    // The raw text reaches the tool's schema check, which tells the model what was wrong.
    expect((await provider.prompt("c")).toolCalls).toEqual([{ id: "c2", name: "click_element", input: "{not json" }]);
  });
});

describe("compactInput", () => {
  const turn = (index: number, chars: number): ResponseInputItem[] => [
    { type: "function_call", call_id: `c${index}`, name: "list_interactive_elements", arguments: "{}" },
    { type: "function_call_output", call_id: `c${index}`, output: "x".repeat(chars) },
  ];

  it("counts consecutive tool results as one turn", () => {
    const input: ResponseInputItem[] = [
      { type: "function_call", call_id: "a", name: "get_page_state", arguments: "{}" },
      { type: "function_call", call_id: "b", name: "get_findings", arguments: "{}" },
      { type: "function_call_output", call_id: "a", output: "1" },
      { type: "function_call_output", call_id: "b", output: "2" },
      ...turn(1, 10),
    ];
    expect(countResultTurns(input)).toBe(2);
  });

  it("elides large results and images outside the recent turns and names the tool", () => {
    const input: ResponseInputItem[] = [
      ...turn(0, 5_000),
      { type: "function_call", call_id: "img", name: "take_screenshot", arguments: "{}" },
      { type: "function_call_output", call_id: "img", output: [{ type: "input_text", text: "{}" }, { type: "input_image", image_url: "data:image/png;base64,AA", detail: "auto" }] },
      ...turn(2, 100),
      ...Array.from({ length: 6 }, (_, index) => turn(index + 3, 5_000)).flat(),
    ];
    expect(compactInput(input, 6)).toBe(2);
    expect(input[1]).toMatchObject({ output: expect.stringContaining("5000 characters from list_interactive_elements") });
    expect(input[3]).toMatchObject({ output: expect.stringContaining("from take_screenshot") });
    expect(input[5]).toMatchObject({ output: "x".repeat(100) });
    expect(input.at(-1)).toMatchObject({ output: "x".repeat(5_000) });
    // A second pass finds nothing new to elide.
    expect(compactInput(input, 6)).toBe(0);
  });
});

describe("OpenAIProvider.complete", () => {
  it("sends one stateless request with a strict JSON schema and keeps it out of the transcript", async () => {
    const client = new FakeClient([
      { output: [], output_text: '{"verdict":"accept"}', usage: usage(500, 0, 0, 40) },
      { output: [call("c1", "get_page_state", "{}")], usage: usage(10, 0, 0, 5) },
    ]);
    const provider = new OpenAIProvider("gpt-6.3-astra", client);
    const schema = { type: "object", additionalProperties: false, required: ["verdict"], properties: { verdict: { type: "string" } } };
    const answer = await provider.complete("review system", "the hypothesis", schema);
    expect(answer).toEqual({ text: '{"verdict":"accept"}', usage: { input: 500, cachedInput: 0, cacheWrite: 0, output: 40 } });
    const request = client.requests[0]!;
    expect(request.instructions).toBe("review system");
    expect(request.input).toBe("the hypothesis");
    expect(request.store).toBe(false);
    expect(request.text?.format).toEqual({ type: "json_schema", name: "answer", schema, strict: true });
    // A one-off request is never read back from the cache, so it skips the cache write.
    expect(request.prompt_cache_options).toEqual({ mode: "explicit" });

    await provider.start("system", "Explore");
    expect(client.requests[1]!.input).toEqual([{ role: "user", content: "Explore" }]);
  });

  it("asks for low reasoning effort when told to, and asks again without it when the model rejects the setting", async () => {
    const schema = { type: "object", additionalProperties: false, required: ["leads"], properties: { leads: { type: "array", items: { type: "string" } } } };
    const client = new FakeClient([{ output_text: '{"leads":[]}', usage: usage(400, 0, 0, 30) }]);
    await new OpenAIProvider("gpt-6.2-sol", client).complete("survey", "page", schema, { effort: "low" });
    expect(client.requests[0]!.reasoning).toEqual({ effort: "low" });

    const rejecting: ResponsesClient = {
      responses: {
        create: async (params) => {
          if (params.reasoning) throw new OpenAI.BadRequestError(400, { message: "reasoning.effort is not supported" }, "reasoning.effort is not supported", new Headers());
          return { output: [], output_text: '{"leads":["a"]}', incomplete_details: null, usage: usage(400, 0, 0, 30) } as unknown as Response;
        },
      },
    };
    const answer = await new OpenAIProvider("gpt-4.1", rejecting).complete("survey", "page", schema, { effort: "low" });
    expect(answer.text).toBe('{"leads":["a"]}');
  });

  it("rejects responses that omit token usage so spend and token limits cannot be bypassed", async () => {
    const missingExplore = new FakeClient([{ output: [call("c1", "get_page_state", "{}")] }]);
    await expect(new OpenAIProvider("gpt-6.2-sol", missingExplore).start("system", "go")).rejects.toThrow(/returned no token usage/);

    const missingComplete = new FakeClient([{ output_text: '{"leads":[]}' }]);
    const schema = { type: "object", additionalProperties: false, required: ["leads"], properties: { leads: { type: "array", items: { type: "string" } } } };
    await expect(new OpenAIProvider("gpt-6.2-sol", missingComplete).complete("survey", "page", schema)).rejects.toThrow(/returned no token usage/);
  });
});
