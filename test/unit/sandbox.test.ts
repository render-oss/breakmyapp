import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractTar, packTar, validateTarEntries } from "../../src/sandbox/archive.js";
import { CLI_TOKEN_REFRESH_MARGIN_MS, parseExpiresAtMs, parseRenderCliYaml, resolveRenderAuth } from "../../src/sandbox/auth.js";
import { buildAgentChangeScripts, buildFixWorkerEnv, buildShallowBundleInitCommands, parseVerifiedSandboxResult, runSandboxHeadlessFixes, validateSandboxFixPreflight } from "../../src/sandbox/fix.js";
import {
  buildWorkerSandboxEnv,
  computeSandboxTimeoutSeconds,
  envSnapshotName,
  runSandboxTest,
  sandboxRunName,
  sanitizeRenderName,
  validateSandboxTestPreflight,
  type SandboxClientLike,
} from "../../src/sandbox/render.js";
import { NO_LIMIT } from "../../src/core/scope.js";
import type { Output } from "../../src/core/output.js";
import type { Finding, TestConfig } from "../../src/core/types.js";
import { fixContext } from "../../src/fix/prompt.js";
import { buildFindingsFile, writeFindingsFile } from "../../src/report/json.js";
import { makeRunId, VERSION } from "../../src/core/recorder.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function silentOutput(): Output {
  return {
    header: () => undefined,
    page: () => undefined,
    finding: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    done: () => undefined,
    summary: () => undefined,
    elapsed: () => "0:00",
  };
}

function sampleFinding(id: string): Finding {
  return {
    id,
    title: `Sample bug ${id}`,
    category: "javascript-error",
    severity: "high",
    confidence: "high",
    status: "confirmed",
    url: "http://127.0.0.1:4399/",
    route: "/",
    browser: "chromium",
    viewport: "desktop",
    description: "Page throws an error.",
    expected: "No error.",
    actual: "TypeError thrown.",
    steps: [{ kind: "navigate", url: "http://127.0.0.1:4399/", description: "/" }],
    evidence: { console: [], network: [], summary: "TypeError" },
    timestamp: new Date().toISOString(),
    reproduction: { attempted: true, succeeded: true, note: "Reproduced in a fresh browser context." },
    assertion: { kind: "console_error", value: "TypeError" },
    signature: `js:load:/:${id}`,
  };
}

function sampleConfig(overrides: Partial<TestConfig> = {}): TestConfig {
  return {
    targetUrl: "https://preview.example.com/",
    origin: "https://preview.example.com",
    maxPages: 10,
    maxActions: 20,
    maxDepth: 3,
    timeoutMs: 120_000,
    viewport: "desktop",
    outDir: makeTempDir("bma-out-"),
    headed: false,
    allowWrites: false,
    allowDeletes: false,
    runId: makeRunId(),
    runTag: "bma-test01",
    verbose: false,
    json: false,
    footer: true,
    ignore: [],
    unlimited: false,
    a11y: false,
    browser: "chromium",
    ...overrides,
  };
}

describe("resolveRenderAuth", () => {
  it("prefers RENDER_API_KEY and RENDER_WORKSPACE_ID over cli.yaml", () => {
    const cfgDir = makeTempDir("bma-render-cfg-");
    writeFileSync(path.join(cfgDir, "cli.yaml"), "workspace: tea-cli\napi:\n  key: rnd_cli_secret\n");
    const auth = resolveRenderAuth({
      env: {
        RENDER_API_KEY: "rnd_env_secret",
        RENDER_WORKSPACE_ID: "tea-env",
        RENDER_CLI_CONFIG_DIR: cfgDir,
      },
    });
    expect(auth).toEqual({ token: "rnd_env_secret", ownerId: "tea-env", source: "env" });
  });

  it("rejects RENDER_API_KEY without RENDER_WORKSPACE_ID and never leaks the token", () => {
    const secret = "rnd_never_leak_this_value";
    let caught = "";
    try {
      resolveRenderAuth({ env: { RENDER_API_KEY: secret } });
    } catch (error) {
      caught = error instanceof Error ? error.message : String(error);
    }
    expect(caught).toContain("RENDER_WORKSPACE_ID");
    expect(caught).not.toContain(secret);
  });

  it("parses quoted values and comments in cli.yaml", () => {
    const parsed = parseRenderCliYaml([
      "# Render CLI config",
      'workspace: "tea-quoted-ws"',
      "api:",
      "  key: 'rnd_single_quoted'",
      "  expires_at: 1893456000 # year 2030",
      "other:",
      "  key: ignored",
    ].join("\n"));
    expect(parsed).toEqual({
      workspace: "tea-quoted-ws",
      apiKey: "rnd_single_quoted",
      expiresAt: "1893456000",
    });
    expect(parseExpiresAtMs(parsed.expiresAt)).toBe(1893456000 * 1000);
  });

  it("refreshes expiring cli.yaml token once and fails if still expired", () => {
    const cfgDir = makeTempDir("bma-render-exp-");
    const now = 1_800_000_000_000;
    const expiringSec = Math.floor((now + CLI_TOKEN_REFRESH_MARGIN_MS - 10_000) / 1000);
    writeFileSync(
      path.join(cfgDir, "cli.yaml"),
      `workspace: tea-ws1\napi:\n  key: rnd_old\n  expires_at: ${expiringSec}\n`,
    );
    let refreshed = 0;
    const auth = resolveRenderAuth({
      env: { RENDER_CLI_CONFIG_DIR: cfgDir },
      nowMs: () => now,
      runCliRefresh: () => {
        refreshed += 1;
        const freshSec = Math.floor((now + 3_600_000) / 1000);
        writeFileSync(
          path.join(cfgDir, "cli.yaml"),
          `workspace: tea-ws1\napi:\n  key: rnd_fresh\n  expires_at: ${freshSec}\n`,
        );
      },
    });
    expect(refreshed).toBe(1);
    expect(auth).toEqual({ token: "rnd_fresh", ownerId: "tea-ws1", source: "cli" });

    // Expired even after refresh fails loudly.
    const expiredSec = Math.floor((now - 60_000) / 1000);
    writeFileSync(
      path.join(cfgDir, "cli.yaml"),
      `workspace: tea-ws1\napi:\n  key: rnd_stale\n  expires_at: ${expiredSec}\n`,
    );
    expect(() =>
      resolveRenderAuth({
        env: { RENDER_CLI_CONFIG_DIR: cfgDir },
        nowMs: () => now,
        runCliRefresh: () => undefined,
      }),
    ).toThrow("expired");
  });

  it("fails cleanly when neither env nor cli.yaml exists", () => {
    const cfgDir = makeTempDir("bma-render-none-");
    expect(() => resolveRenderAuth({ env: { RENDER_CLI_CONFIG_DIR: cfgDir } })).toThrow("render login");
  });
});

describe("archive safety", () => {
  it("packs and extracts regular files and directories round-trip", () => {
    const src = makeTempDir("bma-tar-src-");
    const dst = makeTempDir("bma-tar-dst-");
    const work = makeTempDir("bma-tar-work-");
    mkdirSync(path.join(src, "nested"), { recursive: true });
    writeFileSync(path.join(src, "nested", "hello.txt"), "world");
    const tarFile = path.join(work, "out.tar");
    packTar(src, tarFile);
    extractTar(tarFile, dst);
    expect(readFileSync(path.join(dst, "nested", "hello.txt"), "utf8")).toBe("world");
  });

  it("rejects traversal paths, absolute paths, symlinks, and hardlinks before extraction", () => {
    const dst = makeTempDir("bma-tar-safe-");
    expect(() =>
      validateTarEntries("-rw-r--r-- 0/0 5 2026-01-01 00:00 ../escape.txt\n", "../escape.txt\n", dst),
    ).toThrow("unsafe archive path");
    expect(() =>
      validateTarEntries("-rw-r--r-- 0/0 5 2026-01-01 00:00 /etc/passwd\n", "/etc/passwd\n", dst),
    ).toThrow("unsafe archive path");
    expect(() =>
      validateTarEntries("lrwxrwxrwx 0/0 0 2026-01-01 00:00 link -> /etc/passwd\n", "link\n", dst),
    ).toThrow("unsupported file type");
    expect(() =>
      validateTarEntries("hrw-r--r-- 0/0 0 2026-01-01 00:00 hard -> other\n", "hard\n", dst),
    ).toThrow("unsupported file type");
  });
});

describe("sandbox naming, env isolation, and preflight", () => {
  it("sanitizes Render sandbox and snapshot names with unique per-invocation nonces", () => {
    expect(sanitizeRenderName("snp-abc", "snp-").startsWith("snp-")).toBe(false);
    expect(sanitizeRenderName("sbx-abc", "sbx-").startsWith("sbx-")).toBe(false);
    expect(envSnapshotName("0.6.10", "webkit")).toBe("bma-env-0-6-10-webkit");
    const first = sandboxRunName("test", "2027-01-01_00-00-00");
    const second = sandboxRunName("test", "2027-01-01_00-00-00");
    expect(first.length).toBeLessThanOrEqual(64);
    expect(first).not.toBe(second);
    expect(computeSandboxTimeoutSeconds(NO_LIMIT)).toBe(86_400);
    expect(computeSandboxTimeoutSeconds(300_000, false)).toBe(900);
    expect(computeSandboxTimeoutSeconds(300_000, true)).toBe(3900);
  });

  it("never forwards RENDER_API_KEY or unrelated secrets into worker sandbox env", () => {
    const hostEnv: NodeJS.ProcessEnv = {
      RENDER_API_KEY: "rnd_host_only",
      RENDER_WORKSPACE_ID: "tea-host-only",
      GITHUB_TOKEN: "ghp_host_only",
      ANTHROPIC_API_KEY: "sk-ant-test",
      OPENAI_API_KEY: "sk-openai-test",
    };
    const noneEnv = buildWorkerSandboxEnv(undefined, hostEnv, false);
    expect(noneEnv.RENDER_API_KEY).toBeUndefined();
    expect(noneEnv.GITHUB_TOKEN).toBeUndefined();
    expect(noneEnv.ANTHROPIC_API_KEY).toBeUndefined();
    expect(noneEnv.OPENAI_API_KEY).toBeUndefined();

    const anthropicEnv = buildWorkerSandboxEnv("anthropic", hostEnv, false);
    expect(anthropicEnv.ANTHROPIC_API_KEY).toBe("sk-ant-test");
    expect(anthropicEnv.OPENAI_API_KEY).toBeUndefined();
    expect(anthropicEnv.RENDER_API_KEY).toBeUndefined();

    const fixEnv = buildFixWorkerEnv("codex", hostEnv);
    expect(fixEnv.OPENAI_API_KEY).toBe("sk-openai-test");
    expect(fixEnv.CODEX_API_KEY).toBe("sk-openai-test");
    expect(fixEnv.ANTHROPIC_API_KEY).toBeUndefined();
    expect(fixEnv.RENDER_API_KEY).toBeUndefined();
    expect(fixEnv.GITHUB_TOKEN).toBeUndefined();
  });

  it("rejects localhost targets, --headed, and OIDC-only AI on test preflight", () => {
    expect(validateSandboxTestPreflight({ targetUrl: "http://127.0.0.1:3000", headed: false }, undefined, {})).toContain("localhost");
    expect(validateSandboxTestPreflight({ targetUrl: "https://preview.example.com", headed: true }, undefined, {})).toContain("--headed");
    expect(
      validateSandboxTestPreflight(
        { targetUrl: "https://preview.example.com", headed: false },
        "anthropic",
        {
          ANTHROPIC_FEDERATION_RULE_ID: "rule-1",
          ANTHROPIC_ORGANIZATION_ID: "org-1",
          ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.local",
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "tok",
        },
      ),
    ).toContain("OIDC");
    expect(validateSandboxTestPreflight({ targetUrl: "https://preview.example.com", headed: false }, undefined, {})).toBeUndefined();
  });

  it("rejects fix preflight when --start is missing, --url is remote, or agent key is missing", () => {
    expect(
      validateSandboxFixPreflight({ agent: "claude", verifyUrl: "http://localhost:3000", hasCustomCommand: false, env: { ANTHROPIC_API_KEY: "k" } }),
    ).toContain("--start");
    expect(
      validateSandboxFixPreflight({ agent: "claude", verifyUrl: "https://preview.example.com", hasCustomCommand: false, env: { ANTHROPIC_API_KEY: "k" } }),
    ).toContain("--start");
    expect(
      validateSandboxFixPreflight({ agent: "claude", verifyUrl: "https://preview.example.com", start: "npm start", hasCustomCommand: false, env: { ANTHROPIC_API_KEY: "k" } }),
    ).toContain("local origin");
    expect(
      validateSandboxFixPreflight({ agent: "claude", verifyUrl: "http://localhost:3000", start: "npm start", hasCustomCommand: false, env: {} }),
    ).toContain("ANTHROPIC_API_KEY");
    expect(
      validateSandboxFixPreflight({ agent: "codex", verifyUrl: "http://localhost:3000", start: "npm start", hasCustomCommand: false, env: {} }),
    ).toContain("OPENAI_API_KEY");
    expect(
      validateSandboxFixPreflight({ agent: "agy", verifyUrl: "http://localhost:3000", start: "npm start", hasCustomCommand: false, env: {} }),
    ).toContain("Antigravity CLI");
  });

  it("rejects contradictory or incomplete verify results", () => {
    // Process exited 2, JSON claims 0 -> rejected.
    const mismatch = parseVerifiedSandboxResult(
      "BMA-0001",
      JSON.stringify({ id: "BMA-0001", exitCode: 0, status: "fixed", message: "Fixed" }),
      2,
      "",
    );
    expect(mismatch.exitCode).toBe(2);
    expect(mismatch.status).toBe("steps_failed");

    // Process exited 0, JSON missing -> rejected.
    const missing = parseVerifiedSandboxResult("BMA-0001", "", 0, "");
    expect(missing.exitCode).toBe(2);
    expect(missing.status).toBe("steps_failed");

    // Wrong finding ID -> rejected.
    const wrongId = parseVerifiedSandboxResult(
      "BMA-0001",
      JSON.stringify({ id: "BMA-0002", exitCode: 0, status: "fixed", message: "Fixed" }),
      0,
      "",
    );
    expect(wrongId.exitCode).toBe(2);

    // Matching exit 0 + fixed + finding ID -> accepted.
    const ok = parseVerifiedSandboxResult(
      "BMA-0001",
      JSON.stringify({ id: "BMA-0001", exitCode: 0, status: "fixed", message: "Fixed" }),
      0,
      "",
    );
    expect(ok).toEqual({ status: "fixed", exitCode: 0, message: "Fixed", screenshot: undefined });
  });
});

describe("runSandboxTest orchestration", () => {
  it("reuses warm snapshot, downloads artifacts, rewrites host projectDir, and always terminates sandbox", async () => {
    const projectDir = makeTempDir("bma-proj-");
    const remoteOut = makeTempDir("bma-remote-out-");
    const work = makeTempDir("bma-remote-tar-");
    const config = sampleConfig();
    const runId = config.runId!;

    const finding = sampleFinding("BMA-0001");
    const remoteRunDir = path.join(remoteOut, runId);
    mkdirSync(remoteRunDir, { recursive: true });
    const file = buildFindingsFile(
      {
        schemaVersion: 1,
        version: VERSION,
        runId,
        target: config.targetUrl,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 1200,
        pages: 2,
        interactions: 4,
        viewports: ["desktop"],
        limits: { maxPages: 10, maxActions: 20, maxDepth: 3, timeoutMs: 120_000 },
        counts: { confirmed: 1, critical: 0, high: 1, medium: 0, low: 0, informational: 0, suspected: 0, accessibility: 0, ignored: 0 },
        score: { value: 88, pages: 2, interactions: 4 },
        timeToFirstFindingMs: 500,
        projectDir: "/root",
      },
      [finding],
      [],
      [],
    );
    writeFindingsFile(remoteRunDir, file);
    const runTar = path.join(work, "run.tar");
    packTar(remoteRunDir, runTar);
    const tarBytes = readFileSync(runTar);

    const createdInputs: Array<Record<string, unknown>> = [];
    const terminated: string[] = [];
    const client: SandboxClientLike = {
      listGroups: async () => [{ sandboxGroup: { id: "sbg-default", name: "default", isDefault: true, concurrencyLimit: 100 } }],
      createGroup: async () => {
        throw new Error("should not create group");
      },
      create: async (input) => {
        createdInputs.push((input ?? {}) as Record<string, unknown>);
        return { id: "sbx-worker-1", status: "running", sandboxGroupId: "sbg-default" };
      },
      list: async () => [],
      terminate: async (id) => {
        terminated.push(id);
      },
      upload: async () => undefined,
      download: async () => ({ data: tarBytes, size: tarBytes.length }),
      copyTo: async () => undefined,
      copyFrom: async () => ({ localPath: "", size: 0 }),
      exec: () => {
        async function* events() {
          yield { type: "exit" as const, exit_code: 0 };
        }
        return Object.assign(Promise.resolve(events()), {
          result: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
        });
      },
      snapshots: {
        list: async () => [
          {
            cursor: "c1",
            snapshot: {
              id: "snp-warm-1",
              name: envSnapshotName(VERSION, "chromium"),
              status: "available",
              sandboxGroupId: "sbg-default",
            },
          },
        ],
        create: async () => {
          throw new Error("should reuse warm snapshot");
        },
        delete: async () => undefined,
      },
      images: {
        list: async () => [],
      },
    };

    const result = await runSandboxTest({
      config,
      projectDir,
      output: silentOutput(),
      auth: { token: "rnd_test", ownerId: "tea-test", source: "env" },
      client,
      env: { RENDER_API_KEY: "rnd_must_not_leak" },
    });

    expect(createdInputs).toHaveLength(1);
    expect(createdInputs[0]?.snapshotId).toBe("snp-warm-1");
    expect((createdInputs[0]?.env as Record<string, string>).RENDER_API_KEY).toBeUndefined();
    expect(terminated).toEqual(["sbx-worker-1"]);
    expect(result.summary.projectDir).toBe(projectDir);
    expect(existsSync(path.join(result.dir, "index.html"))).toBe(true);
    expect(existsSync(path.join(result.dir, "fixes", "BMA-0001.md"))).toBe(true);
    const saved = JSON.parse(readFileSync(path.join(result.dir, "findings.json"), "utf8")) as { summary: { projectDir: string } };
    expect(saved.summary.projectDir).toBe(projectDir);
  });

  it("propagates nonzero worker exit even when partial findings.json exists and preserves partial artifacts", async () => {
    const projectDir = makeTempDir("bma-proj-fail-");
    const remoteOut = makeTempDir("bma-remote-fail-");
    const work = makeTempDir("bma-remote-fail-tar-");
    const config = sampleConfig();
    const runId = config.runId!;

    const remoteRunDir = path.join(remoteOut, runId);
    mkdirSync(remoteRunDir, { recursive: true });
    writeFileSync(path.join(remoteRunDir, "findings.json"), '{"partial":true}');
    writeFileSync(path.join(remoteRunDir, "writes.json"), '{"writes":[{"id":"1"}]}');
    const runTar = path.join(work, "run.tar");
    packTar(remoteRunDir, runTar);
    const tarBytes = readFileSync(runTar);

    const client: SandboxClientLike = {
      listGroups: async () => [{ sandboxGroup: { id: "sbg-default", name: "default", isDefault: true, concurrencyLimit: 100 } }],
      createGroup: async () => {
        throw new Error("unexpected");
      },
      create: async () => ({ id: "sbx-fail-1", status: "running", sandboxGroupId: "sbg-default" }),
      list: async () => [],
      terminate: async () => undefined,
      upload: async () => undefined,
      download: async () => ({ data: tarBytes, size: tarBytes.length }),
      copyTo: async () => undefined,
      copyFrom: async () => ({ localPath: "", size: 0 }),
      exec: () => {
        async function* events() {
          yield { type: "output" as const, stream: "stderr" as const, data: "worker crashed\n" };
          yield { type: "exit" as const, exit_code: 2 };
        }
        return Object.assign(Promise.resolve(events()), {
          result: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
        });
      },
      snapshots: {
        list: async () => [
          {
            cursor: "c1",
            snapshot: {
              id: "snp-warm-1",
              name: envSnapshotName(VERSION, "chromium"),
              status: "available",
              sandboxGroupId: "sbg-default",
            },
          },
        ],
        create: async () => {
          throw new Error("unexpected");
        },
        delete: async () => undefined,
      },
      images: { list: async () => [] },
    };

    await expect(
      runSandboxTest({
        config,
        projectDir,
        output: silentOutput(),
        auth: { token: "rnd_test", ownerId: "tea-test", source: "env" },
        client,
      }),
    ).rejects.toThrow("exit 2");

    // Partial writes.json and findings.json were preserved on host for teardown and diagnosis.
    expect(existsSync(path.join(config.outDir, runId, "writes.json"))).toBe(true);
    expect(existsSync(path.join(config.outDir, runId, "findings.json"))).toBe(true);
  });

  it("creates localRunDir before writes.json fallback copyFrom and warns if copyFrom fails", async () => {
    const projectDir = makeTempDir("bma-proj-writes-");
    const config = sampleConfig();
    const runId = config.runId!;
    const warnings: string[] = [];
    const output: Output = {
      ...silentOutput(),
      warn: (text) => warnings.push(text),
    };

    const copiedPaths: string[] = [];
    const makeClient = (failCopyFrom: boolean): SandboxClientLike => ({
      listGroups: async () => [{ sandboxGroup: { id: "sbg-default", name: "default", isDefault: true, concurrencyLimit: 100 } }],
      createGroup: async () => {
        throw new Error("unexpected");
      },
      create: async () => ({ id: "sbx-writes-1", status: "running", sandboxGroupId: "sbg-default" }),
      list: async () => [],
      terminate: async () => undefined,
      upload: async () => undefined,
      download: async () => {
        throw new Error("archive stream failed");
      },
      copyTo: async () => undefined,
      copyFrom: async (_id, { localPath }) => {
        if (!existsSync(path.dirname(localPath))) {
          throw new Error(`ENOENT: no such file or directory, open '${localPath}'`);
        }
        if (failCopyFrom) throw new Error("copyFrom transport error");
        writeFileSync(localPath, '{"writes":[{"id":"w1"}]}');
        copiedPaths.push(localPath);
        return { localPath, size: 24 };
      },
      exec: () => {
        async function* events() {
          yield { type: "exit" as const, exit_code: 2 };
        }
        return Object.assign(Promise.resolve(events()), {
          result: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
        });
      },
      snapshots: {
        list: async () => [
          {
            cursor: "c1",
            snapshot: {
              id: "snp-warm-1",
              name: envSnapshotName(VERSION, "chromium"),
              status: "available",
              sandboxGroupId: "sbg-default",
            },
          },
        ],
        create: async () => {
          throw new Error("unexpected");
        },
        delete: async () => undefined,
      },
      images: { list: async () => [] },
    });

    await expect(
      runSandboxTest({
        config,
        projectDir,
        output,
        auth: { token: "rnd_test", ownerId: "tea-test", source: "env" },
        client: makeClient(false),
      }),
    ).rejects.toThrow("exit 2");

    const expectedWritesPath = path.join(config.outDir, runId, "writes.json");
    expect(copiedPaths).toEqual([expectedWritesPath]);
    expect(existsSync(expectedWritesPath)).toBe(true);

    const configFailCopy = sampleConfig();
    warnings.length = 0;
    await expect(
      runSandboxTest({
        config: configFailCopy,
        projectDir,
        output,
        auth: { token: "rnd_test", ownerId: "tea-test", source: "env" },
        client: makeClient(true),
      }),
    ).rejects.toThrow("exit 2");
    expect(warnings.some((line) => line.includes("Could not recover writes.json"))).toBe(true);
  });
});

describe("runSandboxHeadlessFixes orchestration", () => {
  it("imports verified branches via git bundle without modifying a dirty local working tree and cleans up temp snapshot", async () => {
    const repoDir = makeTempDir("bma-fix-repo-");
    const runRoot = makeTempDir("bma-fix-runs-");
    const runId = "2027-01-01_00-00-00";
    const runDir = path.join(runRoot, runId);
    mkdirSync(runDir, { recursive: true });

    const git = (args: string[], cwd = repoDir) =>
      execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

    git(["init", "-b", "main"]);
    git(["config", "user.name", "Tester"]);
    git(["config", "user.email", "tester@example.com"]);
    writeFileSync(path.join(repoDir, "app.txt"), "broken\n");
    git(["add", "app.txt"]);
    git(["commit", "-m", "initial"]);
    const headSha = git(["rev-parse", "HEAD"]);

    // Dirty local working tree change must remain completely untouched.
    writeFileSync(path.join(repoDir, "app.txt"), "my uncommitted local edit\n");

    const f1 = sampleFinding("BMA-0001");
    const f2 = sampleFinding("BMA-0002");

    // Pre-build realistic incremental git bundles on top of headSha to simulate two parallel worker sandboxes.
    const bundles = new Map<string, string>();
    for (const [id, content] of [["BMA-0001", "fixed 1\n"], ["BMA-0002", "fixed 2\n"]] as const) {
      const cloneDir = makeTempDir(`bma-clone-${id}-`);
      execFileSync("git", ["clone", "--quiet", repoDir, cloneDir]);
      git(["config", "user.name", "BreakMyApp"], cloneDir);
      git(["config", "user.email", "noreply@breakmyapp.ai"], cloneDir);
      const branch = `breakmyapp/fix-${id.toLowerCase()}`;
      git(["checkout", "-b", branch], cloneDir);
      writeFileSync(path.join(cloneDir, "app.txt"), content);
      git(["add", "app.txt"], cloneDir);
      git(["commit", "-m", `Fix ${id}`], cloneDir);
      const bundlePath = path.join(makeTempDir(`bma-bndl-${id}-`), "fix.bundle");
      git(["bundle", "create", bundlePath, `${headSha}..${branch}`], cloneDir);
      bundles.set(id, bundlePath);
    }

    const sandboxFindingById = new Map<string, string>();
    const terminated: string[] = [];
    const deletedSnapshots: string[] = [];
    const setupEnvs: Array<Record<string, string>> = [];
    const setupCopiedPaths: string[] = [];
    const setupUploads: string[] = [];
    let setupId = "";
    let counter = 0;

    const client: SandboxClientLike = {
      listGroups: async () => [{ sandboxGroup: { id: "sbg-default", name: "default", isDefault: true, concurrencyLimit: 10 } }],
      createGroup: async () => {
        throw new Error("unexpected createGroup");
      },
      create: async (input) => {
        counter += 1;
        const id = `sbx-${counter}`;
        if (input?.name?.includes("fix-setup")) {
          setupId = id;
          setupEnvs.push((input.env ?? {}) as Record<string, string>);
        } else if (input?.name?.includes("bma-0001")) {
          sandboxFindingById.set(id, "BMA-0001");
        } else if (input?.name?.includes("bma-0002")) {
          sandboxFindingById.set(id, "BMA-0002");
        }
        return { id, status: "running", sandboxGroupId: "sbg-default" };
      },
      list: async () => [],
      terminate: async (id) => {
        terminated.push(id);
      },
      upload: async (id, remotePath) => {
        if (id === setupId) setupUploads.push(remotePath);
      },
      download: async (sandboxId, remotePath) => {
        const fid = sandboxFindingById.get(sandboxId);
        if (remotePath === "/work/verify.exit") {
          return { data: Buffer.from(fid === "BMA-0001" ? "0\n" : "1\n"), size: 2 };
        }
        if (remotePath === "/work/verify.json") {
          const payload =
            fid === "BMA-0001"
              ? { id: "BMA-0001", exitCode: 0, status: "fixed", message: "Fixed: check passed." }
              : { id: "BMA-0002", exitCode: 1, status: "broken", message: "Still broken." };
          const buf = Buffer.from(JSON.stringify(payload));
          return { data: buf, size: buf.length };
        }
        return { data: Buffer.from(""), size: 0 };
      },
      copyTo: async (id, { remotePath }) => {
        if (id === setupId) setupCopiedPaths.push(remotePath);
      },
      copyFrom: async (sandboxId, { remotePath, localPath }) => {
        if (remotePath === "/work/agent.log") {
          writeFileSync(localPath, "agent ran\n");
          return { localPath, size: 10 };
        }
        const fid = sandboxFindingById.get(sandboxId)!;
        const bytes = readFileSync(bundles.get(fid)!);
        writeFileSync(localPath, bytes);
        return { localPath, size: bytes.length };
      },
      exec: () => {
        async function* events() {
          yield { type: "exit" as const, exit_code: 0 };
        }
        return Object.assign(Promise.resolve(events()), {
          result: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
        });
      },
      snapshots: {
        list: async () => [
          {
            cursor: "c1",
            snapshot: {
              id: "snp-env-1",
              name: envSnapshotName(VERSION, "chromium"),
              status: "available",
              sandboxGroupId: "sbg-default",
            },
          },
        ],
        create: async ({ name }) => ({
          id: "snp-proj-temp",
          name: name ?? "proj",
          status: "available",
          sandboxGroupId: "sbg-default",
        }),
        delete: async ({ snapshotId }) => {
          deletedSnapshots.push(snapshotId);
        },
      },
      images: {
        list: async () => [],
      },
    };

    const outcomes = await runSandboxHeadlessFixes([f1, f2], fixContext(runDir, runId, repoDir), {
      agent: "claude",
      timeoutMinutes: 5,
      verify: { url: "http://127.0.0.1:4399" },
      start: "node server.mjs",
      remote: "origin",
      targetUrl: "http://127.0.0.1:4399/",
      browser: "chromium",
      env: { ANTHROPIC_API_KEY: "sk-ant-secret", RENDER_API_KEY: "rnd-secret" },
      auth: { token: "rnd-secret", ownerId: "tea-test", source: "env" },
      client,
      log: () => undefined,
    });

    // Project setup snapshot received zero secrets and zero run/auth artifacts.
    expect(setupEnvs).toHaveLength(1);
    expect(setupEnvs[0]?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(setupEnvs[0]?.RENDER_API_KEY).toBeUndefined();
    expect(setupUploads).toEqual([]);
    expect(setupCopiedPaths).toEqual(["/work/base.bundle"]);

    // BMA-0001 verified (local branch created, no remote), BMA-0002 kept as unverified local branch.
    expect(outcomes[0]?.outcome).toEqual({ kind: "pushed", branch: "breakmyapp/fix-bma-0001" });
    expect(outcomes[1]?.outcome.kind).toBe("not_fixed");
    expect(git(["show", "breakmyapp/fix-bma-0001:app.txt"])).toBe("fixed 1");
    expect(git(["show", "breakmyapp/fix-bma-0002:app.txt"])).toBe("fixed 2");

    // Local dirty working tree and checked-out branch stayed untouched.
    expect(git(["symbolic-ref", "--short", "HEAD"])).toBe("main");
    expect(readFileSync(path.join(repoDir, "app.txt"), "utf8")).toBe("my uncommitted local edit\n");

    // Every sandbox terminated and temporary project snapshot deleted.
    expect(terminated).toHaveLength(3);
    expect(deletedSnapshots).toEqual(["snp-proj-temp"]);
  });

  it("unpacks a single-commit shallow bundle from a multi-commit repo and imports the fix bundle back cleanly", () => {
    const hostRepo = makeTempDir("bma-multi-host-");
    const workDir = makeTempDir("bma-multi-work-");
    const sandboxRepo = path.join(workDir, "sandbox-repo");
    const runGit = (args: string[], cwd: string) =>
      execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

    runGit(["init", "-b", "main"], hostRepo);
    runGit(["config", "user.name", "Tester"], hostRepo);
    runGit(["config", "user.email", "tester@example.com"], hostRepo);
    writeFileSync(path.join(hostRepo, "history.txt"), "commit-1\n");
    runGit(["add", "history.txt"], hostRepo);
    runGit(["commit", "--no-gpg-sign", "-m", "commit 1"], hostRepo);
    writeFileSync(path.join(hostRepo, "app.txt"), "commit-2\n");
    runGit(["add", "app.txt"], hostRepo);
    runGit(["commit", "--no-gpg-sign", "-m", "commit 2"], hostRepo);
    writeFileSync(path.join(hostRepo, "app.txt"), "commit-3-broken\n");
    runGit(["add", "app.txt"], hostRepo);
    runGit(["commit", "--no-gpg-sign", "-m", "commit 3"], hostRepo);
    const headSha = runGit(["rev-parse", "HEAD"], hostRepo);

    // Reproduce exact host shallow clone + bundle + sandbox .git/shallow init + return incremental bundle.
    const shallowDir = path.join(workDir, "shallow");
    execFileSync("git", ["clone", "--quiet", "--depth=1", "--no-local", `file://${hostRepo}`, shallowDir]);
    const baseBundle = path.join(workDir, "base.bundle");
    runGit(["bundle", "create", baseBundle, "HEAD"], shallowDir);

    const initCmd = ["set -euo pipefail", ...buildShallowBundleInitCommands(baseBundle, sandboxRepo, "main", headSha)].join("\n");
    execFileSync("bash", ["-c", initCmd], { stdio: ["ignore", "pipe", "pipe"] });

    expect(runGit(["rev-parse", "HEAD"], sandboxRepo)).toBe(headSha);
    runGit(["config", "user.name", "BreakMyApp"], sandboxRepo);
    runGit(["config", "user.email", "noreply@breakmyapp.ai"], sandboxRepo);
    runGit(["checkout", "-b", "breakmyapp/fix-bma-0001"], sandboxRepo);
    writeFileSync(path.join(sandboxRepo, "app.txt"), "commit-3-fixed\n");
    runGit(["add", "app.txt"], sandboxRepo);
    runGit(["commit", "--no-gpg-sign", "-m", "Fix BMA-0001"], sandboxRepo);

    const fixBundle = path.join(workDir, "fix.bundle");
    runGit(["bundle", "create", fixBundle, `${headSha}..breakmyapp/fix-bma-0001`], sandboxRepo);
    runGit(["fetch", "--quiet", fixBundle, "refs/heads/breakmyapp/fix-bma-0001:refs/heads/breakmyapp/fix-bma-0001"], hostRepo);

    expect(runGit(["show", "breakmyapp/fix-bma-0001:app.txt"], hostRepo)).toBe("commit-3-fixed");
    expect(runGit(["rev-parse", "breakmyapp/fix-bma-0001~1"], hostRepo)).toBe(headSha);
  });

  it("tracks pre-agent content hashes so startup files are excluded while agent edits and deletions are staged", () => {
    const repo = makeTempDir("bma-hash-repo-");
    const stateDir = makeTempDir("bma-hash-state-");
    const runGit = (args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

    runGit(["init", "-b", "main"]);
    runGit(["config", "user.name", "Tester"]);
    runGit(["config", "user.email", "tester@example.com"]);
    writeFileSync(path.join(repo, "app.js"), "v1\n");
    writeFileSync(path.join(repo, "obsolete.js"), "remove-me\n");
    runGit(["add", "."]);
    runGit(["commit", "--no-gpg-sign", "-m", "base"]);

    // Simulate startup creating an untracked log AND mutating app.js before the agent runs.
    writeFileSync(path.join(repo, "runtime.log"), "booted\n");
    writeFileSync(path.join(repo, "app.js"), "v1-touched-by-start\n");

    const scripts = buildAgentChangeScripts(stateDir);
    execFileSync(process.execPath, ["-e", scripts.recordBefore], { cwd: repo });

    // Agent edits app.js again (hash changes!), creates fix.js, and deletes obsolete.js; runtime.log stays unchanged.
    writeFileSync(path.join(repo, "app.js"), "v2-fixed-by-agent\n");
    writeFileSync(path.join(repo, "fix.js"), "export const ok = true;\n");
    rmSync(path.join(repo, "obsolete.js"));

    execFileSync(process.execPath, ["-e", scripts.detectChanges], { cwd: repo });
    execFileSync(process.execPath, ["-e", scripts.stageChanges], { cwd: repo });
    runGit(["commit", "--no-gpg-sign", "-m", "agent fix"]);

    const committed = runGit(["diff", "--name-only", "HEAD~1..HEAD"]).split("\n").sort();
    expect(committed).toEqual(["app.js", "fix.js", "obsolete.js"]);
    expect(committed).not.toContain("runtime.log");
  });
});
