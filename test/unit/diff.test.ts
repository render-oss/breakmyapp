import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { classifyChangedRoute, resolveGitDiff, routesFromChangedFiles } from "../../src/explorer/diff.js";
import { isAuthRoute, priorityOf } from "../../src/explorer/priority.js";
import { initialMessage, unvisitedPages } from "../../src/agent/loop.js";
import type { PageRecord, TestConfig } from "../../src/core/types.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("routesFromChangedFiles", () => {
  it("maps Next.js App Router, Pages Router, SvelteKit, Remix, views, static HTML, and monorepo files without regexes", () => {
    const routes = routesFromChangedFiles([
      "app/(marketing)/pricing/page.tsx",
      "app/dashboard/@modal/(.)photo/[id]/page.tsx",
      "app/projects/[id]/page.tsx",
      "app/docs/[...slug]/page.tsx",
      "app/guides/[[...slug]]/page.tsx",
      "app/settings/layout.tsx",
      "app/layout.tsx",
      "app/api/billing/invoices/route.ts",
      "pages/billing/index.tsx",
      "pages/_app.tsx",
      "pages/api/tasks/[id].ts",
      "src/routes/(app)/workspace/[id]/+page.svelte",
      "src/routes/admin/+layout.svelte",
      "src/routes/api/reports/+server.ts",
      "app/routes/_app.teams.$id.members.tsx",
      "app/routes/_index.tsx",
      "apps/web/src/app/invoices/page.tsx",
      "views/orders/index.ejs",
      "views/partials/_header.ejs",
      "public/changelog.html",
      // Noise and non-route files are ignored.
      "app/billing/page.test.tsx",
      "src/components/Button.tsx",
      "README.md",
      "package-lock.json",
    ]);

    expect(routes.map((route) => ({ pattern: route.pattern, prefix: route.prefix }))).toEqual([
      { pattern: "/pricing", prefix: false },
      { pattern: "/dashboard/photo/:id", prefix: false },
      { pattern: "/projects/:id", prefix: false },
      { pattern: "/docs/*", prefix: false },
      { pattern: "/guides/*", prefix: false },
      { pattern: "/settings/*", prefix: true },
      { pattern: "/", prefix: false },
      { pattern: "/billing/invoices", prefix: false },
      { pattern: "/billing", prefix: false },
      { pattern: "/tasks/:id", prefix: false },
      { pattern: "/workspace/:id", prefix: false },
      { pattern: "/admin/*", prefix: true },
      { pattern: "/reports", prefix: false },
      { pattern: "/teams/:id/members", prefix: false },
      { pattern: "/invoices", prefix: false },
      { pattern: "/orders", prefix: false },
      { pattern: "/changelog", prefix: false },
    ]);
  });
});

describe("classifyChangedRoute and priorityOf", () => {
  it("matches exact routes, dynamic slugs, catch-all routes, layout prefixes, hash routes, and strict ancestors", () => {
    const routes = routesFromChangedFiles([
      "app/settings/billing/page.tsx",
      "app/projects/[slug]/page.tsx",
      "app/docs/[...slug]/page.tsx",
      "app/guides/[[...slug]]/page.tsx",
      "src/routes/[...path]/edit/+page.svelte",
      "app/admin/layout.tsx",
      "app/layout.tsx",
    ]);

    expect(classifyChangedRoute("http://app.test/settings/billing", routes)).toBe("exact");
    expect(classifyChangedRoute("http://app.test/settings", routes)).toBe("ancestor");
    expect(classifyChangedRoute("http://app.test/#/settings/billing", routes)).toBe("exact");
    expect(classifyChangedRoute("http://app.test/app#/settings/billing", routes)).toBe("exact");
    expect(classifyChangedRoute("http://app.test/projects/alpha-launch", routes)).toBe("exact");
    expect(classifyChangedRoute("http://app.test/projects/42", routes)).toBe("exact");
    expect(classifyChangedRoute("http://app.test/docs/getting-started/install", routes)).toBe("exact");
    expect(classifyChangedRoute("http://app.test/docs", routes)).toBe("ancestor");
    expect(classifyChangedRoute("http://app.test/guides", routes)).toBe("exact");
    // Catch-all followed by literal suffix must match the full pattern, never unrelated routes.
    expect(classifyChangedRoute("http://app.test/a/b/edit", routes)).toBe("exact");
    expect(classifyChangedRoute("http://app.test/unrelated", routes)).toBeUndefined();
    expect(classifyChangedRoute("http://app.test/edit", routes)).toBeUndefined();
    expect(classifyChangedRoute("http://app.test/admin/users/roles", routes)).toBe("exact");
    // Root app/layout.tsx does NOT mark unrelated routes as changed.
    expect(classifyChangedRoute("http://app.test/about", routes)).toBeUndefined();

    // /authors is NOT an auth route, while extensioned, hyphenated, full-word auth, and hash-routed auth URLs still score 1.
    expect(isAuthRoute("http://app.test/authors")).toBe(false);
    expect(isAuthRoute("http://app.test/auth/callback")).toBe(true);
    expect(isAuthRoute("http://app.test/authenticate")).toBe(true);
    expect(isAuthRoute("http://app.test/authentication")).toBe(true);
    expect(isAuthRoute("http://app.test/authorize")).toBe(true);
    expect(isAuthRoute("http://app.test/login.html")).toBe(true);
    expect(isAuthRoute("http://app.test/signup.php")).toBe(true);
    expect(isAuthRoute("http://app.test/user-login")).toBe(true);
    expect(isAuthRoute("http://app.test/register-now")).toBe(true);
    expect(isAuthRoute("http://app.test/?tenant=1#/login")).toBe(true);
    expect(priorityOf("http://app.test/authors", 1, false, { changedRoutes: routes, hasAuth: false })).toBe(6);
    expect(priorityOf("http://app.test/login.html", 1, false)).toBe(1);
    expect(priorityOf("http://app.test/user-login", 1, false)).toBe(1);
    expect(priorityOf("http://app.test/?tenant=1#/login", 1, false)).toBe(1);

    // Leading dynamic param route does not turn every unrelated 1-segment path into an ancestor.
    const localized = routesFromChangedFiles(["app/[locale]/settings/page.tsx"]);
    expect(classifyChangedRoute("http://app.test/about", localized)).toBeUndefined();
    expect(classifyChangedRoute("http://app.test/en/settings", localized)).toBe("exact");

    // Remix pathless parent escape (teams_.$id), splat ($), and v2 folder routes.
    const remix = routesFromChangedFiles([
      "app/routes/teams_.$id.tsx",
      "app/routes/files.$.tsx",
      "app/routes/settings.billing/route.tsx",
      "app/routes/members.$id/route.tsx",
      "app/routes/_app.orgs.$id/route.tsx",
    ]);
    expect(remix.map((route) => route.pattern)).toEqual(["/teams/:id", "/files/*", "/settings/billing", "/members/:id", "/orgs/:id"]);
    expect(classifyChangedRoute("http://app.test/files/a/b/c", remix)).toBe("exact");

    // Unauthenticated runs keep signup/login (1) ahead of gated changed routes (1.5) and ancestors (1.75).
    expect(priorityOf("http://app.test/signup", 1, true, { changedRoutes: routes, hasAuth: false })).toBe(1);
    expect(priorityOf("http://app.test/settings/billing", 2, false, { changedRoutes: routes, hasAuth: false })).toBe(1.5);
    expect(priorityOf("http://app.test/settings", 1, false, { changedRoutes: routes, hasAuth: false })).toBe(1.75);
    expect(priorityOf("http://app.test/about", 1, true, { changedRoutes: routes, hasAuth: false })).toBe(2);

    // Authenticated runs put changed routes (0.5) and ancestors (0.75) ahead of signup/login (1).
    expect(priorityOf("http://app.test/settings/billing", 2, false, { changedRoutes: routes, hasAuth: true })).toBe(0.5);
    expect(priorityOf("http://app.test/settings", 1, false, { changedRoutes: routes, hasAuth: true })).toBe(0.75);
    expect(priorityOf("http://app.test/signup", 1, true, { changedRoutes: routes, hasAuth: true })).toBe(1);
  });
});

describe("resolveGitDiff", () => {
  function initRepo(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bma-diff-repo-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: dir,
        stdio: "ignore",
        env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
      });
    git("init", "-q", "-b", "main");
    mkdirSync(path.join(dir, "app", "dashboard"), { recursive: true });
    writeFileSync(path.join(dir, "app", "dashboard", "page.tsx"), "export default function Page() {}\n");
    git("add", ".");
    git("commit", "-q", "--no-gpg-sign", "-m", "Initial commit");
    return dir;
  }

  it("collects committed branch diffs and uncommitted/untracked working-tree files", () => {
    const repo = initRepo();
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: repo,
        stdio: "ignore",
        env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
      });
    git("checkout", "-q", "-b", "feat/billing");
    mkdirSync(path.join(repo, "app", "billing"), { recursive: true });
    writeFileSync(path.join(repo, "app", "billing", "page.tsx"), "export default function Billing() {}\n");
    git("add", ".");
    git("commit", "-q", "--no-gpg-sign", "-m", "Add billing page");

    mkdirSync(path.join(repo, "app", "settings", "alerts"), { recursive: true });
    writeFileSync(path.join(repo, "app", "settings", "alerts", "page.tsx"), "export default function Alerts() {}\n");

    const auto = resolveGitDiff(true, repo);
    expect(auto.routes.map((route) => route.pattern)).toEqual(["/billing", "/settings/alerts"]);
    expect(auto.source).toContain("main...HEAD");
    expect(auto.source).toContain("working tree");

    const explicit = resolveGitDiff("HEAD~1", repo);
    expect(explicit.routes.map((route) => route.pattern)).toEqual(["/billing", "/settings/alerts"]);

    // Deleted routes and renamed sources are also surfaced so stale links get prioritized.
    rmSync(path.join(repo, "app", "dashboard", "page.tsx"));
    const withDeletion = resolveGitDiff(true, repo);
    expect(withDeletion.routes.map((route) => route.pattern)).toContain("/dashboard");
  });

  it("falls back to two-dot diff on shallow clones without a merge-base and marks shallowFallback", () => {
    const upstream = initRepo();
    const gitIn = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
      });
    const baseSha = gitIn(upstream, "rev-parse", "HEAD").trim();
    mkdirSync(path.join(upstream, "app", "reports"), { recursive: true });
    writeFileSync(path.join(upstream, "app", "reports", "page.tsx"), "export default function Reports() {}\n");
    gitIn(upstream, "add", ".");
    gitIn(upstream, "commit", "-q", "--no-gpg-sign", "-m", "Add reports");
    mkdirSync(path.join(upstream, "app", "invoices"), { recursive: true });
    writeFileSync(path.join(upstream, "app", "invoices", "page.tsx"), "export default function Invoices() {}\n");
    gitIn(upstream, "add", ".");
    gitIn(upstream, "commit", "-q", "--no-gpg-sign", "-m", "Add invoices");

    const shallow = mkdtempSync(path.join(os.tmpdir(), "bma-diff-shallow-"));
    gitIn(shallow, "clone", "--no-local", "--depth=1", `file://${upstream}`, shallow);
    gitIn(shallow, "fetch", "--no-tags", "--depth=1", "origin", baseSha);

    const resolved = resolveGitDiff(baseSha, shallow);
    expect(resolved.shallowFallback).toBe(true);
    expect(resolved.routes.map((route) => route.pattern)).toEqual(["/invoices", "/reports"]);
  });

  it("rejects non-git directories, unknown revisions, and leading-dash git flag injection", () => {
    const nonGit = mkdtempSync(path.join(os.tmpdir(), "bma-no-git-"));
    expect(() => resolveGitDiff(true, nonGit)).toThrow(/requires a git repository/);

    const repo = initRepo();
    expect(() => resolveGitDiff("does-not-exist-ref", repo)).toThrow(/could not resolve git revision/);
    expect(() => resolveGitDiff("--upload-pack=evil", repo)).toThrow(/Invalid --diff git revision/);
    expect(() => resolveGitDiff("main..HEAD", repo)).toThrow(/Invalid --diff git revision/);

    // Git index read failures propagate instead of silently producing an empty diff.
    const indexPath = path.join(repo, ".git", "index");
    chmodSync(indexPath, 0o000);
    try {
      expect(() => resolveGitDiff(true, repo)).toThrow(/--diff failed to inspect working tree changes/);
    } finally {
      chmodSync(indexPath, 0o644);
    }
  });
});

describe("AI initialMessage and unvisitedPages with changedRoutes", () => {
  it("lists only discovered changed pages, omits undiscovered patterns, redacts query tokens, and sorts unvisited changed pages first", () => {
    const changed = routesFromChangedFiles(["app/settings/billing/page.tsx", "app/api/unlinked-reports/route.ts"]);
    const makePage = (url: string, route: string): PageRecord => ({
      url,
      route,
      title: "",
      depth: 1,
      viewport: "desktop",
      links: [],
      buttons: [],
      forms: [],
      selects: [],
      interactions: 0,
      findingIds: [],
      loadMs: 1,
    });
    const recorder = {
      config: {
        origin: "http://app.test",
        allowWrites: false,
        allowDeletes: false,
        changedRoutes: changed,
      } as TestConfig,
      pages: [
        makePage("http://app.test/about?token=secret_query_tok_999", "/about"),
        makePage("http://app.test/settings/billing?token=secret_query_tok_999", "/settings/billing"),
      ],
      findings: [],
    };
    const msg = initialMessage(recorder, 50, false);
    expect(msg).toContain("/settings/billing?token=[redacted] [changed]");
    expect(msg).toContain("Changed pages from git diff (prioritize user journeys touching these discovered routes): /settings/billing?token=[redacted].");
    expect(msg).not.toContain("/unlinked-reports");
    expect(msg).not.toContain("secret_query_tok_999");

    const unvisited = unvisitedPages(recorder, { visited: new Set() });
    expect(unvisited[0]).toBe("/settings/billing?token=[redacted]");
    expect(unvisited[1]).toBe("/about?token=[redacted]");
  });
});

describe("GitHub Action diff shell logic", () => {
  function runActionDiffBlock(cwd: string, env: Record<string, string>, cliHasDiff: boolean): { args: string[]; stderr: string } {
    const yaml = readFileSync(path.join(repoRoot, "action", "action.yml"), "utf8");
    const startMarker = "        diff_args=()";
    const endMarker = "        # Versions before --brief";
    const start = yaml.indexOf(startMarker);
    const end = yaml.indexOf(endMarker, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const block = yaml.slice(start, end);

    const binDir = mkdtempSync(path.join(os.tmpdir(), "bma-action-stub-"));
    const stub = path.join(binDir, "breakmyapp");
    writeFileSync(
      stub,
      cliHasDiff
        ? '#!/usr/bin/env bash\necho "  --diff [base]  prioritize routes"\n'
        : '#!/usr/bin/env bash\necho "  --baseline <run>  compare"\n',
      { mode: 0o755 },
    );
    const script = `
set -euo pipefail
bma=("${stub}")
${block}
for item in "\${diff_args[@]+\${diff_args[@]}}"; do
  printf '%s\\n' "$item"
done
`;
    const result = spawnSync("bash", ["-c", script], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
    expect(result.status).toBe(0);
    return { args: (result.stdout ?? "").split("\n").filter(Boolean), stderr: result.stderr ?? "" };
  }

  it("fetches shallow PR base SHA, warns on missing checkout or missing SHA, guards old CLIs, and binds explicit --diff with =", () => {
    // 1. No .git checkout -> warns and passes no --diff.
    const noGit = mkdtempSync(path.join(os.tmpdir(), "bma-act-nogit-"));
    const noGitRes = runActionDiffBlock(noGit, { BMA_DIFF: "auto", BMA_EVENT: "pull_request", BMA_BASE_SHA: "abc123", BMA_VERSION: "latest" }, true);
    expect(noGitRes.args).toEqual([]);
    expect(noGitRes.stderr).toContain("No git checkout in workspace");

    // 2. Depth-1 PR checkout -> fetches base SHA and passes --diff=<sha>.
    const upstream = mkdtempSync(path.join(os.tmpdir(), "bma-act-up-"));
    const gitIn = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
      });
    gitIn(upstream, "init", "-q", "-b", "main");
    writeFileSync(path.join(upstream, "a.txt"), "1\n");
    gitIn(upstream, "add", ".");
    gitIn(upstream, "commit", "-q", "--no-gpg-sign", "-m", "c1");
    const baseSha = gitIn(upstream, "rev-parse", "HEAD").trim();
    writeFileSync(path.join(upstream, "b.txt"), "2\n");
    gitIn(upstream, "add", ".");
    gitIn(upstream, "commit", "-q", "--no-gpg-sign", "-m", "c2");
    writeFileSync(path.join(upstream, "c.txt"), "3\n");
    gitIn(upstream, "add", ".");
    gitIn(upstream, "commit", "-q", "--no-gpg-sign", "-m", "c3");

    const shallow = mkdtempSync(path.join(os.tmpdir(), "bma-act-sh-"));
    gitIn(shallow, "clone", "--no-local", "--depth=1", `file://${upstream}`, shallow);

    const fetched = runActionDiffBlock(shallow, { BMA_DIFF: "auto", BMA_EVENT: "pull_request", BMA_BASE_SHA: baseSha, BMA_VERSION: "latest" }, true);
    expect(fetched.args).toEqual([`--diff=${baseSha}`]);

    // 3. Unavailable base SHA -> warns and passes no --diff.
    const missingSha = runActionDiffBlock(
      shallow,
      { BMA_DIFF: "auto", BMA_EVENT: "pull_request", BMA_BASE_SHA: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef", BMA_VERSION: "latest" },
      true,
    );
    expect(missingSha.args).toEqual([]);
    expect(missingSha.stderr).toContain("Could not resolve pull request base commit");

    // 4. Older CLI without --diff in help -> warns and passes no --diff.
    const oldCli = runActionDiffBlock(shallow, { BMA_DIFF: "auto", BMA_EVENT: "pull_request", BMA_BASE_SHA: baseSha, BMA_VERSION: "0.6.7" }, false);
    expect(oldCli.args).toEqual([]);
    expect(oldCli.stderr).toContain("has no --diff");

    // 5. Explicit flag-like value binds with = so the CLI validator rejects it instead of parsing --json.
    const explicitFlag = runActionDiffBlock(shallow, { BMA_DIFF: "--json", BMA_EVENT: "pull_request", BMA_BASE_SHA: baseSha, BMA_VERSION: "latest" }, true);
    expect(explicitFlag.args).toEqual(["--diff=--json"]);
  });
});
