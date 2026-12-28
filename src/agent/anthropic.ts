import Anthropic from "@anthropic-ai/sdk";
import { CompactionPolicy, ELIDE_ABOVE_CHARS, ELIDED_PREFIX, elidedNote, KEEP_RECENT_TURNS, type CompleteOptions, type Completion, type Provider, type ProviderTurn, type ToolCall, type ToolResultMessage } from "./provider.js";
import { anthropicClient } from "./credentials.js";
import { TOOLS, toolJsonSchema } from "./tools.js";

type Messages = Anthropic.Beta.BetaMessageParam[];

/** Indices of user turns in the transcript that carry at least one tool result. */
function resultTurnIndexes(messages: Messages): number[] {
  return messages.flatMap((message, index) =>
    message.role === "user" && typeof message.content !== "string" && message.content.some((block) => block.type === "tool_result") ? [index] : [],
  );
}

/** How many user turns of the transcript carry tool results. */
export function countResultTurns(messages: Messages): number {
  return resultTurnIndexes(messages).length;
}

const BOUND_BLOCKS = new Set(["thinking", "redacted_thinking", "connector_text"]);

/**
 * Replaces large tool results in old turns with a short note, and returns how many it replaced.
 * The model keeps its own messages and the recent turns, so it knows what it did and where it is,
 * while element lists and page states from long ago stop costing tokens on every request.
 * When any earlier tool result changes, signed thinking blocks in later assistant messages have
 * signatures bound to the unchanged prefix, so those blocks are removed to avoid HTTP 400 errors.
 */
export function compactTranscript(messages: Messages, keepTurns: number, aboveChars = ELIDE_ABOVE_CHARS): number {
  const names = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant" || typeof message.content === "string") continue;
    for (const block of message.content) if (block.type === "tool_use") names.set(block.id, block.name);
  }
  const indexes = resultTurnIndexes(messages);
  let elided = 0;
  let firstElided: number | undefined;
  for (const index of indexes.slice(0, Math.max(0, indexes.length - keepTurns))) {
    const message = messages[index]!;
    for (const block of message.content as Anthropic.Beta.BetaContentBlockParam[]) {
      if (block.type !== "tool_result") continue;
      const content = block.content;
      const parts = typeof content === "string" ? [] : (content ?? []);
      const text = typeof content === "string" ? content : parts.map((part) => ("text" in part && typeof part.text === "string" ? part.text : "")).join("");
      const hasImage = parts.some((part) => part.type === "image");
      if (text.startsWith(ELIDED_PREFIX) || (!hasImage && text.length <= aboveChars)) continue;
      block.content = elidedNote(text.length, names.get(block.tool_use_id));
      elided += 1;
      firstElided ??= index;
    }
  }
  if (firstElided !== undefined) {
    for (let i = firstElided + 1; i < messages.length; i += 1) {
      const message = messages[i]!;
      if (message.role !== "assistant" || typeof message.content === "string") continue;
      const kept = message.content.filter((block) => !BOUND_BLOCKS.has(block.type));
      if (kept.length === message.content.length) continue;
      message.content = kept.length > 0 ? kept : [{ type: "text", text: "(continued)" }];
    }
  }
  return elided;
}

/**
 * The index of the last message that compaction with this many kept turns may change. No later
 * compaction changes it or any message before it: elided results stay elided, and small results
 * stay below the size that compaction elides.
 */
export function compactionBoundary(messages: Messages, keepTurns: number): number | undefined {
  const indexes = resultTurnIndexes(messages);
  return indexes[indexes.length - keepTurns - 1];
}

type CacheableBlock = { type: string; cache_control?: { type: "ephemeral" } };

function markLastBlock(message: Anthropic.Beta.BetaMessageParam | undefined): void {
  if (!message || message.role !== "user") return;
  if (typeof message.content === "string") message.content = [{ type: "text", text: message.content }];
  const block = message.content[message.content.length - 1];
  if (block) (block as CacheableBlock).cache_control = { type: "ephemeral" };
}

/**
 * Moves the cache breakpoint to the newest user message. Each request then reads the whole
 * transcript so far from the prompt cache and pays the full rate only for what is new.
 * Anchors are older user messages that also get a breakpoint (at most two, as the system prompt
 * has one and the API allows four): they keep the stable prefix in the cache, so a compaction
 * rewrites only the turns after the last compaction boundary, not the whole transcript.
 */
export function moveCacheBreakpoint(messages: Messages, anchors: number[] = []): void {
  for (const message of messages) {
    if (message.role !== "user" || typeof message.content === "string") continue;
    for (const block of message.content) delete (block as CacheableBlock).cache_control;
  }
  for (const index of anchors.slice(-2)) markLastBlock(messages[index]);
  markLastBlock(messages[messages.length - 1]);
}

export class AnthropicProvider implements Provider {
  readonly name = "anthropic";
  private readonly client: Anthropic;
  private readonly messages: Messages = [];
  private system = "";
  private readonly compaction = new CompactionPolicy();
  /** The last message of the prefix that no compaction changes again, once a compaction ran. */
  private anchor?: number;
  private readonly tools: Anthropic.Beta.BetaToolUnion[];

  constructor(readonly model: string) {
    // ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, workload identity federation, or an `ant auth login` profile.
    // A missing credential surfaces as an AuthenticationError on the first request.
    this.client = anthropicClient();
    this.tools = TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: toolJsonSchema(tool) as Anthropic.Beta.BetaTool["input_schema"],
    }));
  }

  async start(system: string, userMessage: string): Promise<ProviderTurn> {
    this.system = system;
    this.messages.push({ role: "user", content: userMessage });
    return this.request();
  }

  async continue(results: ToolResultMessage[]): Promise<ProviderTurn> {
    this.messages.push({
      role: "user",
      content: results.map((result): Anthropic.Beta.BetaToolResultBlockParam => ({
        type: "tool_result",
        tool_use_id: result.id,
        is_error: result.isError,
        content: result.image
          ? [
              { type: "text", text: result.content },
              { type: "image", source: { type: "base64", media_type: result.image.mediaType, data: result.image.base64 } },
            ]
          : result.content,
      })),
    });
    return this.request();
  }

  async prompt(message: string): Promise<ProviderTurn> {
    this.messages.push({ role: "user", content: message });
    return this.request();
  }

  async complete(system: string, message: string, schema: Record<string, unknown>, options: CompleteOptions = {}): Promise<Completion> {
    const create = (effort: CompleteOptions["effort"]) =>
      this.client.messages.create({
        model: this.model,
        max_tokens: 4000,
        // Every review and every survey sends the same system prompt, so later ones read it from the cache.
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: message }],
        output_config: { format: { type: "json_schema", schema }, ...(effort ? { effort } : {}) },
      });
    let response: Anthropic.Message;
    try {
      // A model without the effort setting rejects it; it answers the same request without it.
      response = await create(options.effort).catch((error: unknown) => {
        if (options.effort && error instanceof Anthropic.BadRequestError) return create(undefined);
        throw error;
      });
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) throw new Error("Anthropic rejected the credentials. Set ANTHROPIC_API_KEY, run `ant auth login`, or check the workload identity settings.");
      throw error;
    }
    const text = response.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    return {
      text,
      usage: {
        input: response.usage.input_tokens,
        cachedInput: response.usage.cache_read_input_tokens ?? 0,
        cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
        output: response.usage.output_tokens,
      },
    };
  }

  private async request(): Promise<ProviderTurn> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.requestOnce();
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) {
        throw new Error("Anthropic rejected the credentials. Set ANTHROPIC_API_KEY, run `ant auth login`, or check the workload identity settings.");
      }
      throw error;
    }
    this.messages.push({ role: "assistant", content: response.content });
    this.compaction.observe(response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0));
    const toolCalls: ToolCall[] = [];
    let text = "";
    for (const block of response.content) {
      if (block.type === "tool_use") toolCalls.push({ id: block.id, name: block.name, input: block.input });
      else if (block.type === "text") text += block.text;
    }
    const stop: ProviderTurn["stop"] =
      response.stop_reason === "tool_use" ? "tool_use" : response.stop_reason === "max_tokens" ? "max_tokens" : response.stop_reason === "refusal" ? "refusal" : "end";
    return {
      toolCalls,
      text,
      stop,
      usage: {
        input: response.usage.input_tokens,
        cachedInput: response.usage.cache_read_input_tokens ?? 0,
        cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
        output: response.usage.output_tokens,
      },
    };
  }

  private requestOnce(): Promise<Anthropic.Beta.BetaMessage> {
    const anchors = this.anchor === undefined ? [] : [this.anchor];
    if (this.compaction.shouldCompact(countResultTurns(this.messages))) {
      compactTranscript(this.messages, KEEP_RECENT_TURNS);
      // The old anchor reads the unchanged prefix from the cache; the new one writes the longer stable prefix.
      this.anchor = compactionBoundary(this.messages, KEEP_RECENT_TURNS);
      if (this.anchor !== undefined && !anchors.includes(this.anchor)) anchors.push(this.anchor);
    }
    moveCacheBreakpoint(this.messages, anchors);
    return this.client.beta.messages.create({
      model: this.model,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: [{ type: "text", text: this.system, cache_control: { type: "ephemeral" } }],
      tools: this.tools,
      messages: this.messages,
    });
  }
}
