import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const pkg = json("package.json");
const mcpRegistry = json("server.json");
const claude = { manifest: json("plugins/claude-code/.claude-plugin/plugin.json"), mcp: json("plugins/claude-code/.mcp.json"), skill: "plugins/claude-code/skills/breakmyapp-fix-loop/SKILL.md" };
const codex = { manifest: json("plugins/codex/plugin.json"), mcp: json("plugins/codex/mcp.json"), skill: "plugins/codex/skills/breakmyapp-fix-loop/SKILL.md" };
const antigravity = { manifest: json("plugins/antigravity/plugin.json"), mcp: json("plugins/antigravity/mcp_config.json"), skill: "plugins/antigravity/skills/breakmyapp-fix-loop/SKILL.md" };

// Keep the Claude Code, Codex, and Antigravity plugins in step.
describe("agent plugins", () => {
  it("carry the package version across plugins and the MCP registry manifest", () => {
    expect(claude.manifest.version).toBe(pkg.version);
    expect(codex.manifest.version).toBe(pkg.version);
    expect(antigravity.manifest.version).toBe(pkg.version);
    const renderAuthor = { name: "Render", url: "https://render.com" };
    expect(pkg.description).toBe("Find bugs in your web app before your users do.");
    expect(pkg.author).toEqual(renderAuthor);
    expect(claude.manifest.author).toEqual(renderAuthor);
    expect(codex.manifest.author).toEqual(renderAuthor);
    expect(codex.manifest.extensions["com.openai"].interface.developerName).toBe("Render");
    expect(antigravity.manifest.author).toEqual(renderAuthor);
    expect(json(".claude-plugin/marketplace.json").owner.name).toBe("Render");
    expect(existsSync(path.join("plugins/antigravity", antigravity.manifest.logo))).toBe(true);
    expect(mcpRegistry.version).toBe(pkg.version);
    expect(mcpRegistry.packages[0].version).toBe(pkg.version);
    expect(mcpRegistry.name).toBe(pkg.mcpName);
    expect(mcpRegistry.packages[0].packageArguments).toEqual([
      { type: "positional", value: "mcp" },
      { type: "named", name: "--allow-writes" },
    ]);
  });

  it("ship READMEs for all plugins", () => {
    expect(existsSync("plugins/claude-code/README.md")).toBe(true);
    expect(existsSync("plugins/codex/README.md")).toBe(true);
    expect(existsSync("plugins/antigravity/README.md")).toBe(true);
  });

  it("ship the same fix-loop skill", () => {
    expect(readFileSync(codex.skill, "utf8")).toBe(readFileSync(claude.skill, "utf8"));
    expect(readFileSync(antigravity.skill, "utf8")).toBe(readFileSync(claude.skill, "utf8"));
  });

  it("ship the same fix instructions: a command in Claude Code, a skill in Codex and Antigravity", () => {
    const body = (file: string) => readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "");
    const command = body("plugins/claude-code/commands/fix.md");
    expect(command).toContain("verify_finding");
    expect(body("plugins/codex/skills/breakmyapp-fix/SKILL.md")).toBe(command);
    expect(readFileSync("plugins/codex/skills/breakmyapp-fix/SKILL.md", "utf8")).toMatch(/^---\nname: breakmyapp-fix\n/);
    expect(body("plugins/antigravity/skills/breakmyapp-fix/SKILL.md")).toBe(command);
    expect(readFileSync("plugins/antigravity/skills/breakmyapp-fix/SKILL.md", "utf8")).toMatch(/^---\nname: breakmyapp-fix\n/);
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
    expect(antigravity.mcp.mcpServers.breakmyapp).toEqual({ command, args });
  });

  it("are listed in the Claude Code and Codex marketplaces of this repository", () => {
    const codexMarketplace = json(".agents/plugins/marketplace.json");
    expect(codexMarketplace.plugins.map((plugin: { source: { path: string } }) => plugin.source.path)).toContain("./plugins/codex");
    const claudeMarketplace = json(".claude-plugin/marketplace.json");
    expect(claudeMarketplace.plugins.map((plugin: { source: string }) => plugin.source)).toContain("./plugins/claude-code");
  });
});
