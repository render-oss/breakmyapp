import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { mkdtempSync, existsSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startFixture, type Fixture } from "../helpers/fixture.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): Record<string, unknown> {
  const block = (result.content as Array<{ type: string; text?: string }>).find((item) => item.type === "text");
  return JSON.parse(block?.text ?? "{}") as Record<string, unknown>;
}

describe("MCP server", () => {
  let fixture: Fixture;
  let client: Client;
  let outDir: string;

  beforeAll(async () => {
    fixture = await startFixture("broken", 4414);
    outDir = mkdtempSync(path.join(os.tmpdir(), "bma-mcp-"));
    client = new Client({ name: "scripted-client", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "src", "cli", "index.ts"), "mcp", "--url", fixture.url, "--allow-writes", "--out", outDir],
      stderr: "pipe",
    });
    await client.connect(transport);
  });

  afterAll(async () => {
    await client.close();
    await fixture.stop();
  });

  it("lists the toolbox plus run_test", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    expect(names).toContain("run_test");
    expect(names).toContain("propose_bug");
    expect(names).toContain("request_reproduction");
    expect(names).toContain("get_fix_brief");
    expect(names).toContain("verify_finding");
    expect(names.length).toBe(22);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toEqual(["fix_finding"]);
  });

  it("drives the fix loop: navigate, inspect, interact, and read findings", async () => {
    const nav = textOf(await client.callTool({ name: "navigate_internal", arguments: { path: "/dashboard" } }));
    expect(nav.status).toBe(200);

    const elements = textOf(await client.callTool({ name: "list_interactive_elements", arguments: {} }));
    const selects = elements.selects as Array<{ ref: string; label: string; options: string[] }>;
    expect(selects[0]?.options).toContain("Archived");

    const selected = textOf(await client.callTool({ name: "select_option", arguments: { ref: selects[0]!.ref, option: "Archived" } }));
    expect(selected.console_errors as string[]).toHaveLength(1);
    expect((selected.findings_recorded as string[]).length).toBe(1);

    const findings = textOf(await client.callTool({ name: "get_findings", arguments: {} }));
    const list = findings.findings as Array<{ id: string; status: string; title: string }>;
    expect(list.some((finding) => finding.status === "confirmed" && /Archived/.test(finding.title))).toBe(true);

    const screenshot = await client.callTool({ name: "take_screenshot", arguments: {} });
    expect((screenshot.content as Array<{ type: string }>).some((item) => item.type === "image")).toBe(true);
  });

  it("refuses other origins", async () => {
    const result = await client.callTool({ name: "navigate_internal", arguments: { path: "https://example.com/" } });
    expect(result.isError).toBe(true);
    expect(textOf(result).error).toMatch(/outside the target origin/);

    const otherOrigin = await client.callTool({ name: "run_test", arguments: { url: "http://127.0.0.1:9999" } });
    expect(otherOrigin.isError).toBe(true);
    expect(String(textOf(otherOrigin).error)).toContain("pinned to");
  });

  it("runs the deterministic pass through run_test and writes the report", async () => {
    // A whole run takes longer than the MCP client's default of 60 seconds for one request.
    const run = textOf(await client.callTool({ name: "run_test", arguments: { max_pages: 4 } }, undefined, { timeout: 170_000 }));
    const summary = run.summary as { pages: number; stoppedEarly?: string; checks?: Array<{ id: string; ran: string[]; skipped: Array<{ reason: string }> }> };
    expect(summary.pages).toBeGreaterThanOrEqual(3);
    // max_pages 4 stops the crawl: a check it never reached says so, not that the pages had nothing for it.
    expect(summary.stoppedEarly).toMatch(/^reached the limit of /);
    const apostrophe = summary.checks?.find((check) => check.id === "apostrophe-email");
    expect(apostrophe?.skipped.map((skip) => skip.reason).join("\n")).toMatch(/the run stopped/);
    const paths = run.paths as { report: string; findings: string };
    expect(existsSync(paths.findings)).toBe(true);
    expect(existsSync(paths.report)).toBe(true);
  }, 180_000);

  it("hands a finding to the agent and verifies it with the saved check", async () => {
    const findings = textOf(await client.callTool({ name: "get_findings", arguments: {} })).findings as Array<{ id: string; status: string; title: string }>;
    const archived = findings.find((finding) => finding.status === "confirmed" && /Archived/.test(finding.title))!;

    const brief = await client.callTool({ name: "get_fix_brief", arguments: { finding_id: archived.id } });
    const meta = textOf(brief);
    expect(existsSync(String(meta.brief_path))).toBe(true);
    expect(String(meta.prompt).split("\n")).toHaveLength(2);
    const markdown = (brief.content as Array<{ type: string; text?: string }>)[1]?.text ?? "";
    expect(markdown).toContain('"kind": "no_page_error"');

    const verdict = textOf(await client.callTool({ name: "verify_finding", arguments: { finding_id: archived.id } }));
    expect(verdict.status).toBe("broken");
    expect(verdict.exit_code).toBe(1);

    const prompt = await client.getPrompt({ name: "fix_finding", arguments: { finding_id: archived.id } });
    const message = prompt.messages[0]!.content as { type: string; text: string };
    expect(message.text).toContain(`Fix BreakMyApp finding ${archived.id}`);
  }, 120_000);

  it("checks reachability before run_test, emits progress, and starts a fresh run when run_test is called again after a fix", async () => {
    let broken = true;
    const app = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        broken
          ? '<!doctype html><html><head><title>App</title></head><body><h1>Home</h1><script>throw new Error("boom on home");</script></body></html>'
          : "<!doctype html><html><head><title>App</title></head><body><h1>Home</h1><p>Clean</p></body></html>",
      );
    });
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    const appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

    const loopOut = mkdtempSync(path.join(os.tmpdir(), "bma-mcp-loop-"));
    const loopClient = new Client({ name: "fix-loop-client", version: "1.0.0" });
    const loopTransport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "src", "cli", "index.ts"), "mcp", "--allow-writes", "--out", loopOut],
      stderr: "pipe",
    });
    await loopClient.connect(loopTransport);

    try {
      // Closed port: fails cleanly without opening or wedging a run.
      const closedServer = createServer();
      await new Promise<void>((resolve) => closedServer.listen(0, "127.0.0.1", resolve));
      const closedPort = (closedServer.address() as AddressInfo).port;
      await new Promise<void>((resolve) => closedServer.close(() => resolve()));

      const down = await loopClient.callTool({ name: "run_test", arguments: { url: `http://127.0.0.1:${closedPort}` } });
      expect(down.isError).toBe(true);
      expect(String(textOf(down).error)).toContain("Cannot reach");

      const progressEvents: number[] = [];
      const first = textOf(
        await loopClient.callTool(
          { name: "run_test", arguments: { url: appUrl, max_pages: 2 } },
          undefined,
          {
            timeout: 120_000,
            onprogress: (progress) => progressEvents.push(progress.progress),
          },
        ),
      );
      expect(progressEvents.length).toBeGreaterThan(0);
      const firstSummary = first.summary as { runId: string };
      const firstFindings = first.findings as Array<{ id: string; status: string }>;
      expect(firstFindings.filter((item) => item.status === "confirmed")).toHaveLength(1);
      const findingId = firstFindings[0]!.id;
      expect(existsSync(path.join(loopOut, firstSummary.runId, "fixes", `${findingId}.md`))).toBe(true);
      expect(existsSync(path.join(loopOut, firstSummary.runId, "tests", `${findingId}.spec.ts`))).toBe(true);

      // Fix the app and rerun run_test in the same MCP session with baseline pointing at the first run.
      broken = false;
      const second = textOf(
        await loopClient.callTool(
          { name: "run_test", arguments: { url: appUrl, max_pages: 2, baseline: firstSummary.runId } },
          undefined,
          { timeout: 120_000 },
        ),
      );
      const secondSummary = second.summary as { runId: string };
      expect(secondSummary.runId).not.toBe(firstSummary.runId);
      expect(second.findings).toEqual([]);
      const baseline = second.baseline as { fixed: Array<{ id: string }> };
      expect(baseline.fixed.map((entry) => entry.id)).toEqual([findingId]);
    } finally {
      await loopClient.close();
      await new Promise<void>((resolve) => app.close(() => resolve()));
    }
  }, 180_000);
});
