import OpenAI from "openai";
import type { FunctionTool, Response, ResponseCreateParamsNonStreaming, ResponseInputItem } from "openai/resources/responses/responses";
import { CompactionPolicy, ELIDE_ABOVE_CHARS, ELIDED_PREFIX, elidedNote, KEEP_RECENT_TURNS, type CompleteOptions, type Completion, type Provider, type ProviderTurn, type TokenUsage, type ToolResultMessage } from "./provider.js";
import { openaiClient } from "./credentials.js";
import { TOOLS, toolJsonSchema } from "./tools.js";

/** The one SDK call the adapter makes. Tests pass a fake with the same shape. */
export interface ResponsesClient {
  responses: { create(params: ResponseCreateParamsNonStreaming): Promise<Response> };
}

type FunctionCallOutput = Extract<ResponseInputItem, { type: "function_call_output" }>;

/** A run of consecutive function call outputs: the results of one model turn. */
function resultTurns(input: ResponseInputItem[]): FunctionCallOutput[][] {
  const turns: FunctionCallOutput[][] = [];
  let current: FunctionCallOutput[] | undefined;
  for (const item of input) {
    if ("type" in item && item.type === "function_call_output") {
      if (!current) turns.push((current = []));
      current.push(item);
    } else {
      current = undefined;
    }
  }
  return turns;
}

/** How many turns of the transcript carry tool results. */
export function countResultTurns(input: ResponseInputItem[]): number {
  return resultTurns(input).length;
}

/**
 * Replaces large tool results in old turns with a short note, and returns how many it replaced.
 * The same rule as the Anthropic adapter: the model keeps its own messages and the recent turns.
 */
export function compactInput(input: ResponseInputItem[], keepTurns: number, aboveChars = ELIDE_ABOVE_CHARS): number {
  const names = new Map<string, string>();
  for (const item of input) if ("type" in item && item.type === "function_call") names.set(item.call_id, item.name);
  const turns = resultTurns(input);
  let elided = 0;
  for (const turn of turns.slice(0, Math.max(0, turns.length - keepTurns))) {
    for (const item of turn) {
      const parts = typeof item.output === "string" ? [] : item.output;
      const text = typeof item.output === "string" ? item.output : parts.map((part) => (part.type === "input_text" ? part.text : "")).join("");
      const hasImage = parts.some((part) => part.type === "input_image");
      if (text.startsWith(ELIDED_PREFIX) || (!hasImage && text.length <= aboveChars)) continue;
      item.output = elidedNote(text.length, item.call_id ? names.get(item.call_id) : undefined);
      elided += 1;
    }
  }
  return elided;
}

function parseArguments(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    // The tool's schema check rejects this and tells the model what was wrong.
    return raw;
  }
}

/**
 * The OpenAI adapter, on the Responses API. Requests are stateless (`store: false`): the adapter
 * keeps the transcript and sends it whole, so it can compact old results the same way as the
 * Anthropic adapter, and OpenAI keeps no copy of the page summaries. Reasoning items come back
 * encrypted and go out again unchanged, as the API requires between tool calls. Prompt caching is
 * automatic: OpenAI places the breakpoint after the newest tool results.
 */
export class OpenAIProvider implements Provider {
  readonly name = "openai";
  private readonly client: ResponsesClient;
  private readonly input: ResponseInputItem[] = [];
  private system = "";
  private readonly compaction = new CompactionPolicy();
  private readonly tools: FunctionTool[];

  constructor(
    readonly model: string,
    client?: ResponsesClient,
  ) {
    // OPENAI_API_KEY, or workload identity federation in GitHub Actions. A missing credential
    // surfaces as an AuthenticationError on the first request.
    this.client = client ?? openaiClient();
    this.tools = TOOLS.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: toolJsonSchema(tool),
      // Strict mode needs every property required; the tools have optional ones, and the schema check runs anyway.
      strict: false,
    }));
  }

  async start(system: string, userMessage: string): Promise<ProviderTurn> {
    this.system = system;
    this.input.push({ role: "user", content: userMessage });
    return this.request();
  }

  async continue(results: ToolResultMessage[]): Promise<ProviderTurn> {
    for (const result of results) {
      this.input.push({
        type: "function_call_output",
        call_id: result.id,
        output: result.image
          ? [
              { type: "input_text", text: result.content },
              { type: "input_image", image_url: `data:${result.image.mediaType};base64,${result.image.base64}`, detail: "auto" },
            ]
          : result.content,
      });
    }
    return this.request();
  }

  async prompt(message: string): Promise<ProviderTurn> {
    this.input.push({ role: "user", content: message });
    return this.request();
  }

  async complete(system: string, message: string, schema: Record<string, unknown>, options: CompleteOptions = {}): Promise<Completion> {
    const create = (effort: CompleteOptions["effort"]) =>
      this.client.responses.create({
        model: this.model,
        instructions: system,
        input: message,
        store: false,
        max_output_tokens: 16000,
        ...(effort ? { reasoning: { effort } } : {}),
        // A one-off request shares no prefix with the next one long enough to cache, so writing it
        // to the cache only adds the write surcharge. Explicit mode with no breakpoints skips the cache.
        prompt_cache_options: { mode: "explicit" },
        text: { format: { type: "json_schema", name: "answer", schema, strict: true } },
      });
    let response: Response;
    try {
      // A model without reasoning rejects the effort setting; it answers the same request without it.
      response = await create(options.effort).catch((error: unknown) => {
        if (options.effort && error instanceof OpenAI.BadRequestError) return create(undefined);
        throw error;
      });
    } catch (error) {
      if (error instanceof OpenAI.AuthenticationError) throw new Error("OpenAI rejected the credentials. Set OPENAI_API_KEY or check the workload identity settings.");
      throw error;
    }
    return { text: response.output_text ?? "", usage: openAIUsage(response) };
  }

  private async request(): Promise<ProviderTurn> {
    if (this.compaction.shouldCompact(countResultTurns(this.input))) compactInput(this.input, KEEP_RECENT_TURNS);
    let response: Response;
    try {
      response = await this.client.responses.create({
        model: this.model,
        instructions: this.system,
        input: this.input,
        tools: this.tools,
        // Several calls in one turn let a step fill a whole form and submit it.
        parallel_tool_calls: true,
        store: false,
        include: ["reasoning.encrypted_content"],
        max_output_tokens: 16000,
      });
    } catch (error) {
      if (error instanceof OpenAI.AuthenticationError) throw new Error("OpenAI rejected the credentials. Set OPENAI_API_KEY or check the workload identity settings.");
      throw error;
    }

    const usage = openAIUsage(response);
    for (const item of response.output) {
      if (item.type === "message" || item.type === "function_call" || item.type === "reasoning") this.input.push(item);
    }
    this.compaction.observe(usage.input + usage.cachedInput + usage.cacheWrite);

    const toolCalls = response.output.flatMap((item) => (item.type === "function_call" ? [{ id: item.call_id, name: item.name, input: parseArguments(item.arguments) }] : []));
    const refused = response.output.some((item) => item.type === "message" && item.content.some((part) => part.type === "refusal"));
    const reason = response.incomplete_details?.reason;
    const stop: ProviderTurn["stop"] = refused || reason === "content_filter" ? "refusal" : reason === "max_output_tokens" ? "max_tokens" : toolCalls.length ? "tool_use" : "end";
    return {
      toolCalls,
      text: response.output_text ?? "",
      stop,
      usage,
    };
  }
}

function openAIUsage(response: Response): TokenUsage {
  const usage = response.usage;
  if (!usage) throw new Error("OpenAI returned no token usage, so spend and token limits cannot be enforced.");
  const cached = usage.input_tokens_details?.cached_tokens ?? 0;
  const written = usage.input_tokens_details?.cache_write_tokens ?? 0;
  return {
    // input_tokens counts cache reads and cache writes too; the four buckets must not overlap.
    input: Math.max(0, usage.input_tokens - cached - written),
    cachedInput: cached,
    cacheWrite: written,
    output: usage.output_tokens,
  };
}
