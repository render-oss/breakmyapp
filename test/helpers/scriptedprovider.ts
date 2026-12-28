import type { Completion, Provider, ProviderTurn, ToolResultMessage } from "../../src/agent/provider.js";

export type ScriptCall = { name: string; input: unknown };

export interface ScriptStep {
  /** The calls to make, or a function of the previous turn's results that returns them. */
  calls: ScriptCall[] | ((previous: ToolResultMessage[]) => ScriptCall[]);
}

/** A provider that replays a fixed script of tool calls and records every result it gets back. */
export class ScriptedProvider implements Provider {
  readonly name = "scripted";
  readonly model: string;
  readonly results: ToolResultMessage[][] = [];
  /** The initial user prompt sent to start(). */
  opening = "";
  /** The plain messages the loop sent after the script ran out, such as a request to go on. */
  readonly prompts: string[] = [];
  /** The answers complete() gives, in order, and the messages it got. */
  readonly answers: string[] = [];
  readonly completions: string[] = [];
  private index = 0;

  constructor(
    private readonly script: ScriptStep[],
    private readonly usagePerTurn = 1000,
    model = "script-v1",
  ) {
    this.model = model;
  }

  async start(_system: string, message: string): Promise<ProviderTurn> {
    this.opening = message;
    return this.next();
  }

  async continue(results: ToolResultMessage[]): Promise<ProviderTurn> {
    this.results.push(results);
    return this.next();
  }

  async prompt(message: string): Promise<ProviderTurn> {
    this.prompts.push(message);
    return this.next();
  }

  async complete(_system: string, message: string): Promise<Completion> {
    this.completions.push(message);
    const text = this.answers.shift();
    if (text === undefined) throw new Error("no scripted answer left");
    return { text, usage: { input: this.usagePerTurn, cachedInput: 0, cacheWrite: 0, output: 50 } };
  }

  private next(): ProviderTurn {
    const step = this.script[this.index];
    this.index += 1;
    if (!step) return { toolCalls: [], text: "Done.", stop: "end", usage: { input: this.usagePerTurn, cachedInput: 0, cacheWrite: 0, output: 50 } };
    const calls = typeof step.calls === "function" ? step.calls(this.results[this.results.length - 1] ?? []) : step.calls;
    return {
      toolCalls: calls.map((call, i) => ({ id: `call-${this.index}-${i}`, name: call.name, input: call.input })),
      text: "",
      stop: "tool_use",
      usage: { input: this.usagePerTurn, cachedInput: 0, cacheWrite: 0, output: 50 },
    };
  }

  resultData(turn: number, call: number): Record<string, unknown> {
    return JSON.parse(this.results[turn]![call]!.content) as Record<string, unknown>;
  }
}
