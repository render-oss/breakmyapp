import { readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { Command, InvalidArgumentError, Option } from "commander";
import { BrowserSession } from "../browser/session.js";
import { isBrowserName } from "../browser/engines.js";
import { performSteps } from "../browser/actions.js";
import { replayValues } from "../findings/identity.js";
import { createOutput, plural } from "../core/output.js";
import { makeRunId, makeRunTag, runTest, VERSION, type RunOptions } from "../core/run.js";
import { checkWriteOrigin, loadProjectConfig } from "../core/config.js";
import { reachable } from "../core/outage.js";
import { agentLimits, createProvider, createReviewer, DEFAULT_MAX_TOKENS, detectProvider, NO_REVIEW } from "../agent/registry.js";
import { formatCost } from "../agent/pricing.js";
import { describeModels } from "../agent/loop.js";
import { MCP_AGENT_ACTIONS, serveMcp } from "../mcp/server.js";
import { renderCards } from "../report/cards.js";
import { badgeMarkdown, buildBadge, writeBadge } from "../report/badge.js";
import { execFileSync } from "node:child_process";
import { buildPayload, isDisabledByEnv, readConsent, send, writeConsent } from "../core/telemetry.js";
import { checkTarget, isLocalHost, MAX_DEPTH, NO_LIMIT, normalizeTargetUrl } from "../core/scope.js";
import type { Finding, RunSummary, TestConfig, ViewportChoice } from "../core/types.js";
import { findFinding, loadRun, runFixContext } from "../core/runs.js";
import { verifyFinding } from "../findings/verify.js";
import { writeBrief, writeBriefs } from "../fix/brief.js";
import { createRunHooks } from "../core/hooks.js";
import { captureLoginSession, DEFAULT_AUTH_FILE, inspectAuthFile } from "../core/auth.js";
import { loadProductBrief, type LoadedBrief } from "../core/brief.js";
import { resolveGitDiff, type DiffResolution } from "../explorer/diff.js";
import { redactString } from "../findings/redact.js";
import { AGENTS, CLI_AGENTS, defaultAgent, defaultHeadlessAgent, isCliAgent, launchAgent, openUrl, type AgentTarget } from "../fix/launch.js";
import { runHeadlessFixes, summaryLine } from "../fix/headless.js";
import { rememberAgent } from "../fix/remember.js";
import { fixAllPrompt, projectPath } from "../fix/prompt.js";
import { sortFindings, writeHtml } from "../report/html.js";
import { countChanges, resolveBaseline } from "../findings/baseline.js";
import { addIgnore, applyIgnores, IGNORE_FILE, loadIgnores, removeIgnore } from "../findings/ignore.js";
import { computeScore, countFindings } from "../findings/score.js";
import { writeFindingsFile } from "../report/json.js";
import { findProjectDir } from "../fix/prompt.js";
import type { LoadedRun } from "../core/runs.js";
import { isSandboxProvider, runSandboxTest, SANDBOX_PROVIDERS, validateSandboxTestPreflight } from "../sandbox/render.js";
import { runSandboxHeadlessFixes } from "../sandbox/fix.js";

/** How long one headless agent run may take before it is stopped. */
const AGENT_TIMEOUT_MINUTES = 15;

/** Formats a list of names as "a, b, or c" for help and error messages. */
function orList(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")}, or ${items.at(-1)}`;
}

/** What to do instead of each option that was removed, keyed by the option. */
const insteadOf = new Map<Option, string>();

/** An option that was removed: hidden from --help, and refused with what to do instead. */
function removed(flags: string, instead: string): Option {
  const option = new Option(flags).hideHelp();
  insteadOf.set(option, instead);
  return option;
}

/** Fails a command given a removed option with one line, rather than commander's "unknown option" or silence. */
function refuseRemoved(_: Command, action: Command): void {
  for (const option of action.options) {
    const instead = insteadOf.get(option);
    if (instead === undefined || action.getOptionValueSource(option.attributeName()) !== "cli") continue;
    action.error(`error: ${option.long} was removed. ${instead}`, { exitCode: 2, code: "breakmyapp.removedOption" });
  }
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, ...value.split(",").map((item) => item.trim()).filter(Boolean)];
}

function positiveNumber(value: string): number {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new InvalidArgumentError("Expected a positive number.");
  return parsed;
}

function positiveInt(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new InvalidArgumentError("Expected a positive integer.");
  return parsed;
}

async function confirmAuthorization(origin: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    process.stderr.write(`Refusing to test ${origin} without authorization. Pass --yes to confirm you own it or have permission.\n`);
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`You are authorizing BreakMyApp to test ${origin}. Confirm you own it or have permission (y/N) `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function hasHostPort(token: string): boolean {
  const authority = token.split("/")[0] ?? "";
  const colon = authority.lastIndexOf(":");
  if (colon <= 0 || colon === authority.length - 1) return false;
  const port = authority.slice(colon + 1);
  for (let index = 0; index < port.length; index += 1) {
    const code = port.charCodeAt(index);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function isUrlLikeToken(token: string): boolean {
  if (token.includes("://") || token.startsWith("[") || hasHostPort(token)) return true;
  const host = (token.split("/")[0] ?? "").split(":")[0] ?? "";
  return host.length > 0 && isLocalHost(host);
}

/**
 * When `test` is given `--diff <token>` with no other positional argument and `<token>` looks like
 * a target URL or host (for example `breakmyapp test --diff [::1]:3000` or
 * `breakmyapp test --diff demo.localhost:3000`), rewrite `--diff` to `--diff=auto` so Commander
 * does not consume `<url>` as `--diff`'s value.
 */
function normalizeDiffArgv(argv: readonly string[], testValueOptions: ReadonlySet<string>): string[] {
  const out = [...argv];
  if (out[2] !== "test") return out;
  let diffIndex = -1;
  let diffNext: string | undefined;
  let otherPositionals = 0;
  let afterDoubleDash = false;
  for (let index = 3; index < out.length; index += 1) {
    const token = out[index]!;
    if (afterDoubleDash) {
      otherPositionals += 1;
      continue;
    }
    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (token === "--diff") {
      const next = out[index + 1];
      if (next && !next.startsWith("-")) {
        diffIndex = index;
        diffNext = next;
        index += 1;
      }
      continue;
    }
    if (token.startsWith("--")) {
      if (!token.includes("=") && testValueOptions.has(token)) {
        index += 1;
      }
      continue;
    }
    if (token.startsWith("-")) continue;
    otherPositionals += 1;
  }
  if (diffIndex >= 0 && otherPositionals === 0 && diffNext && isUrlLikeToken(diffNext)) {
    out[diffIndex] = "--diff=auto";
  }
  return out;
}

export function buildProgram(): Command {
  const program = new Command();
  program.name("breakmyapp").description("Find bugs in your web app before your users do.").version(VERSION).hook("preAction", refuseRemoved);

  const testCommand = program
    .command("test")
    .description("Explore a running web application and report the bugs it finds.")
    .argument("<url>", "URL of the application to test, for example http://localhost:3000")
    .option("--max-pages <n>", "maximum number of pages to explore", positiveInt, 25)
    .option("--max-actions <n>", "maximum number of interactions", positiveInt, 100)
    .option("--timeout <seconds>", "stop the crawl after this many seconds; AI exploration stops at --ai-max-cost or its step, action, and token limits (lifted by --unlimited)", positiveInt, 300)
    .option("--viewport <name>", "viewports to test: both, desktop, or mobile. both runs a mobile subset after the desktop pass", "both")
    .option("--browser <name>", "browser engine: chromium, firefox, or webkit", "chromium")
    .option("--sandbox <provider>", `run the test in an isolated cloud sandbox: ${SANDBOX_PROVIDERS.join(", ")}`)
    .option("--auth <file>", "Playwright storage state JSON file for an authenticated session")
    .option("--ai <provider>", "AI exploration provider: auto, anthropic, openai, or none. auto uses anthropic when ANTHROPIC_API_KEY (or Anthropic workload identity) is set, else openai when OPENAI_API_KEY (or OpenAI workload identity) is set", "auto")
    .option("--ai-model <id>", "exploring model that drives the browser (default: claude-haiku-5-5 for anthropic, gpt-6-luna for openai)")
    .option("--ai-review-model <id>", `reviewing model that checks each proposed bug before its replay, or ${NO_REVIEW} (default: claude-opus-5-6 for anthropic, gpt-6.2-sol for openai)`)
    .option("--ai-max-cost <usd>", "stop AI exploration when the estimated spend reaches this many US dollars", positiveNumber, 5)
    .option("--out <dir>", "output directory", "./breakmyapp-results")
    .option("--baseline <run>", "compare with an earlier run and label each finding new, still open, fixed, or flaky: latest, a run ID, a run folder, or a findings.json file")
    .option("--diff [base]", "prioritize routes affected by git changes (defaults to uncommitted and branch changes against the default branch, or pass a git revision such as origin/main)")
    .option("--brief <file>", "UTF-8 text or Markdown file describing intended product behavior and scope for AI exploration and review")
    .option("--json", "print the findings JSON to stdout at the end", false)
    .option("--headed", "show the browser window", false)
    .option("--yes", "accept the authorization prompt for a remote origin (for CI)", false)
    .option("--allow-writes", "let the browser send POST, PUT, PATCH, and DELETE requests, which are blocked without it, and submit state-changing forms such as signup; a remote origin must be in writeOrigins in breakmyapp.config.json", false)
    .option("--allow-deletes", "with --allow-writes, allow delete controls on records this run created and listed in writes.json", false)
    .option("--setup <command>", "shell command to run before the crawl; it writes a Playwright storage state for a fresh test account to $BREAKMYAPP_STORAGE_STATE")
    .option("--teardown <command>", "shell command to run after the report is written, even when the run fails or is interrupted; $BREAKMYAPP_WRITES is the write ledger")
    .option("--ignore <pattern>", "leave out failed requests whose URL matches this substring or glob (repeatable, comma-separated)", collect, [])
    .option("--unlimited", `no cap on pages, actions, link depth (${MAX_DEPTH} otherwise), time, or AI steps and actions; --timeout still caps the crawl when given, and AI exploration stops at --ai-max-cost when model prices are known or ${DEFAULT_MAX_TOKENS.toLocaleString("en-US")} uncached tokens otherwise`, false)
    .option("--a11y", "run axe-core accessibility checks and list the violations in the report (off by default; never scored)", false)
    .option("--no-footer", "omit the BreakMyApp footer from the HTML report")
    .option("--verbose", "print skipped actions and other detail", false)
    .addOption(removed("--model <id>", "Use --ai-model."))
    .addOption(removed("--max-depth <n>", `Links are followed ${MAX_DEPTH} deep, and --unlimited lifts that with the other caps.`))
    .addOption(removed("--ai-max-steps <n>", "The AI step limit is 100 by default; --unlimited lifts it, and --ai-max-cost caps spend."))
    .addOption(removed("--ai-max-tokens <n>", "The AI token limit is fixed by default; --unlimited lifts it for priced models, and --ai-max-cost caps spend."))
    .addOption(removed("--ai-max-actions <n>", "The AI action limit is 100 by default; --unlimited lifts it, and --ai-max-cost caps spend."))
    .action(async (rawUrl: string, opts, command: Command) => {
      const check = checkTarget(rawUrl);
      if (!check.ok) {
        process.stderr.write(`${check.reason}\n`);
        process.exitCode = 2;
        return;
      }
      if (!["both", "desktop", "mobile"].includes(opts.viewport)) {
        process.stderr.write(`--viewport must be both, desktop, or mobile, not "${opts.viewport}".\n`);
        process.exitCode = 2;
        return;
      }
      if (!isBrowserName(opts.browser)) {
        process.stderr.write(`--browser must be chromium, firefox, or webkit, not "${opts.browser}".\n`);
        process.exitCode = 2;
        return;
      }
      if (opts.sandbox !== undefined && !isSandboxProvider(opts.sandbox)) {
        process.stderr.write(`--sandbox must be ${orList(SANDBOX_PROVIDERS)}, not "${opts.sandbox}".\n`);
        process.exitCode = 2;
        return;
      }
      if (opts.auth) {
        try {
          const auth = inspectAuthFile(opts.auth, check.origin);
          if (auth.warning) process.stderr.write(`Warning: ${auth.warning}\n`);
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
          return;
        }
      }
      if (opts.auth && opts.setup) {
        process.stderr.write("--setup writes the storage state for the run. Leave out --auth.\n");
        process.exitCode = 2;
        return;
      }
      if (opts.allowDeletes && !opts.allowWrites) {
        process.stderr.write("--allow-deletes deletes only records the run created, so it needs --allow-writes.\n");
        process.exitCode = 2;
        return;
      }
      let writeOrigins: string[] | undefined;
      if (opts.allowWrites) {
        let writeCheck: ReturnType<typeof checkWriteOrigin>;
        try {
          const project = loadProjectConfig();
          writeOrigins = project.writeOrigins;
          writeCheck = checkWriteOrigin(check.origin, check.local, project);
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
          return;
        }
        if (!writeCheck.ok) {
          process.stderr.write(`${writeCheck.reason}\n`);
          process.exitCode = 2;
          return;
        }
      }
      const targetUrl = normalizeTargetUrl(rawUrl);
      const output = createOutput(process.stderr);

      // Read before the run, so a wrong path or git revision fails in a second, and "latest" is the run before this one.
      let baseline: LoadedRun | undefined;
      let ignored: ReturnType<typeof loadIgnores>;
      let diff: DiffResolution | undefined;
      let brief: LoadedBrief | undefined;
      const projectDir = findProjectDir();
      try {
        baseline = opts.baseline ? resolveBaseline(opts.baseline, opts.out) : undefined;
        ignored = loadIgnores(projectDir);
        if (opts.diff !== undefined) diff = resolveGitDiff(opts.diff, projectDir);
        if (opts.brief !== undefined) brief = loadProductBrief(opts.brief, projectDir);
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 2;
        return;
      }
      const baselineBrowser = baseline?.data.findings[0]?.browser;
      if (baselineBrowser && baselineBrowser !== opts.browser) {
        output.warn(`The baseline ran in ${baselineBrowser} and this run uses ${opts.browser}. Errors that only one engine shows will count as new or fixed.`);
      }

      let agent: RunOptions["agent"];
      const providerName = opts.ai === "auto" ? detectProvider() : opts.ai === "none" ? undefined : opts.ai;
      if (opts.sandbox === "render") {
        const sandboxProblem = validateSandboxTestPreflight({ targetUrl, headed: opts.headed }, providerName, process.env);
        if (sandboxProblem) {
          process.stderr.write(`${sandboxProblem}\n`);
          process.exitCode = 2;
          return;
        }
      }
      if (providerName) {
        try {
          const provider = createProvider(providerName, opts.aiModel);
          const reviewer = createReviewer(providerName, opts.aiReviewModel);
          agent = {
            provider,
            reviewer,
            ...agentLimits(providerName, { explore: provider.model, review: reviewer?.model }, opts.unlimited),
            maxCostUsd: opts.aiMaxCost,
            log: (message) => output.info(message),
          };
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
          return;
        }
      }

      if (check.local) {
        process.stderr.write(`Testing local origin ${check.origin}. No authorization needed.\n`);
      } else if (opts.yes) {
        process.stderr.write(`Testing ${check.origin} with --yes. You confirmed you own it or have permission.\n`);
      } else if (!(await confirmAuthorization(check.origin))) {
        process.exitCode = 2;
        return;
      }

      const unreachable = await reachable(targetUrl);
      if (unreachable) {
        process.stderr.write(`Cannot reach ${targetUrl} (${unreachable}). Start the application and try again.\n`);
        process.exitCode = 2;
        return;
      }

      // The run ID and tag exist before the run, so the setup and teardown commands can use them.
      const runId = makeRunId();
      const runTag = makeRunTag();
      const runDir = path.resolve(opts.out, runId);
      const hooks = opts.setup || opts.teardown ? createRunHooks(opts, { targetUrl, origin: check.origin, runId, runTag, runDir }) : undefined;
      let storageStatePath: string | undefined = opts.auth;
      if (hooks && opts.setup) {
        const result = await hooks.setup();
        if (!result.ok) {
          await hooks.teardown();
          process.exitCode = result.interrupted ? 130 : 2;
          return;
        }
        storageStatePath = result.storageStatePath;
      }

      const timeoutGiven = command.getOptionValueSource("timeout") !== "default";
      const config: TestConfig = {
        targetUrl,
        origin: check.origin,
        maxPages: opts.unlimited ? NO_LIMIT : opts.maxPages,
        maxActions: opts.unlimited ? NO_LIMIT : opts.maxActions,
        maxDepth: opts.unlimited ? NO_LIMIT : MAX_DEPTH,
        timeoutMs: opts.unlimited && !timeoutGiven ? NO_LIMIT : opts.timeout * 1000,
        viewport: opts.viewport as ViewportChoice,
        storageStatePath,
        authFromSetup: Boolean(hooks && opts.setup),
        outDir: opts.out,
        headed: opts.headed,
        allowWrites: opts.allowWrites,
        writeOrigins,
        allowDeletes: opts.allowDeletes,
        runId,
        runTag,
        verbose: opts.verbose,
        json: opts.json,
        footer: opts.footer,
        ignore: opts.ignore,
        unlimited: opts.unlimited,
        a11y: opts.a11y,
        browser: opts.browser,
        changedRoutes: diff?.routes.length ? diff.routes : undefined,
        productBrief: brief && agent ? brief.content : undefined,
        briefPath: brief && agent ? brief.displayPath : undefined,
      };
      if (opts.unlimited) {
        const aiCap = agent
          ? agent.maxTokens === NO_LIMIT
            ? `; AI stops at ${formatCost(opts.aiMaxCost)}`
            : `; AI stops at ${agent.maxTokens.toLocaleString("en-US")} uncached tokens`
          : "";
        output.warn(`No limit on pages, actions, or depth${timeoutGiven ? `; stops after ${opts.timeout}s` : ", or time"}${aiCap}. Ctrl-C keeps everything found so far.`);
      }

      const controller = new AbortController();
      let interrupts = 0;
      const onInterrupt = () => {
        interrupts += 1;
        if (interrupts === 1) {
          output.warn("Interrupted. Finishing the current step and writing the report. Press Ctrl-C again to quit immediately.");
          controller.abort();
        } else {
          hooks?.teardownSync();
          process.exit(130);
        }
      };
      process.on("SIGINT", onInterrupt);
      process.on("SIGTERM", onInterrupt);

      const viewportLabel = opts.viewport === "both" ? "desktop 1440×900 + mobile 390×844" : opts.viewport === "mobile" ? "mobile 390×844" : "desktop 1440×900";
      output.header(VERSION, targetUrl, `${viewportLabel}${agent ? `   AI  ${describeModels(agent)}` : ""}${opts.sandbox ? `   Sandbox  ${opts.sandbox}` : ""}`, opts.browser);
      if (brief) {
        if (agent) {
          output.info(
            `Loaded product brief: ${brief.displayPath}${brief.redacted ? " (redacted secret-like values before sending to AI)" : ""}`,
          );
        } else {
          output.warn(
            `--brief (${brief.displayPath}) is used by AI exploration and review; no AI provider is active, so the brief was not used. Pass --ai anthropic or --ai openai, or set an API key.`,
          );
        }
      }
      if (diff) {
        if (diff.shallowFallback) {
          output.info(`Shallow git history: compared ${diff.source} without merge-base.`);
        }
        if (diff.files.length === 0) {
          output.info(`--diff found no changed files (${diff.source}); exploring in default order.`);
        } else if (diff.routes.length === 0) {
          output.info(`--diff (${diff.source}) touched ${plural(diff.files.length, "file")} with no route-specific paths; exploring in default order.`);
        } else {
          const shown = diff.routes.slice(0, 10).map((route) => route.pattern).join(", ");
          const more = diff.routes.length > 10 ? `, and ${diff.routes.length - 10} more` : "";
          output.info(`Prioritizing ${plural(diff.routes.length, "changed route")} from git diff (${diff.source}): ${shown}${more}`);
        }
      }
      if (opts.sandbox === "render") {
        process.off("SIGINT", onInterrupt);
        process.off("SIGTERM", onInterrupt);
        try {
          const result = await runSandboxTest({
            config,
            projectDir,
            output,
            baseline,
            ignored,
            ai: providerName
              ? {
                  providerName,
                  aiModel: opts.aiModel,
                  aiReviewModel: opts.aiReviewModel,
                  aiMaxCost: opts.aiMaxCost,
                  unlimited: opts.unlimited,
                }
              : undefined,
            onForcedExit: hooks ? () => hooks.teardownSync() : undefined,
          });
          output.summary(result.summary, result.findings, result.paths, result.baseline);
          if (opts.json) {
            process.stdout.write(`${readFileSync(path.join(result.dir, "findings.json"), "utf8")}`);
          }
          if (result.writesCount > 0) {
            process.stderr.write(`${plural(result.writesCount, "state-changing request")}, data tagged ${runTag}: ${path.join(result.dir, "writes.json")}\n`);
          }
          await maybeSendTelemetry(result.summary, result.findings, agent ? { ran: true, mode: "standalone" } : { ran: false });
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
        } finally {
          if (hooks) {
            const onTeardownInterrupt = () => {
              hooks.teardownSync();
              process.exit(130);
            };
            process.on("SIGINT", onTeardownInterrupt);
            process.on("SIGTERM", onTeardownInterrupt);
            try {
              await hooks.teardown();
            } finally {
              process.off("SIGINT", onTeardownInterrupt);
              process.off("SIGTERM", onTeardownInterrupt);
            }
          }
        }
        return;
      }
      try {
        const result = await runTest(config, { output, signal: controller.signal, agent, baseline, ignored });
        output.summary(result.summary, result.findings, result.paths, result.baseline);
        if (opts.json) {
          process.stdout.write(`${readFileSync(path.join(result.dir, "findings.json"), "utf8")}`);
        }
        if (result.ledger.writes.length > 0) {
          process.stderr.write(`${plural(result.ledger.writes.length, "state-changing request")}, data tagged ${runTag}: ${path.join(result.dir, "writes.json")}\n`);
        }
        await maybeSendTelemetry(result.summary, result.findings, agent ? { ran: true, mode: "standalone" } : { ran: false });
      } finally {
        if (hooks) await hooks.teardown();
        process.off("SIGINT", onInterrupt);
        process.off("SIGTERM", onInterrupt);
      }
    });

  program
    .command("login")
    .description("Open a browser window to sign in to your app and save a Playwright storage state for --auth.")
    .argument("<url>", "URL of the application to sign in to, for example http://localhost:3000")
    .option("--out <file>", "where to write the Playwright storage state JSON file", DEFAULT_AUTH_FILE)
    .option("--browser <name>", "browser engine: chromium, firefox, or webkit", "chromium")
    .action(async (rawUrl: string, opts) => {
      const check = checkTarget(rawUrl);
      if (!check.ok) {
        process.stderr.write(`${check.reason}\n`);
        process.exitCode = 2;
        return;
      }
      if (!isBrowserName(opts.browser)) {
        process.stderr.write(`--browser must be chromium, firefox, or webkit, not "${opts.browser}".\n`);
        process.exitCode = 2;
        return;
      }
      const targetUrl = normalizeTargetUrl(rawUrl);
      const unreachable = await reachable(targetUrl);
      if (unreachable) {
        process.stderr.write(`Cannot reach ${targetUrl} (${unreachable}). Start the application and try again.\n`);
        process.exitCode = 2;
        return;
      }
      const safeDisplayUrl = redactString(targetUrl);
      process.stderr.write(`Sign in at ${safeDisplayUrl} in the browser window, then press Enter here (or close the browser window) to save the session.\n`);
      let result: Awaited<ReturnType<typeof captureLoginSession>>;
      try {
        result = await captureLoginSession({ targetUrl, outFile: opts.out, browser: opts.browser, headed: true });
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message.split("\n")[0] : String(error)}\n`);
        process.exitCode = 2;
        return;
      }
      if (result.cancelled) {
        process.stderr.write("Cancelled. No session file was written.\n");
        process.exitCode = 130;
        return;
      }
      const rel = path.relative(process.cwd(), result.file) || opts.out;
      process.stderr.write(`Saved session to ${rel} (${plural(result.cookies, "cookie")}, ${plural(result.origins, "origin")} with localStorage).\n`);
      if (result.warning) process.stderr.write(`Warning: ${result.warning}\n`);
      process.stderr.write(`Run: npx breakmyapp test ${check.origin} --auth ${rel}\n`);
    });

  program
    .command("report")
    .description("Print the path of a run's HTML report, and open it when the output is a terminal. Defaults to the latest run.")
    .argument("[run-id]", "run ID (a directory name under the output directory)")
    .option("--out <dir>", "output directory", "./breakmyapp-results")
    .addOption(removed("--no-open", "The report opens only when the output is a terminal, so `breakmyapp report | cat` prints the path alone."))
    .action((runId: string | undefined, opts) => {
      const { dir } = loadRun(opts.out, runId);
      const report = path.join(dir, "index.html");
      process.stdout.write(`${report}\n`);
      if (process.stdout.isTTY) openUrl(report);
    });

  program
    .command("replay")
    .description("Replay a finding's recorded steps in a visible browser. To check a finding without a window, use verify.")
    .argument("<finding-id>", "finding ID, for example BMA-0001")
    .option("--run <run-id>", "run ID; defaults to the latest run")
    .option("--out <dir>", "output directory", "./breakmyapp-results")
    .addOption(removed("--headless", "Use breakmyapp verify, which replays the steps without a window and runs the finding's check."))
    .action(async (findingId: string, opts) => {
      const { data } = loadRun(opts.out, opts.run);
      const finding = findFinding(data, findingId);
      if (!finding) {
        process.stderr.write(`No finding ${findingId} in run ${data.summary.runId}.\n`);
        process.exitCode = 2;
        return;
      }
      process.stderr.write(`Replaying ${finding.id}: ${finding.title}\n`);
      for (const step of finding.steps) process.stderr.write(`  - ${step.description}\n`);
      const session = await BrowserSession.launch({ headed: true, viewport: finding.viewport, browser: finding.browser });
      const ctx = await session.newContext();
      try {
        // Steps that signed up type an address of their own, as in the replay that confirmed the finding.
        const values = replayValues(finding.steps);
        const navigation = values.recorded(await performSteps(ctx, values.typed(finding.steps), undefined, values.records));
        const capture = values.recorded(ctx.flushCapture());
        const { detect } = await import("../detectors/index.js");
        const context =
          finding.steps.length === 1
            ? ({ kind: "load" } as const)
            : finding.steps.at(-1)?.kind === "submit"
              ? ({ kind: "submit", formLabel: "form", variant: "valid input", variantName: finding.category === "form" ? "invalid-email" : "valid", formIndex: 0 } as const)
              : finding.steps.at(-1)?.kind === "select"
                ? ({ kind: "select", label: finding.steps.at(-1)?.locator?.label ?? "", option: finding.steps.at(-1)?.value ?? "" } as const)
                : ({ kind: "click", elementName: finding.steps.at(-1)?.locator?.name ?? "" } as const);
        const again = detect({
          capture,
          pageUrl: finding.url,
          origin: new URL(finding.url).origin,
          steps: finding.steps,
          context,
          navigation,
          isLanding: false,
        }).some((candidate) => candidate.signature === finding.signature);
        if (again) {
          process.stderr.write(`Reproduced: ${finding.evidence.summary}\n`);
        } else {
          process.stderr.write(
            "The steps ran, but the failure did not occur this time. Application state, credentials, or data may have changed since the run.\n",
          );
          process.exitCode = 1;
        }
        process.stderr.write("The browser stays open for 20 seconds so you can inspect the page.\n");
        await ctx.page.waitForTimeout(20_000);
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
        process.stderr.write(`Replay failed while running the steps: ${message}\nThe application may have changed since the run.\n`);
        process.exitCode = 1;
      } finally {
        await ctx.close();
        await session.close();
      }
    });

  program
    .command("verify")
    .description("Replay a finding's steps in a fresh browser and run the check that confirmed it. Exit 0: fixed. Exit 1: the bug still shows. Exit 2: the steps no longer run.")
    .argument("<finding-id>", "finding ID, for example BMA-0001")
    .option("--run <run-id>", "run ID; defaults to the latest run")
    .option("--out <dir>", "output directory", "./breakmyapp-results")
    .option("--url <url>", "replay against this origin instead of the one the run tested, for example a dev server on a new port")
    .option("--yes", "confirm you own or have permission to test a remote --url", false)
    .option("--headed", "show the browser window", false)
    .option("--auth <file>", "Playwright storage state to start from, for a finding behind a login that saved no cookies of its own")
    .option("--json", "print the result as JSON to stdout", false)
    .action(async (findingId: string, opts) => {
      // Exit 1 means "still broken", so every other failure exits 2.
      try {
        const { dir, data } = loadRun(opts.out, opts.run);
        const finding = findFinding(data, findingId);
        if (!finding) {
          process.stderr.write(`No finding ${findingId} in run ${data.summary.runId}.\n`);
          process.exitCode = 2;
          return;
        }
        if (opts.url) {
          const check = checkTarget(opts.url);
          if (!check.ok) {
            process.stderr.write(`${check.reason}\n`);
            process.exitCode = 2;
            return;
          }
          if (!check.local && check.origin !== new URL(finding.url).origin && !opts.yes) {
            process.stderr.write(`Refusing to replay against ${check.origin} without authorization. Pass --yes to confirm you own it or have permission.\n`);
            process.exitCode = 2;
            return;
          }
        }
        process.stderr.write(`Verifying ${finding.id}: ${finding.title}\n`);
        if (opts.auth) {
          const authOrigin = opts.url ? new URL(opts.url).origin : new URL(finding.url).origin;
          const auth = inspectAuthFile(opts.auth, authOrigin);
          if (auth.warning) process.stderr.write(`Warning: ${auth.warning}\n`);
        }
        const result = await verifyFinding(finding, dir, { url: opts.url, headed: opts.headed, storageStatePath: opts.auth });
        process.stderr.write(`${result.message}\n`);
        if (result.screenshot) process.stderr.write(`Screenshot: ${result.screenshot}\n`);
        if (opts.json) process.stdout.write(`${JSON.stringify({ id: finding.id, ...result }, null, 2)}\n`);
        process.exitCode = result.exitCode;
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message.split("\n")[0] : String(error)}\n`);
        process.exitCode = 2;
      }
    });

  program
    .command("fix")
    .description("Write a fix brief for a confirmed finding and hand it to a coding agent with a two-line prompt.")
    .argument("[finding-id]", "finding ID, for example BMA-0001")
    .option("--all", "hand over every confirmed finding in one prompt, highest severity first", false)
    .option("--agent <name>", `where the prompt goes: ${AGENTS.join(", ")}. Default: the agent this project used last, else ${orList(CLI_AGENTS)} when on the PATH, else copy`)
    .option("--headless", `fix each finding with no one at the keyboard: its own branch, the agent run headless, verify, and one pull request per verified fix (${orList(CLI_AGENTS)})`, false)
    .option("--sandbox <provider>", `with --headless: run each finding's agent and verify in parallel isolated cloud sandboxes: ${SANDBOX_PROVIDERS.join(", ")}`)
    .option("--start <command>", "with --headless --sandbox render: command to start the application inside each sandbox before verify")
    .option("--url <url>", "with --headless: the app verify replays against after each fix; defaults to the run's target")
    .option("--auth <file>", "with --headless: a Playwright storage state for verify, as for breakmyapp verify --auth")
    .option("--restart <command>", "with --headless: a command run before each verify, for an app that does not reload on its own")
    .option("--run <run-id>", "run ID; defaults to the latest run")
    .option("--out <dir>", "output directory", "./breakmyapp-results")
    .addOption(removed("--agent-timeout <minutes>", `Each agent run gets ${AGENT_TIMEOUT_MINUTES} minutes.`))
    .addOption(removed("--remote <name>", "Fix branches are pushed to origin."))
    .action(async (findingId: string | undefined, opts) => {
      const run = loadRun(opts.out, opts.run);
      const { dir, data } = run;
      const ctx = runFixContext(run);
      if (opts.agent !== undefined && !AGENTS.includes(opts.agent as AgentTarget)) {
        process.stderr.write(`--agent must be one of ${AGENTS.join(", ")}, not "${opts.agent}".\n`);
        process.exitCode = 2;
        return;
      }
      if (opts.sandbox !== undefined && !isSandboxProvider(opts.sandbox)) {
        process.stderr.write(`--sandbox must be ${orList(SANDBOX_PROVIDERS)}, not "${opts.sandbox}".\n`);
        process.exitCode = 2;
        return;
      }
      if (opts.sandbox !== undefined && !opts.headless) {
        process.stderr.write("--sandbox requires --headless.\n");
        process.exitCode = 2;
        return;
      }
      if (opts.start !== undefined && opts.sandbox !== "render") {
        process.stderr.write("--start is used with --headless --sandbox render.\n");
        process.exitCode = 2;
        return;
      }
      if (opts.headless) {
        const defaultSandboxAgent =
          opts.sandbox === "render"
            ? process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.CLAUDE_CODE_OAUTH_TOKEN
              ? ("claude" as AgentTarget)
              : process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY
                ? ("codex" as AgentTarget)
                : defaultHeadlessAgent(process.env, ctx.projectDir) ?? ("claude" as AgentTarget)
            : defaultHeadlessAgent(process.env, ctx.projectDir);
        const chosen = opts.agent !== undefined ? (opts.agent as AgentTarget) : defaultSandboxAgent;
        if (!chosen) {
          process.stderr.write(`No coding agent CLI (${orList(CLI_AGENTS.map((name) => `"${name}"`))}) is on the PATH. Install Claude Code, Codex, or Antigravity CLI, or pass ${orList(CLI_AGENTS.map((name) => `--agent ${name}`))}.\n`);
          process.exitCode = 2;
          return;
        }
        if (opts.agent !== undefined && isCliAgent(chosen)) rememberAgent(ctx.projectDir, chosen);
        await headlessFix(findingId, opts, chosen, run, ctx);
        return;
      }
      const agent = (opts.agent ?? defaultAgent(process.env, ctx.projectDir)) as AgentTarget;
      let prompt: string;
      if (opts.all) {
        const confirmed = sortFindings(data.findings.filter((finding) => finding.status === "confirmed" && finding.ignored === undefined));
        if (confirmed.length === 0) {
          process.stderr.write(`No confirmed findings in run ${data.summary.runId}.\n`);
          return;
        }
        await writeBriefs(confirmed, ctx);
        prompt = fixAllPrompt(confirmed, ctx);
        process.stderr.write(`Wrote ${plural(confirmed.length, "brief")} in ${projectPath(ctx, `${dir}/fixes`)}\n`);
      } else {
        if (!findingId) {
          process.stderr.write("Pass a finding ID such as BMA-0001, or --all.\n");
          process.exitCode = 2;
          return;
        }
        const finding = findFinding(data, findingId);
        if (!finding) {
          process.stderr.write(`No finding ${findingId} in run ${data.summary.runId}.\n`);
          process.exitCode = 2;
          return;
        }
        if (finding.status !== "confirmed") {
          process.stderr.write(`${finding.id} is suspected: it did not reproduce, so verify can exit 0 before any fix.\n`);
        }
        const brief = await writeBrief(finding, ctx);
        prompt = brief.prompt;
        process.stderr.write(`Wrote ${projectPath(ctx, brief.file)}\n`);
      }
      process.stdout.write(`${prompt}\n`);
      const result = await launchAgent(agent, prompt, ctx.projectDir);
      if (agent !== "none" && (opts.agent !== undefined || agent !== "copy")) rememberAgent(ctx.projectDir, agent);
      if (result.message) process.stderr.write(`${result.message}\n`);
      process.exitCode = result.exitCode;
    });

  program
    .command("ignore")
    .description(`Leave a finding out of the counts, the score, and fail-on in this run and every later one. Writes ${IGNORE_FILE} in the project folder; commit it.`)
    .argument("<finding-id>", "finding ID, for example BMA-0001")
    .option("--reason <text>", "why the team accepts this finding; required, and shown in the report")
    .option("--remove", "stop ignoring the finding", false)
    .option("--run <run-id>", "run ID; defaults to the latest run")
    .option("--out <dir>", "output directory", "./breakmyapp-results")
    .action((findingId: string, opts) => {
      try {
        const run = loadRun(opts.out, opts.run);
        const finding = findFinding(run.data, findingId);
        if (!finding) {
          process.stderr.write(`No finding ${findingId} in run ${run.data.summary.runId}.\n`);
          process.exitCode = 2;
          return;
        }
        const projectDir = findProjectDir();
        if (opts.remove) {
          const file = removeIgnore(projectDir, finding);
          process.stderr.write(file ? `${finding.id} is no longer ignored. Updated ${path.relative(process.cwd(), file) || file}.\n` : `${finding.id} was not ignored.\n`);
        } else {
          const reason = typeof opts.reason === "string" ? opts.reason.trim() : "";
          if (!reason) {
            process.stderr.write('Pass --reason "…" with why the team accepts this finding. It shows in the report next to the finding.\n');
            process.exitCode = 2;
            return;
          }
          const file = addIgnore(projectDir, finding, reason);
          process.stderr.write(`Ignoring ${finding.id}: ${finding.title}\nWrote ${path.relative(process.cwd(), file) || file}. Commit it, so every run and the CI skip this finding.\n`);
        }
        rewriteRun(run, loadIgnores(projectDir));
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message.split("\n")[0] : String(error)}\n`);
        process.exitCode = 2;
      }
    });

  program
    .command("card")
    .description("Render a finding as a 1200×675 PNG card to share.")
    .argument("[finding-id]", "finding ID, for example BMA-0001")
    .option("--all", "render every confirmed finding", false)
    .option("--show-url", "include the full target URL on the card instead of the route only", false)
    .option("--run <run-id>", "run ID; defaults to the latest run")
    .option("--out <dir>", "output directory", "./breakmyapp-results")
    .action(async (findingId: string | undefined, opts) => {
      const { dir, data } = loadRun(opts.out, opts.run);
      let selected = data.findings.filter((finding) => finding.status === "confirmed");
      if (!opts.all) {
        if (!findingId) {
          process.stderr.write("Pass a finding ID such as BMA-0001, or --all.\n");
          process.exitCode = 2;
          return;
        }
        selected = data.findings.filter((finding) => finding.id === findingId.toUpperCase());
        if (selected.length === 0) {
          process.stderr.write(`No finding ${findingId} in run ${data.summary.runId}.\n`);
          process.exitCode = 2;
          return;
        }
      }
      if (selected.length === 0) {
        process.stderr.write("No confirmed findings to render.\n");
        return;
      }
      const written = await renderCards(dir, selected, data.summary, { showUrl: opts.showUrl, version: VERSION });
      for (const file of written) process.stdout.write(`${file}\n`);
      process.stderr.write(`${written.length} card${written.length === 1 ? "" : "s"} written. Post one to share the finding.\n`);
    });

  program
    .command("badge")
    .description("Write .breakmyapp/badge.json from the latest run and print the README markdown for a shields.io badge that reads it from the origin remote's default branch.")
    .option("--run <run-id>", "run ID; defaults to the latest run")
    .option("--out <dir>", "output directory of the runs", "./breakmyapp-results")
    .addOption(removed("--repo <owner/name>", "The repository comes from the origin remote. Without one, replace OWNER/REPO in the printed markdown."))
    .addOption(removed("--branch <name>", "The branch is the origin remote's default branch, else main. For another, edit the printed markdown."))
    .action((opts) => {
      const { data } = loadRun(opts.out, opts.run);
      const badge = buildBadge(data.summary);
      const file = writeBadge(process.cwd(), badge);
      const repo = detectGitHubRepo();
      const branch = detectDefaultBranch();
      process.stderr.write(`Wrote ${file}: "${badge.label} · ${badge.message}". Commit it, then add this to your README:\n\n`);
      process.stdout.write(`${badgeMarkdown(repo, branch)}\n`);
      if (!repo) process.stderr.write("\nReplace OWNER/REPO with your repository.\n");
      if (!branch) process.stderr.write("\nThe origin remote's default branch is unknown, so the markdown names main. If yours differs, run `git remote set-head origin --auto` and run badge again, or edit the markdown.\n");
    });

  program
    .command("mcp")
    .description("Serve the BreakMyApp toolbox over MCP on stdio, so your coding agent can test the app and fix what it finds.")
    .option("--url <url>", "target application URL (otherwise pass a full URL to navigate_internal or run_test)")
    .option("--yes", "confirm you own or have permission to test a remote --url", false)
    .option("--allow-writes", "let the browser send POST, PUT, PATCH, and DELETE requests, which are blocked without it, and submit state-changing forms such as signup; a remote origin must be in writeOrigins in breakmyapp.config.json", false)
    .option("--allow-deletes", "with --allow-writes, allow delete controls on records this session created and listed in writes.json", false)
    .option("--out <dir>", "output directory", "./breakmyapp-results")
    .option("--auth <file>", "Playwright storage state JSON file for an authenticated session")
    .option("--diff [base]", "prioritize routes affected by git changes during run_test (defaults to uncommitted and branch changes against the default branch, or pass a git revision such as origin/main)")
    .option("--brief <file>", "UTF-8 text or Markdown file describing intended product behavior and scope")
    .option("--ignore <pattern>", "leave out failed requests whose URL matches this substring or glob (repeatable, comma-separated)", collect, [])
    .option("--a11y", "run axe-core accessibility checks during run_test (off by default)", false)
    .option("--browser <name>", "browser engine: chromium, firefox, or webkit", "chromium")
    .option("--headed", "show the browser window", false)
    .addOption(removed("--max-actions <n>", `The agent tools allow ${MCP_AGENT_ACTIONS} browser actions per server session; start the server again for ${MCP_AGENT_ACTIONS} more.`))
    .action(async (opts) => {
      if (!isBrowserName(opts.browser)) {
        process.stderr.write(`--browser must be chromium, firefox, or webkit, not "${opts.browser}".\n`);
        process.exitCode = 2;
        return;
      }
      if (opts.allowDeletes && !opts.allowWrites) {
        process.stderr.write("--allow-deletes deletes only records the session created, so it needs --allow-writes.\n");
        process.exitCode = 2;
        return;
      }
      if (opts.auth) {
        try {
          const urlCheck = opts.url ? checkTarget(opts.url) : undefined;
          const auth = inspectAuthFile(opts.auth, urlCheck?.ok ? urlCheck.origin : undefined);
          if (auth.warning) process.stderr.write(`Warning: ${auth.warning}\n`);
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
          return;
        }
      }
      if (opts.diff !== undefined) {
        try {
          resolveGitDiff(opts.diff, findProjectDir());
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
          return;
        }
      }
      if (opts.brief !== undefined) {
        try {
          loadProductBrief(opts.brief, findProjectDir());
        } catch (error) {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
          return;
        }
      }
      await serveMcp({ url: opts.url, yes: opts.yes, allowWrites: opts.allowWrites, allowDeletes: opts.allowDeletes, outDir: opts.out, storageStatePath: opts.auth, diff: opts.diff, brief: opts.brief, headed: opts.headed, ignore: opts.ignore, a11y: opts.a11y, browser: opts.browser });
    });

  const testValueOptions = new Set(testCommand.options.filter((option) => option.required && option.long).map((option) => option.long!));
  const parseAsync = program.parseAsync.bind(program);
  program.parseAsync = (argv, parseOptions) => parseAsync(argv ? normalizeDiffArgv(argv, testValueOptions) : argv, parseOptions);

  return program;
}

/** Applies the ignore file to a finished run, and writes its findings.json and report again with the new counts and score. */
function rewriteRun(run: LoadedRun, ignored: ReturnType<typeof loadIgnores>): void {
  const { data, dir } = run;
  applyIgnores(data.findings as Finding[], ignored);
  const findings = data.findings as Finding[];
  data.summary.counts = countFindings(findings, data.summary.counts.accessibility);
  data.summary.score = computeScore(findings, data.summary.score.pages, data.summary.score.interactions);
  if (data.baseline) data.summary.changes = countChanges(findings, data.baseline);
  writeFindingsFile(dir, data);
  writeHtml(dir, data, { footer: true, runDir: dir });
}

/** Ask once, after the first report has printed, and send only the documented payload. */
async function maybeSendTelemetry(summary: RunSummary, findings: Finding[], ai: { ran: boolean; mode?: "standalone" | "mcp" }): Promise<void> {
  if (isDisabledByEnv()) return;
  let consent = readConsent();
  if (!consent) {
    if (!process.stdin.isTTY || !process.stderr.isTTY) return;
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = await rl.question("\nSend anonymous usage stats to help improve BreakMyApp? Never the URL or the findings; the exact payload is documented. (y/N) ");
      consent = writeConsent(/^y(es)?$/i.test(answer.trim()));
      process.stderr.write(consent.enabled ? "Thanks. Change your mind any time with BREAKMYAPP_TELEMETRY=0.\n" : "Okay, telemetry stays off. You will not be asked again.\n");
    } finally {
      rl.close();
    }
  }
  if (consent.enabled) await send(buildPayload(summary, findings, ai));
}

/** The origin remote's default branch as git last recorded it (refs/remotes/origin/HEAD), or undefined when git has none. */
function detectDefaultBranch(): string | undefined {
  try {
    const head = execFileSync("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return head.replace(/^origin\//, "") || undefined;
  } catch {
    return undefined;
  }
}

function detectGitHubRepo(): string | undefined {
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const match = remote.match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/);
    return match?.[1];
  } catch {
    return undefined;
  }
}

export async function main(argv: string[]): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

const invokedDirectly = process.argv[1] && /src[\\/]cli[\\/]index\.ts$/.test(process.argv[1]);
if (invokedDirectly) {
  void main(process.argv);
}

/** `fix --headless`: one branch, one headless agent run, verify, and one pull request per finding. */
async function headlessFix(findingId: string | undefined, opts: Record<string, unknown>, agent: AgentTarget, run: ReturnType<typeof loadRun>, ctx: ReturnType<typeof runFixContext>): Promise<void> {
  if (!isCliAgent(agent)) {
    process.stderr.write(`--headless runs ${orList(CLI_AGENTS)}, not "${agent}". Pass ${orList(CLI_AGENTS.map((name) => `--agent ${name}`))}.\n`);
    process.exitCode = 2;
    return;
  }
  if (typeof opts.auth === "string") {
    try {
      const authOrigin = typeof opts.url === "string" ? new URL(opts.url).origin : new URL(run.data.summary.target).origin;
      const auth = inspectAuthFile(opts.auth, authOrigin);
      if (auth.warning) process.stderr.write(`Warning: ${auth.warning}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
      return;
    }
  }
  const { data } = run;
  let findings: Finding[];
  if (opts.all) {
    findings = sortFindings(data.findings.filter((finding) => finding.status === "confirmed" && finding.ignored === undefined));
  } else {
    const finding = findingId ? findFinding(data, findingId) : undefined;
    if (!finding) {
      process.stderr.write(findingId ? `No finding ${findingId} in run ${data.summary.runId}.\n` : "Pass a finding ID such as BMA-0001, or --all.\n");
      process.exitCode = 2;
      return;
    }
    findings = [finding];
  }
  if (findings.length === 0) {
    process.stderr.write(`No confirmed findings in run ${data.summary.runId}.\n`);
    return;
  }
  rememberAgent(ctx.projectDir, agent);
  try {
    const outcomes =
      opts.sandbox === "render"
        ? await runSandboxHeadlessFixes(findings, ctx, {
            agent,
            timeoutMinutes: AGENT_TIMEOUT_MINUTES,
            verify: { url: typeof opts.url === "string" ? opts.url : undefined, storageStatePath: typeof opts.auth === "string" ? opts.auth : undefined },
            start: typeof opts.start === "string" ? opts.start : undefined,
            restart: typeof opts.restart === "string" ? opts.restart : undefined,
            remote: "origin",
            targetUrl: data.summary.target,
            browser: findings[0]?.browser ?? "chromium",
            log: (message) => process.stderr.write(`${message}\n`),
          })
        : await runHeadlessFixes(findings, ctx, {
            agent,
            timeoutMinutes: AGENT_TIMEOUT_MINUTES,
            verify: { url: typeof opts.url === "string" ? opts.url : undefined, storageStatePath: typeof opts.auth === "string" ? opts.auth : undefined },
            restart: typeof opts.restart === "string" ? opts.restart : undefined,
            remote: "origin",
            verifyFinding,
            log: (message) => process.stderr.write(`${message}\n`),
          });
    process.stderr.write("\n");
    for (const entry of outcomes) process.stdout.write(`${summaryLine(entry)}\n`);
    const fixed = outcomes.filter((entry) => entry.outcome.kind === "pull_request" || entry.outcome.kind === "pushed").length;
    process.stderr.write(`\n${fixed} of ${outcomes.length} fixed and verified.\n`);
    process.exitCode = fixed === outcomes.length ? 0 : 1;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message.split("\n")[0] : String(error)}\n`);
    process.exitCode = 2;
  }
}
