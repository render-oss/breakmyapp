import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const pkg = json("package.json");
const claude = { manifest: json("plugins/claude-code/.claude-plugin/plugin.json"), mcp: json("plugins/claude-code/.mcp.json"), skill: "plugins/claude-code/skills/breakmyapp-fix-loop/SKILL.md" };
const codex = { manifest: json("plugins/codex/plugin.json"), mcp: json("plugins/codex/mcp.json"), skill: "plugins/codex/skills/breakmyapp-fix-loop/SKILL.md" };

// Every Claude integration has an OpenAI counterpart. These checks keep the two plugins in step.
describe("agent plugins", () => {
  it("carry the package version", () => {
    expect(claude.manifest.version).toBe(pkg.version);
    expect(codex.manifest.version).toBe(pkg.version);
  });

  it("ship the same fix-loop skill", () => {
    expect(readFileSync(codex.skill, "utf8")).toBe(readFileSync(claude.skill, "utf8"));
  });

  it("ship the same fix instructions: a command in Claude Code, a skill in Codex", () => {
    const body = (file: string) => readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
    const command = body("plugins/claude-code/commands/fix.md");
    expect(command).toContain("verify_finding");
    expect(body("plugins/codex/skills/breakmyapp-fix/SKILL.md")).toBe(command);
    expect(readFileSync("plugins/codex/skills/breakmyapp-fix/SKILL.md", "utf8")).toMatch(/^---\nname: breakmyapp-fix\n/);
  });

  it("prove fixes with verify, not a Playwright install", () => {
    for (const file of [claude.skill, "plugins/claude-code/commands/fix.md"]) {
      const text = readFileSync(file, "utf8");
      expect(text, file).toContain("breakmyapp verify");
      expect(text, file).not.toContain("npx playwright test");
    }
  });

  it("start the same MCP server", () => {
    const { command, args } = claude.mcp.mcpServers.breakmyapp;
    expect(codex.mcp.mcpServers.breakmyapp).toEqual({ type: "stdio", command, args });
  });

  it("are listed in the Codex marketplace of this repository", () => {
    const marketplace = json(".agents/plugins/marketplace.json");
    expect(marketplace.plugins.map((plugin: { source: { path: string } }) => plugin.source.path)).toContain("./plugins/codex");
  });
});
