# Changelog

## 0.6.10

- Added native `--sandbox render` execution on `breakmyapp test` and parallel
  headless `breakmyapp fix` powered by `@renderinc/sdk` (`src/sandbox/`,
  `src/cli/index.ts`, `test/unit/sandbox.test.ts`), authenticating via
  `RENDER_API_KEY` and `RENDER_WORKSPACE_ID` or the Render CLI login.
  `test --sandbox render` warms and reuses a sanitized snapshot (such as
  `bma-env-0-6-10-chromium`, replacing dots with hyphens), streams worker output
  over SSE, validates downloaded tar archives before extraction, preserves
  partial artifacts and `writes.json` on failure or interrupt, and rebuilds
  local project links. `fix --headless --sandbox render --start "<cmd>"` fans
  out one isolated sandbox per finding from a temporary, secret-free project
  snapshot (`bma-proj-*`, deleted on exit), unpacks a single-commit shallow
  bundle via `.git/shallow`, tracks pre-agent file hashes, verifies each fix
  with strict `breakmyapp verify --json` checks, and imports each fix branch
  onto the host via `git bundle` without touching dirty local files, pushing
  and opening pull requests only for verified fixes (unverified fixes stay on
  local branches).
- Added a durable multi-browser Render Workflows Blueprint (`workflows/render/`,
  `test/unit/render-workflow.test.ts`) built on `@renderinc/sdk/workflows`.
  `qaPreviewFlow` validates preview URLs (rejecting credentials, secret query
  parameters, private-network hosts, and `localhost` when using Render
  Sandboxes), refuses cross-origin redirects during bounded readiness probing,
  fans out parallel `runBrowserPass` tasks across Chromium, Firefox, and WebKit
  inside Render Sandboxes, merges cross-browser findings while promoting
  confirmed evidence and preserving incomplete-coverage indicators (including
  null scores), and upserts an idempotent paginated GitHub PR comment.
- Added the official BreakMyApp Render Sandbox container image
  (`docker/sandbox/Dockerfile`, `.github/workflows/sandbox-image.yml`) publishing
  `ghcr.io/render-oss/breakmyapp-sandbox:<version>` and `:latest` (`linux/amd64`,
  Node 22, required Render Sandbox utilities, global `breakmyapp`, and
  Playwright Chromium, Firefox, and WebKit) on published GitHub Releases, plus
  Render integration documentation (`docs/render.md`, `README.md`,
  `SECURITY.md`, `SPEC.md`, `site/index.html`).
- Bumped package, lockfile, MCP Registry, and agent plugin manifests
  (`package.json`, `package-lock.json`, `server.json`,
  `plugins/claude-code/.claude-plugin/plugin.json`, `plugins/codex/plugin.json`,
  `plugins/antigravity/plugin.json`), `docs/telemetry.md`, and GitHub Action
  examples (`render-oss/breakmyapp/action@v0.6.10` in `README.md`,
  `action/README.md`, and `site/index.html`); the recorded `fixtures/broken`
  transcript and `site/examples/broken/` replay remain on their `0.6.9` run.

## 0.6.9

- Added Render attribution across the CLI terminal header (`src/core/output.ts`),
  HTML report footer (`src/report/html.ts`), shareable finding cards
  (`src/report/cards.ts`), GitHub Action pull-request comments (`action/body.mjs`),
  headless fix pull-request bodies (`src/fix/headless.ts`), npm, MCP Registry,
  and agent plugin manifests (`package.json`, `server.json`,
  `.claude-plugin/marketplace.json`,
  `plugins/claude-code/.claude-plugin/plugin.json`, `plugins/codex/plugin.json`,
  `plugins/antigravity/plugin.json`), documentation (`README.md`,
  `action/README.md`), and `breakmyapp.ai` (`site/index.html`, `site/site.css`,
  `site/site.js`).
- Updated the product tagline to "Find bugs in your web app before your users do."
  across the CLI, package, marketplace, README, and website.
- Added SVG and ICO favicons (`site/favicon.svg`, `site/favicon.ico`), canonical
  and OpenGraph metadata, responsive table scroll wrappers (`.table-wrap`), and
  `login`, `--diff`, `--brief`, and Render Preview Environment workflow examples
  (pinned to `render-oss/breakmyapp/action@v0.6.9` with `actions/checkout@v7`
  and `diff: auto`) across `site/index.html`, `README.md`, and
  `action/README.md`; updated `docs/telemetry.md` to `0.6.9` and `SPEC.md`
  section 9.3 to match the card footer; and refreshed the README transcript,
  site replay, `site/examples/broken/`, `card-example.png`, and light and dark
  report screenshots from a single `0.6.9` run against `fixtures/broken`.
- Fixed an unplanted signed-in `/pricing` upgrade defect in `benchmark/bugbench`
  by switching signed-in users in place via `PUT /api/plan`, storing `PLANS` in
  a `Map`, indexing users by ID so duplicate invalid-email signups on the
  all-bugs build do not evict earlier sessions, and adding regression tests
  (`benchmark/bugbench/{server,store,views}.mjs`, `test/browser/bugbench.test.ts`;
  `bugs.json` unchanged).

## 0.6.8

- Added `--brief <file>` across `breakmyapp test`, `breakmyapp mcp`, MCP
  `run_test` (`brief` input confined to the project directory and
  `{ path, content, untrusted: true, redacted }` output), and `action/action.yml`
  (`brief` input) to pass a validated, secret-redacted (`redactBriefText`),
  dynamically backtick-fenced UTF-8 product brief to the AI explorer, page
  surveyor, and reviewer strictly in user messages (`src/core/brief.ts`,
  `src/findings/redact.ts`, `src/agent/loop.ts`, `src/agent/review.ts`,
  `src/agent/session.ts`, `src/agent/tools.ts`, `src/cli/index.ts`,
  `src/mcp/server.ts`, `src/core/recorder.ts`, `src/core/run.ts`,
  `src/findings/proof.ts`, `src/findings/schema.ts`, `src/fix/brief.ts`). Added
  optional `summary.brief` to `findings.json` and `rationale.basis: "brief"`
  (rejected when no brief is active) to `findings.json`, HTML reports, and fix
  briefs, and refined static marketing and pricing CTA guidance so uniform
  signup CTAs without billing state are not flagged while contradicting sibling
  CTAs classify as `wrong_information` (`medium`) unless they block the user's
  task.
- Added zero-regex diff-aware route prioritization (`src/explorer/diff.ts`)
  across `breakmyapp test --diff [base]`, `breakmyapp mcp --diff [base]`, MCP
  `run_test` (`diff` input and `prioritized_routes` output), `findings.json`
  (`summary.prioritizedRoutes`), and `action/action.yml` (`diff` input,
  defaulting to `auto` on checked-out pull requests with shallow base-SHA fetch)
  to infer modified routes from `git diff` across Next.js App and Pages Routers,
  Nuxt, Astro, SvelteKit, Remix v2, `views/`, `templates/`, `public/*.html`, API
  routes, and monorepo workspace roots, prioritizing discovered in-scope links
  on desktop, in `mobileSubset` (with `runMobilePass` skipping redirected mobile
  destinations using bounded backfill), and in standalone AI exploration without
  inventing unlinked URLs (`src/explorer/explore.ts`, `src/explorer/mobile.ts`,
  `src/explorer/priority.ts`, `src/agent/loop.ts`, `src/cli/index.ts`,
  `src/mcp/server.ts`).
- Added `npx breakmyapp login <url> [--out <file>] [--browser <name>]` to
  capture interactive Playwright storage state (including SSO, OAuth, MFA, and
  OTP) to `.breakmyapp/auth.json` (`0600` atomic write, refusing git-tracked
  output paths and writing `.breakmyapp/.gitignore` for `/auth.json`), added
  `breakmyapp mcp --auth <file>`, validated `--auth` storage state upfront with
  `inspectAuthFile`, and added structural expired-session detection
  (`auth_warnings` on MCP `run_test`, `reproduction.firstNavLanded` in
  `findings.json`, and signed-out redirect and `401`/`403` checks in
  `verifyFinding`, with `compareWithBaseline` forwarding `storageStatePath` and
  recording expired replays as `unchecked` while `verify` exits `2` instead of
  reporting unfixed bugs as `fixed`; `src/core/auth.ts`, `src/cli/index.ts`,
  `src/mcp/server.ts`, `src/findings/reproduce.ts`, `src/findings/verify.ts`,
  `src/findings/baseline.ts`).
- Added bounded navigable suffix replay fallback (`MAX_FALLBACK_SUFFIXES = 3`,
  `fallbackSuffixSequences`, `isInputStep`) in `Recorder.replay` and
  `src/findings/reproduce.ts` when an AI hypothesis's full session sequence
  fails on an earlier non-reproducible setup step across all replay contexts,
  replaying shorter navigable suffixes that keep `lastActionIndex(suffix) > 0`
  for the `beforeLast` control check (using `stateOnly: true` and
  `probeSignedOutUrl` when omitted steps contain user input), while restoring
  the full recorded `steps` and `CANNOT_REPLAY` note if fallback fails
  (`src/core/recorder.ts`, `src/findings/reproduce.ts`, `src/agent/session.ts`).
- Deduplicated site-wide landmark chrome buttons across routes and identical
  button labels within the same page region (`src/explorer/discover.ts`,
  `src/explorer/explore.ts`, `src/explorer/mobile.ts`); centralized fail-closed
  HTML form target, credential and MFA lockout, and `ownedRecord` delete path
  guards across the crawler, AI agent, and `performAction()`
  (`src/explorer/priority.ts`, `src/browser/actions.ts`,
  `src/agent/elements.ts`, `src/agent/session.ts`, `src/findings/verify.ts`);
  classified Engine.IO v3/v4 HTTP long-polling control frames (`src/core/rpc.ts`)
  so `guardWrites` still blocks non-GraphQL POSTs without `--allow-writes` per
  `SPEC.md` while excluding `sid`-bearing control frames from write ledgers and
  failure noise and redacting Engine.IO `sid=` query parameters
  (`src/browser/session.ts`, `src/core/ledger.ts`, `src/detectors/index.ts`,
  `src/findings/redact.ts`); and suppressed `4xx` write validation refusals
  (such as `400`/`409`/`413`/`422`, still reporting `404`/`405`) on post-input
  clicks and secondary form submits while propagating non-GET main-frame
  `landingDocument` methods so native POST `500` pages confirm and verify
  cleanly.
- Expanded `.github/workflows/browser-tests.yml` from 6 to 10 shards per engine,
  rebalanced `test/helpers/sequencer.ts` from Firefox CI timings, updated
  `.github/scripts/changes.mjs` (`BENCHMARK_APPS`, `NON_ENGINE`, and
  `git diff --no-renames --name-only -z`), fixed an out-of-order concurrent
  `POST /tasks` render race in `test/browser/apiforms.test.ts`, and recorded
  scheduled `bugbench` run `52692998733` (`0.6.6`, `373b8ec`: `crawler` 25/30
  recall, `openai` 27/30 recall, `anthropic` 28/30 recall, all at 100% precision
  and 0 clean false positives) in `benchmark/bugbench/history.jsonl:293-295`,
  `benchmark/bugbench/history.svg`, and `benchmark/bugbench/review.json`.
- Pinned GitHub Action workflow examples in `README.md`, `action/README.md`,
  and `site/index.html` to `render-oss/breakmyapp/action@v0.6.8`.

## 0.6.7

- Passed windowed visible source-page links (`sourceUrl`, `sourceLinks`) into
  post-navigation `ReviewRequest` prompts (`src/agent/session.ts`,
  `src/agent/review.ts`), including dialog-driven navigations, and aligned
  explorer and reviewer product-scope guidance (`src/agent/loop.ts`,
  `src/agent/review.ts`).
- Excluded background controls intentionally blocked by an active modal dialog
  (native `:modal`, `aria-modal="true"`, or a visible dialog paired with an
  intercepting full-viewport modal backdrop wrapper or sibling scrim and at
  least one enabled, tappable control reachable inside the dialog, including
  zero-height Headless UI / Tailwind dialog roots) from mobile covered-control
  findings in `COVERED_CONTROLS_SOURCE` (`src/detectors/responsive.ts`), and
  added `input[type="button"]` to `CONTROL_SELECTOR` alongside `button`,
  `a[href]`, `[role="button"]`, and `input[type="submit"]`. Broken dead modals
  (`disabled`, `inert`, `aria-disabled`, `pointer-events: none`, or
  scroll-locked controls), obstructed controls inside a modal, fixed app
  shells, `aria-modal="false"` overlays, off-screen drawers, full-screen
  background or map layers behind non-modal sheets, and non-modal fixed banners
  are still reported.
- Tightened `isLocalHost` (`src/core/scope.ts`, reused by `benchmark/run.sh`) to
  require a valid IPv4 address for `127.0.0.0/8` instead of treating any
  hostname starting with `127.` as loopback, and scoped `bench-ai.yml`
  `builders` concurrency to runs that include `base44`.
- Rebuilt `benchmark/apps-rich/claude-code` with `claude-opus-5-6` (`high`) and
  published its BreakMyApp `0.6.6` plus `main` (`4d20dbc`, `bench-ai.yml`
  `workflow_dispatch` run `52668178398`) report (`100 / 100`, 0 confirmed, 0
  suspected, 16 pages, 361 interactions, 4/11 crawler checks + 158 AI actions)
  in `site/examples/builders/apps-rich/2026-12-29/`, `site/index.html`, and
  `benchmark/README.md`; narrowed `.docs` link hover underlines in
  `site/site.css` to link text width; and recorded `bugbench` runs
  `52462729912` (`schedule`, `0.6.5`, `5b4bd7c`) and `52640424010`
  (`workflow_dispatch`, `0.6.6`, `5929948`)
  (`benchmark/bugbench/history.jsonl:287-292`, `benchmark/bugbench/history.svg`,
  `benchmark/bugbench/review.json`).
- Pinned GitHub Action workflow examples in `README.md`, `action/README.md`,
  and `site/index.html` to `render-oss/breakmyapp/action@v0.6.7`.

## 0.6.6

- Interpolated pointer movement across `DRAG_STEPS = 10` steps in `dragTo()`
  (`src/browser/actions.ts`), exported Playwright tests (`src/report/tests.ts`),
  and `benchmark/bugbench/probe.mjs` so distance-threshold pointer sensors such
  as `@dnd-kit`'s `MouseSensor` (`distance: 6`) activate and update drop
  targets across Chromium, Firefox, and WebKit (delay-gated press-and-hold
  sensors remain uncovered), and added destructive drop-target protection
  (`BLOCKED_DROP`, `isSafeToDrop`, `isSafeDropTarget`, `checkDrop`,
  `ownDropLabel`, and explicit `draggable="true"` detection with live metadata
  refresh in `currentRef`) across the crawler and AI agent
  (`src/explorer/priority.ts`, `src/explorer/statechecks.ts`,
  `src/explorer/discover.ts`, `src/agent/policy.ts`, `src/agent/elements.ts`,
  `src/agent/session.ts`, `src/agent/tools.ts`, `src/core/types.ts`,
  `docs/EMPIRICAL_HYGIENE.md`).
- Clarified in `RUBRIC.data_loss` (`src/findings/proof.ts`), `README.md`,
  `SYSTEM_PROMPT` (`src/agent/loop.ts`), and `REVIEW_SYSTEM`
  (`src/agent/review.ts`) that immediate deletion when the user clicks a delete
  or remove control without confirmation or undo is a UX choice rather than
  `data_loss` unless the page promises confirmation or undo; re-queued earlier
  in-scope redirected pages once when `recordSignup` first signs in
  (`src/explorer/explore.ts`); and recorded distinct loadable, tested, in-scope
  pages visited by `AgentSession` via
  `Recorder.addPage(..., { crawled: false })` while keeping crawler link
  evidence separate (`Recorder.hasCrawledPage`) and redacting secret query
  parameters via `redactPage` (`src/core/recorder.ts`, `src/agent/session.ts`,
  `src/core/output.ts`, `src/findings/redact.ts`, `src/mcp/server.ts`).
- Added `benchmark/prompt-rich.md` and `BMA_SUITE` (`apps` or `apps-rich`),
  `BMA_AI_MODEL`, `BMA_UNLIMITED`, and `BMA_AI_MAX_COST` support in
  `benchmark/run.sh` and `.github/workflows/bench-ai.yml`, committed the four
  local `apps-rich` apps (`antigravity`, `claude-code`, `codex`, `grok-build`)
  and three hosted `apps-rich` configs (`base44`, `lovable`, `replit`), and
  published the `2026-12-29` `claude-sonnet-5-6` + `claude-opus-5-6`
  `--unlimited` (`$5` per-app cap) reports across all seven builders on both
  `prompt.md` (`site/examples/builders/2026-12-29-sonnet/`) and
  `prompt-rich.md` (`site/examples/builders/apps-rich/2026-12-29/`,
  `site/index.html`, `benchmark/README.md`), including Base44's `--auth` and
  HTTP 429 coverage caveats.
- Pinned GitHub Action workflow examples in `README.md`, `action/README.md`,
  and `site/index.html` to `render-oss/breakmyapp/action@v0.6.6`.

## 0.6.5

- Exempted HTTP `429` (`Too Many Requests`) uniformly across detectors
  (`src/detectors/index.ts`), browser capture (`src/browser/session.ts`),
  AI exploration (`src/agent/session.ts`), replay and verification
  (`src/findings/assertion.ts`, `src/findings/reproduce.ts`,
  `src/findings/verify.ts`), and exported Playwright tests
  (`src/report/tests.ts`), and added `summary.rateLimitedRequests?: string[]`
  coverage reporting (`src/core/coverage.ts`, `src/core/recorder.ts`;
  redacted via `redactString`, counted in `untestedCount`, surfaced in
  terminal output, HTML reports, badges, Action comments, and
  `benchmark/run.sh`, with 429-only document loads excluded from
  `Recorder.summary()` page coverage).
- Raised default AI exploration limits from 60 to 100 steps and 100 actions
  (`src/agent/registry.ts`), lifted AI step, action, and priced-model token
  caps under `--unlimited` while keeping `--ai-max-cost` and the 400,000
  uncached-token safety cap for unpriced models, stripped signed Anthropic
  `thinking`, `redacted_thinking`, and `connector_text` blocks from assistant
  turns after the first elided tool result in `compactTranscript()` (keeping
  those in the unchanged prefix so compaction does not trigger HTTP 400
  signature errors; `src/agent/anthropic.ts`), and enabled `--allow-deletes`
  in `benchmark/run.sh`.
- Suppressed SPA typed-probe HTTP `404` and `410` false positives through
  resource-attributed `isTypedProbeMissing()` with primary-resource 2xx
  control, single-snapshot `inspectLink()` navigation exclusions, and
  same-account `knownLinks` retention that clears on account change and
  prunes links to accepted DELETEs (`src/browser/actions.ts`,
  `src/core/scope.ts`, `src/detectors/index.ts`, `src/agent/session.ts`).
- Recognized Replit Analytics and Base44 Analytics in
  `src/detectors/thirdparty.ts`, excluded same-origin vendor endpoints from
  `WriteLedger` (`src/core/ledger.ts`), pinned multi-endpoint vendor replay
  confirmation (`src/findings/reproduce.ts`), and narrowed `--ignore` hints.
- Added declarative Playwright `--auth` storage-state minting and `state/`
  and `traces/` scrubbing in `benchmark/run.sh` and
  `.github/workflows/bench-ai.yml`, published the `2026-12-29` AI builder
  benchmark reports for `Base44`, `Grok Build`, and `Replit Agent`
  (completing all seven rows on `site/index.html` alongside the four
  `2026-12-26` reports, with Base44's `--auth` and HTTP 429 coverage caveats
  disclosed; `site/examples/builders/2026-12-29/`, `benchmark/README.md`,
  `SPEC.md`), updated dependencies to resolve five Dependabot alerts and recorded `0.6.4` nightly `bugbench` run `52238633521`
  (`benchmark/bugbench/history.jsonl:284-286`), and trimmed Empirical
  Hygiene from 15 to 9 lenses (`docs/EMPIRICAL_HYGIENE.md`, `AGENTS.md`).
- Removed the obsolete benchmark limitation note from `README.md` and pinned
  GitHub Action examples in `README.md`, `action/README.md`, and
  `site/index.html` to `render-oss/breakmyapp/action@v0.6.5`.

## 0.6.4

- Matched folded shared-handler findings across routes in baselines and ignore
  files (`src/findings/baseline.ts`, `src/findings/ignore.ts`): `matchFindings`,
  `labelFindings`, and `ignoreEntryFor` now normalize `finding.occurrences`
  through `routePattern` so crawl order changes do not report an already-known
  or ignored bug as new. Confirmed folded findings cover their folded
  occurrence routes in `labelFindings` (while suspected findings do not), and
  `ignore --remove` / `ignore` remove or collapse all matching pre-0.6.3
  per-route entries cleanly (an ignore entry on one route now covers folded
  findings listing that route).
- Consolidated browser stack-frame extraction into a shared zero-regex scanner
  in `src/core/stack.ts` used by both `src/detectors/index.ts` and
  `src/fix/sources.ts`, documented why `SessionContext.guarding()` keeps
  ConnectRPC/gRPC-Web POSTs held after dismissed confirm dialogs
  (`src/browser/session.ts`), and split the multi-scenario browser test in
  `test/browser/apiledger.test.ts`.
- Pinned GitHub Action workflow examples in `README.md`, `action/README.md`,
  and `site/index.html` to `render-oss/breakmyapp/action@v0.6.4`, added
  top-level `permissions: contents: read` to `.github/workflows/ci.yml`,
  published the public `render-oss/breakmyapp` repository (activating Sigstore
  `--provenance` in `.github/workflows/release.yml`), and recorded post-launch
  `0.6.3` `bugbench` runs on `f191676` (`benchmark/bugbench/history.jsonl:281-283`,
  workflow run `52197418010`: `28/30` Anthropic `93.3%`, `26/30` OpenAI `86.7%`,
  and `25/30` crawler `83.3%`, all at `100%` precision, `0` clean false
  positives, and `pendingReview: 0`).

## 0.6.3

- Further reduced noise and duplicate findings from open-source app runs:
  deduplicated shared-handler interaction exceptions and stacked console errors
  across routes in `Recorder` via interaction kind and normalized in-scope call
  stack while keeping `finding.signature` engine-neutral and build-stable
  (`src/detectors/index.ts`, `src/core/recorder.ts`); exempted HTTP 429
  WebSocket handshake rejections (`ws://` and `wss://`) per capture across
  Chromium, Firefox, and WebKit via Playwright's `websocket` `socketerror`
  event (`src/browser/session.ts`); and classified ConnectRPC and gRPC-Web
  `Get*`, `List*`, and `BatchGet*` POST calls as read-only RPCs
  (`src/core/rpc.ts`, `NetworkEvent.rpcRead`) so they stay out of `writes.json`,
  submit-write attribution, and dismissed-confirm findings while keeping write
  guards without `--allow-writes` strict (`src/core/ledger.ts`,
  `src/findings/identity.ts`, `src/explorer/explore.ts`,
  `src/explorer/statechecks.ts`).
- Improved real-world detection precision and coverage from open-source app
  testing: loaded `axe-core` via `page.evaluate` instead of inline
  `addScriptTag` so strict Content Security Policy headers do not block
  `--a11y` or log CSP errors, warned on open-page `axe-core` errors, and set
  `summary.accessibilityChecked` only after `axe-core` actually runs
  (`src/detectors/a11y.ts`, `src/core/recorder.ts`, `src/report/html.ts`);
  returned an inert `EventTarget` registration stub when Playwright's
  `serviceWorkers: "block"` resolves `register()` to `undefined`
  (`src/browser/session.ts`); filled `username` text inputs with space-free
  `tester-<tag>` handles (`src/explorer/forms.ts`); re-tested covered mobile
  controls after instant scroll-to-center (rejecting scroll-locked containers)
  using one `COVERED_CONTROLS_SOURCE` shared across live crawl, `verify`, and
  exported tests (`src/detectors/responsive.ts`, `src/findings/assertion.ts`);
  and skipped `api/vN` and `rest/vN` version prefixes in `WriteLedger`
  (`src/core/ledger.ts`).
- Added Antigravity CLI (`--agent agy`, running `gemini-4-neon-high`) to
  `breakmyapp fix` and `breakmyapp fix --headless` (`src/fix/launch.ts`,
  `src/fix/headless.ts`, `src/cli/index.ts`; bare `breakmyapp fix` and
  `fix --headless` now fall back to `agy` on `PATH` when `claude` and `codex`
  are absent), and added the native Antigravity plugin in
  `plugins/antigravity/` (`plugin.json`, `mcp_config.json`, `assets/logo.svg`,
  `breakmyapp-fix-loop`, and `breakmyapp-fix`).
- Tracked in-flight SPA `fetch` and `XHR` requests across `settle`
  (`src/browser/session.ts`) and guarded invalid-email probe writes via
  `NetworkEvent.sentInvalidEmail` (`src/browser/session.ts`,
  `src/detectors/index.ts`, `src/core/types.ts`).
- Disabled npm Sigstore provenance while the repository is private
  (`.github/workflows/release.yml`), published the 2026-12-26 AI builder
  benchmark reports for Antigravity CLI and Lovable, and synced nightly
  bugbench history on commit `9f8e735` (`benchmark/bugbench/history.jsonl:275-277`:
  `25/30` crawler, `25/30` OpenAI, and `26/30` Anthropic recall, all at 100%
  precision and 0 clean false positives; `9f8e735` predates PRs #69 and #70,
  which do not yet have a committed nightly bugbench run).

## 0.6.2

- Upgraded default AI review models (`src/agent/registry.ts`, `src/cli/index.ts`,
  `README.md`, `benchmark/README.md`) to `claude-opus-5-6` (Anthropic) and
  `gpt-6.2-sol` (OpenAI), and added pricing tables (`src/agent/pricing.ts`) for
  `claude-fable-5-2`, `claude-opus-5-6`, `claude-sonnet-5-6`, `gpt-6.3-astra`,
  and `gpt-6.2-sol`.
- Improved AI agent link, hover, before-state, and survey coverage
  (`src/explorer/discover.ts`, `src/agent/elements.ts`, `src/browser/actions.ts`,
  `src/agent/session.ts`, `src/agent/review.ts`, `src/agent/loop.ts`): discovered
  distinct `(href, name)` anchors with unique `{ role: "link", name }` or
  attribute-qualified shared-href selectors, verified live link `href` and label
  in `currentRef` and `renamed`, upgraded delegated hover sampling to two-pass
  `selectorPart`-first round-robin, passed `pageTextBefore` to the reviewer so
  filter and view-switch bugs compare before and after text, allowed one
  re-survey on dynamic routes when special inputs appear, and included routes on
  initial findings in the agent prompt.
- The AI exploration session (`src/agent/session.ts`, `src/agent/tools.ts`,
  `src/agent/edgecases.ts`, `src/agent/echoes.ts`, `src/findings/identity.ts`,
  `src/findings/baseline.ts`, `src/explorer/explore.ts`) now refuses
  `propose_bug` calls that combine `element_state` with `element_count` and
  clarifies that `element_count` measures only newly added elements, promotes
  `steps_from: "last_navigation"` hypotheses to the full session sequence when
  the short steps retype an earlier email or run-tagged fill or when a
  non-`visible` `element.text` or `field_value` check references one
  (unless retrying a `CANNOT_REPLAY` failure), tracks accepted non-email
  run-tagged fills across crawler forms, standalone Enter inputs, and agent
  submits so repeated edge-case probes use distinct `.N` tag suffixes without
  false cross-matching in `matchEchoes`, and strips both `.N` and `-nonce`
  suffixes in `RUN_TAG` baseline normalization.
- Avoided duplicate Playwright browser installs when concurrent launches race
  (`src/browser/engines.ts`), stabilized WebKit form-submit navigation in
  exported `VISIT` tests (`src/report/tests.ts`), consolidated `.N`
  repeat-suffix logic in `src/agent/edgecases.ts`, and upgraded GitHub Actions
  workflows and actions to Node 24-native versions.
- Automated npm Trusted Publishing and MCP Registry (`server.json`) publishing
  via GitHub Actions OIDC (`.github/workflows/release.yml`), published the
  2026-12-26 AI builder benchmark reports for Claude Code and Codex, and
  recorded single-run planted-bug bugbench history on commit `dcd1d43`
  (`benchmark/bugbench/history.jsonl:272-274`: `25/30` crawler baseline,
  `26/30` OpenAI, and `28/30` Anthropic recall with 1 suspected bug
  `filter-archived-shows-active`, all at 100% precision and 0 clean false
  positives).

## 0.6.1

- The deterministic crawler (`src/explorer/discover.ts`,
  `src/explorer/explore.ts`, `src/explorer/statechecks.ts`,
  `src/browser/actions.ts`, `src/detectors/index.ts`, `src/agent/elements.ts`)
  now fills and presses `Enter` in standalone single-line `<input>` controls
  outside `<form>` elements (re-checking `listedAs` before filling, running
  `press` under `ctx.guarding`, ignoring HTTP `4xx` responses to synthetic
  standalone input, and running reload checks and post-submit row discovery),
  strips nested `<select>` and `<textarea>` text from `<label for>` labels,
  resolves standalone checkboxes via `el.labels` and `aria-labelledby`, checks
  `page.getByRole(..., { exact: true })` before omitting `css` on button and
  checkbox locators, and uses `listedAs` in `currentLocator`.
- HTML reports (`src/report/html.ts`), terminal summaries
  (`src/core/output.ts`), and shields.io badges (`src/report/badge.ts`) now
  share `untestedCount` (`src/core/coverage.ts`) so runs with blocked writes or
  unreadable cross-origin responses omit green clean-run styling and note `N not
  tested` in the HTML score block, `site/site.js` styles `Score` lines bold
  instead of green in the hero replay, and `Recorder.addAccessibility`
  (`src/core/recorder.ts`) deduplicates violations by `(rule, node.target)`
  across routes while merging newly discovered elements on the same `(rule,
  route, viewport)` up to `MAX_A11Y_NODES`.
- Terminal summaries, HTML reports, PNG cards, shields.io badges, GitHub Action
  pull-request comments, CLI write/brief notices, and budget stop reasons now
  share `plural` (`src/core/output.ts`, `action/body.mjs`) so singular runs use
  `1 page`, `1 interaction`, `1 action`, `1 step`, `1 brief`, and `1
  state-changing request` instead of plural nouns.
- Form field and standalone `<select>` discovery (`src/explorer/discover.ts`)
  now checks each candidate label directly with Playwright's
  `page.getByLabel(..., { exact: true })` and emits `{ label }` only when
  `getByLabel` resolves that single control and filling or changing the control
  does not mutate its own label text (falling back to `{ css }` for
  `placeholder`-only inputs, `<label for="...">` without a matching `id`,
  `<label>` elements wrapping `<select>` or `<textarea>`, unlabeled `<select>`s,
  and labels shared across `<label>`, `aria-label`, or `aria-labelledby`), while
  stripping child `<select>` and `<textarea>` text from human-readable field
  labels.
- `benchmark/run.sh` now relies on `breakmyapp test`'s default `--ai auto`
  provider detection (including OIDC workload identity), clears `latest/`
  before each app run so failed runs never read stale `findings.json` files,
  clears the 5-second `SIGKILL` fallback timer as soon as an app server exits,
  records exit status, coverage (`checks`, `notTested`, `unreadRequests`,
  `unattributedWrites`, `stoppedEarly`), and `agentError` in `summary.json`,
  and exits non-zero if any app run fails. `site/site.js` also fixes prefix
  highlighting for colon-terminated summary lines (`Not checked:`, `Not tested:`,
  `Not attributed:`, and `Stopped early:`).
- The button, form-submit, and dialog action policy (`src/explorer/priority.ts`,
  `src/explorer/explore.ts`, `src/agent/policy.ts`) now keeps `remove` and
  `trash` controls blocked under `--allow-writes` unless `--allow-deletes` is
  also set and single-record ownership is proven, blocks `payment`, `refund`,
  and `charge` controls alongside `pay`, `purchase`, `buy`, `checkout`, and
  `transfer` regardless of flags (including multi-field form submit buttons),
  records skip reasons for blocked form submits and post-submit row buttons,
  and shares `ENDS_SESSION` across button, link, delete-ownership, and dialog
  checks so `log off` and `sign off` are refused everywhere.

## 0.6.0

- Sets `"expect": "crawler"` on the seven planted bugs in
  `benchmark/bugbench/bugs.json` that the deterministic crawler confirms
  (`signup-apostrophe-email`, `task-date-rollover`, `settings-name-escaped`,
  `new-project-nan-count`, `slash-shortcut-crash`, `avatar-png-rejected`, and
  `delete-removes-wrong-task`, crawler history lines at `7459712` and
  `4ec30e8`), so CI's `--check` gate pins all 25 crawler-confirmed planted bugs.
  `benchmark/run.sh`
  also builds the CLI upfront, stops each app server's process group on
  teardown, fails if an app does not become reachable within 60 seconds, and
  sets `BREAKMYAPP_TELEMETRY=0`. Refreshes the committed `fixtures/broken`
  example report, finding card, report screenshots, and website terminal replay
  for 0.6.0.
- The AI exploration reviewer and session now validate sharpened `visible_text`
  and `url_contains` checks independently against `assertionError` and the
  captured page text, title, field values, and address, clear an omitted
  `visible_text` on `proof: "address"` or an omitted `url_contains` on `proof:
  "text"` when the chosen proof's check is valid (keeping `other_checks`
  intact), exclude 4xx/429 write refusals and third-party vendor failures from
  the reviewer's server-failure list, and avoid retyping email addresses that
  the crawler already registered in `recorder.signups`. `normalizeMessage` and
  exported `no_page_error` tests also share `QUOTED_STRING_PATTERN` so
  apostrophes in contractions and names are not collapsed across words as quoted
  strings.
- Form and state checks (`invalid-email`, `apostrophe-email`, `impossible-date`,
  `lost-save`, `enter`, `delete-row`, and signup tracking) now inspect `fetch`
  and XHR writes to your API on another origin (`isAppTraffic`) alongside writes
  to the target's own origin, naming the API host in findings and skipping
  checks explicitly when CORS keeps the API's answer from the page. GraphQL
  read queries (`isGraphQLRead`) and known third-party vendors are excluded
  from form writes, GraphQL HTTP 200 responses do not report false
  `invalid-email` acceptances, and `dismissed-confirm` findings on another
  origin now confirm in `reproduce` and `verify`.
- The MCP server's `run_test` tool starts a fresh run when called a second time
  in the same session (as step 5 of the `breakmyapp-fix-loop` skill does after
  fixing findings), when an earlier run stopped early, or when `url` changes
  target on a server started without `--url`, keeping the earlier run on disk
  so `baseline` can compare against it. Before, `run_test` reused the first
  `Recorder`, so a post-fix rerun reported every fixed bug as still confirmed
  and threw if given the first run as `baseline`. `run_test` also checks target
  reachability before opening a run, pins the target origin when `--url` is
  set, honors MCP request cancellation, and sends MCP progress notifications
  per explored page.
- `Recorder` writes exported Playwright tests on every `persist()` and writes a
  confirmed finding's `fixes/<id>.md` brief as soon as the finding confirms, so
  `index.html` fix links and prompts never point at a missing brief while a run
  or MCP session is still open.
- `breakmyapp fix` without `--agent` falls back to `codex` on the PATH when
  `claude` is absent, does not save an automatic fallback to `copy` in
  `~/.cache/breakmyapp/agents.json`, and in `--headless` mode picks `claude` or
  `codex` on the PATH even when the project last used `vscode` or `copy`
  interactively. `fix --headless` with `claude` also permits `breakmyapp
  verify` via `bunx`, `pnpm dlx`, or a global `breakmyapp` binary alongside
  `npx`.
- Adds `.claude-plugin/marketplace.json` and `plugins/claude-code/README.md`
  for `claude plugin marketplace add render-oss/breakmyapp`, adds `server.json`
  and `package.json` `mcpName` for the MCP Registry, and quotes the `ignore`
  glob list in `action/action.yml` so shell wildcards reach the CLI intact.
- When the browser binary for BreakMyApp's Playwright version is not installed
  yet, `test`, `verify`, `replay`, `card`, and `mcp` download it on first use
  from BreakMyApp's own Playwright package (`--only-shell` for headless
  Chromium, full Chromium when headed, or Firefox or WebKit for `--browser`),
  writing installer output to stderr so `--json` and MCP stdio stay clean.
  Before, a first run on a machine without that exact Playwright revision
  stopped immediately with `Executable doesn't exist`, and running
  `npx playwright install` in a project with another Playwright version
  installed the wrong revision.
- With `--allow-writes`, a write to your API on another origin is listed in
  `writes.json` and held to `writeOrigins`, as a write to the target is. The
  ledger listed only writes to the target's origin, and the browser let any
  write to another origin through, so a front end that saves to
  `api.example.com` changed data that `writes.json` never listed, on an
  origin `writeOrigins` was never asked about, and `--allow-deletes` deleted
  none of it. Now each `fetch` or XHR write to that API is listed with its
  full URL, and one to a remote origin that `writeOrigins` does not list is
  blocked: the action counts as not tested, and the summary says
  `Not tested: … sent a write to https://api.example.com, which writeOrigins
  in breakmyapp.config.json does not list` and that listing it would test
  them (`summary.notTested.origins` in `findings.json`). A local API needs no
  entry, and a vendor's host is not your API. The hold is a Playwright route,
  and while one is in place Playwright answers Chromium's CORS preflights
  itself, so in Chromium the run now sends the real preflight and refuses a
  request the server's answer does not allow, as the browser would. Before,
  a run without `--allow-writes`, which routes every request, let such a
  request through in Chromium.
- The ledger finds a created record's ID at any depth: the shallowest
  objects in the answer that carry an `id`, `_id`, or `uuid`. A GraphQL
  create, `{"data": {"createServer": {"id": "a1"}}}`, was never listed as
  created; it is now, as `graphql/a1`, and a GraphQL query sent as a POST
  creates nothing. An ID the request already named, in its path, an ID field
  of its body, or an ID argument of a GraphQL document, is not a new record:
  before, `POST /items/archive` with `{"id": 17}` was listed as creating
  `archive/17`. A successful POST to a collection whose answer names no
  single new ID, or one its body named, such as an ID the client chose, is marked
  `"unattributed": true`, and with `--allow-deletes` the summary, the HTML
  report, and `summary.unattributedWrites` list those requests, since
  whatever they created was not deleted. The delete pass still deletes only
  a record whose `<collection>/<id>` the page's addresses name, so it deletes
  no GraphQL record.

- Without `--allow-writes`, the browser sends no POST, PUT, PATCH, or DELETE
  request. The README said a run
  without it changes nothing and told you to run that way against a live
  site, but only a hover, key, scroll, drag, or upload had its writes to the
  target blocked. A click on a button that saves went through, and so did a
  form with no `method` that a script submits, as in most React and Vite
  apps, a debounced save sent after the action returned, and any write to
  another origin. On the Codex-built app in `benchmark/apps/codex`, a run
  without `--allow-writes` sent 12 writes: signups, logins, profile changes,
  and new projects. Now every POST, PUT, PATCH, and DELETE, to any origin and
  at any time, including while a page loads, is blocked before it leaves the
  browser, in the run, in every replay, and in the replays of `--baseline`.
  The same run sends none. Forms with `method="post"` are still not
  submitted, and `--allow-writes` and `--allow-deletes` work as before.
  - An action or page load during which a write was blocked tested nothing.
    It reports no finding, the checks on what it did do not run, and a replay
    that sends a write confirms nothing. The summary, the HTML report, the pull
    request comment, and the MCP `run_test` result count them, as
    `Not tested: 2 actions or page loads sent a write that was blocked (/).
    --allow-writes would test them.`, and `findings.json` has the count and
    the routes under `summary.notTested`. They are left out of the pages and
    interactions a run reports, and so out of the headline and the score, and
    the badge reads, for example, `0 bugs · 2 not tested · 7 pages`. A failure
    whose replay sends a blocked write, such as a button that needs the answer
    to an earlier blocked POST, is dropped rather than kept as suspected, and
    counted as not tested. A page that writes as it loads,
    such as an analytics call, is not tested:
    its load reports nothing and none of its controls is tried, because they
    would act on a page the block broke. The agent's actions on such a page
    carry the same note and confirm nothing.
  - A GraphQL request sent as a POST goes through when every operation it
    will run is a query: an `application/json` body whose `query` (or, in a
    batch, every request's `query`) holds only queries, or the one its
    `operationName` selects, or an `application/graphql` document. A GraphQL
    application reads every page's data this way, so without it a run tested
    none of its pages. A mutation, a subscription, a batch with either, a
    persisted query sent only by its hash, and any other body are blocked.
    These queries are not listed in `writes.json`, with or without
    `--allow-writes`, and one sent after a dismissed confirm, such as a
    client's refetch, is not held back or reported as the dialog going ahead.
  - A form whose submit was blocked, such as a sign-in form in every page's
    header, is tried once per run, in the desktop and mobile passes.
  - The agent sees the blocked writes in the result of the action that sent
    them, under `blocked_writes`, with a note that the action tested nothing.
  - A `--baseline` replay that sends a write is listed as not checked. Before,
    a baseline finding whose steps submitted a form was not replayed at all
    without `--allow-writes`; now it is replayed, and only one whose replay
    sends a write is not checked. The MCP server's `verify_finding` blocks
    writes too unless the server was started with `--allow-writes`.
  - Chromium sends a beacon or `keepalive` fetch from a page being left
    without routing it, so BreakMyApp cannot block it. Firefox and WebKit
    block it. A SharedWorker's requests skip routing in every engine, so in a
    run without `--allow-writes` a SharedWorker cannot start, and a page or
    action that tries one is not tested. GET
    and HEAD requests and WebSocket messages are not blocked.
    README's Limitations says both, and a test pins the first per engine.
- A failed call to your API on another origin is a finding. A Vite or React
  front end that calls `api.example.com` or a hosted backend got "No confirmed
  bugs" while its API answered 500, because every request off the target's
  origin was dropped. A `fetch` or XHR the page sends there now counts when it
  answers 5xx or never reaches the server (connection refused or reset, a name
  that does not resolve). Its title and key name the host, as in
  `Loading /dashboard fails: GET api.example.com/stats → 500`, and its saved
  check matches the host as well as the path in the run, `verify`, and the
  exported test. What stays out: that origin's 4xx answers, known vendors
  (matched there by host alone, so your own `/ingest/` path is yours),
  requests from an embedded frame of another origin, and any response the
  browser keeps from the page under CORS, whatever its status, because
  Chromium does not show it (Firefox shows Playwright the response, so the
  run goes by Firefox's own report of the block). A `no-cors` request is never
  kept from the page, so its 5xx counts in every engine. The hold after
  a dismissed confirm covers the same traffic: a write sent to your API after
  one is held back, in the run and in the exported test.
  Such a call is listed as not checked, by method, host, and path, in the
  terminal summary, the HTML report, the Action comment, and `findings.json`
  (`summary.unreadRequests`), and the badge counts it as not tested. The run's
  headline and score do not change. `verify` says a check on such a call
  cannot be checked (exit 2), not that it is fixed. The console
  lines and page errors the browser writes about such a call, which name its
  address or repeat its error, are no longer findings either, whatever their
  wording (CORS failures, failed preflights, a blocked redirect): before, a
  404 sent without CORS headers was reported as a console error in Chromium
  and as a high exception in WebKit. An application's own error that names a
  CORS header is still reported. A replay or `verify` counts a check on
  another origin as showing only for a 5xx or no connection, as the run does.
- A preview or dev build often calls its own API host. When a build sends
  nothing to the origin a check names but sends the same method and path to
  another one that is the application's own traffic (not a vendor's host),
  `verify` runs the check on that request and says so. Before
  this, it would have called the finding fixed because nothing went to the
  named host. A baseline takes that other origin out of a finding's identity,
  as it already did the application's own, so the same API failure on a
  preview is "still open", not new.

- The second-signup check is gone. It reported a second signup whose page
  answered with a generic failure, and it decided which messages were generic
  by matching English phrases, so it missed the same bug in any other language.
  Without the phrases nothing tells "Something went wrong" from a page that
  answers every failed signup with "This email is already registered", which is
  right for a second signup. Runs list 11 page checks, not 12. On bugbench the
  crawler finds 25 of the 30 planted bugs instead of 26 (crawler history lines
  at `7caa841` and `06db423`): the planted bug it no longer finds is one the
  benchmark expects the AI agent to find.
- The apostrophe-email check no longer reads the refusal's wording. A signup
  form that registered a new address is submitted twice more with the same
  fresh values: with an apostrophe in the address, and with a plain address.
  It is a finding only when the first is refused, at the page or with a 4xx and
  a message, and the second is accepted. A form that accepts the apostrophe
  address once only the address changes was refusing another field, and the
  check counts as run there. Where it cannot decide, as for a sign-in form, a
  server failure, or a plain address refused too, such as for a phone number
  the run already registered, it reports nothing and its coverage says why.
- `fix --headless` skips a finding about a failed request to a known
  third-party service, such as Segment, and says why, instead of running an
  agent on it. On a Segment settings proxy whose upstream was unreachable,
  `claude -p` made verify pass by answering 204 whenever the upstream address
  was not set, which is only where verify ran, and the run opened that as a
  pull request.
- The Action installs BreakMyApp once and installs the browser with the
  Playwright that BreakMyApp resolved. It installed the browser of a pinned
  `playwright@1.65.0` and then ran `breakmyapp@latest`, whose `^1.65.0`
  resolves to 1.65.1 and wants another Chromium build, so every run with
  Chromium, the default browser, failed with "Executable doesn't exist".
  Firefox and WebKit builds are the same in both releases. CI now runs the
  Action against `fixtures/broken`.
- The Action's comment names a baseline finding that this run did not reach by
  its ID in the baseline, as the Fixed list does. Each run numbers its own
  findings, so the bare ID could be another finding of this run in the same
  table.
- An exported test's `visit` helper, which every navigation after the first
  step goes through, waits for what the page is doing instead of for time.
  Before, it waited until no navigation had started for half a second (at most
  10 seconds), waited at most 5 seconds for the page to load, and went again
  up to twice without a word when its own navigation was dropped. Now it lets
  the page run what the last step queued, such as a form WebKit sends a moment
  after the click, and waits until every navigation the page started has
  failed, loaded its document, or turned out to be a file to save. When the
  page itself started a navigation that took the place of the test's, the test
  waits for it, goes once more, and says so in a `navigation` annotation in
  the Playwright report. Any other failure, such as an answer with no content
  that Chromium and Firefox drop with the same error, fails the test at once
  with the browser's error. None of these waits has a limit of its own, so the
  test's timeout bounds them: a page that keeps starting navigations of its
  own, one after another, now holds `visit` until the test times out.

Twelve options are gone from six commands, so there is less to read in
`--help` and less to test. Each one was a second name for another option, a
limit with one value that suits every run, or something the run can work out
for itself. A command given one of them stops with exit code 2 and one line
that says what to do instead. The values the removed options defaulted to are
the values runs now use, so a run that did not pass them does what it did
before, except that `report` opens the report only when its output is a
terminal and `badge` names the `origin` remote's default branch instead of
always `main`. The GitHub Action and the plugins passed none of them, and no
MCP tool takes one.

- `test --model`: use `--ai-model`, which it was another name for.
- `test --ai-max-steps`, `--ai-max-tokens`, and `--ai-max-actions`: AI
  exploration is capped by `--ai-max-cost`. The other limits stay at 60 model
  steps, 400,000 tokens, and 60 browser actions.
- `test --max-depth`: links are followed 4 deep, as in the MCP server's
  `run_test`. `--unlimited` still lifts it with the other caps.
- `mcp --max-actions`: the agent tools allow 200 browser actions per server
  session, as before. `run_test`'s `max_actions` still sets the crawl's limit.
- `report --no-open`: `report` prints the path and opens the report only when
  its output is a terminal, so `breakmyapp report | cat` prints the path alone.
- `replay --headless`: `replay` always shows the browser. `verify` replays
  without a window and runs the finding's check.
- `fix --agent-timeout` and `fix --remote`: each headless agent run gets 15
  minutes, and fix branches go to `origin`.
- `badge --repo` and `badge --branch`: the badge markdown names the repository
  of the `origin` remote and its default branch, else `main`. Without a GitHub
  remote it still says `OWNER/REPO` to replace, and when git has no default
  branch for `origin` it says the markdown names `main`.

## 0.5.0

`fix --headless` turns confirmed findings into pull requests with no one at
the keyboard, one per finding, each proven by `verify` (roadmap phase 10).

- `breakmyapp fix --all --headless` gives each confirmed finding, highest
  severity first, its own branch `breakmyapp/fix-<id>` from the current one.
  `claude -p` (edits accepted, only `npx breakmyapp verify` in the shell) or
  `codex exec --full-auto` fixes it from its brief within `--agent-timeout`
  minutes (15). BreakMyApp then runs `verify` itself against `--url` or the
  run's target, with `--auth` when needed and `--restart "<command>"` first
  for an app that does not reload. A verified fix is committed, pushed to
  `--remote`, and opened as its own pull request with `gh pr create`; without
  `gh` or a GitHub remote, the branch is pushed and the compare link printed.
  A fix verify rejects stays on its local branch, and an agent that changes
  nothing leaves no branch. It needs a clean working tree, returns to it after
  each finding, never commits the run folder or untracked files you had, and
  exits 0 only when every finding was fixed. Agent output is in
  `fixes/<id>.agent.log`.
- `fix` without `--agent` uses the agent this project used last, kept per
  project in `~/.cache/breakmyapp/agents.json`. A project's first fix still
  goes to Claude Code when `claude` is on the PATH.

The crawler reads what a page shows after each submit and click, without a
model. Until now a page that showed "NaN tasks", a name escaped as
`O&#39;Brien`, or an impossible date saved as another one went by unseen
unless an AI pass happened to look. On the planted-bug benchmark the crawler
alone goes from 18 to 24 of 30 bugs, with no false positive on the clean
build, in `npm run bench --no-history` runs made with the change, which are
not in `benchmark/bugbench/history.jsonl`. Those are planted bugs. On the two
AI-built apps in `benchmark/apps`, which nobody planted bugs in, these checks
found nothing: no bugs, and no false positives. Most of them had nothing to
test there. What ran was the broken-text and escaped-value checks after each
submit and click, and the shortcut keys on the Codex app, the only one that
listens for keys. Both apps take dates with a date picker and neither has a
file field, so the impossible-date and upload checks found no field. The
refused-email check needs a form that accepted a plain address first, which
neither crawl gave it: one app sends a signed-in visitor away from its signup
page, and the other's crawl found no email form.

- Broken text. After a submit or a click, text the page did not show before
  and that only a bug produces is a finding: `NaN`, `undefined`,
  `[object Object]`, `Invalid Date`, and HTML entities such as `&#39;` or
  `&amp;` shown as text. Code samples and editable fields are left out, and a
  page reports at most three. The check counts the element that shows it, so
  a replay holds however many times the steps ran before.
- A typed value shown escaped. When the page shows a value the form was
  submitted with, with its apostrophe or ampersand as an entity, the finding
  names the field. Its steps first save the form's valid values, so every
  replay starts from the same record.
- Impossible dates. A form with a date typed as text is also submitted with
  2026-02-30. When the application accepts it without an error and shows
  2026-03-01 or 2026-03-02 instead, that is a finding.
- A valid email refused. When a form accepted the plain address and refuses
  `o'brien+…@example.com` with a message about the email, that is a finding.
  A refusal that mentions a password, an account, or an address already taken
  is about credentials, so a login form is left alone.
- Uploads. The valid submit of a form with a file field now uploads a small
  PNG. A refusal that names PNG among the allowed types is a finding.
- Shortcut keys. On a page that listens for keys on the whole page, the
  crawler presses `/` and `?` with nothing focused, and reports what throws.

Two more checks catch a delete that removes the wrong record and a duplicate
signup the application answers with a generic error. The crawler alone now
finds 26 of the 30 planted bugs, with no false positive on the clean build: in
the nightly benchmark of 15 November on `93a56ac`, whose history line is in
that run's artifact, not in the committed history. Those are planted bugs too.
Neither check ran on the two AI-built apps: `benchmark/run.sh` passes no
`--allow-deletes`, so the delete check is off there, and the second signup did
not happen, because one app sends a signed-in visitor from its signup page to
the dashboard and the other's crawl found no signup form. The check skips such
a page without saying so. Those runs used the code of #8, before this release
narrowed the delete and signup checks.

- A delete removes its own row. With `--allow-writes --allow-deletes`, on a
  page whose form added a row, the crawler adds two rows of its own ("Delete
  check first bma-…" and "Delete check second bma-…"), clicks the delete
  button in the first, confirms, and reloads. When the first is still listed
  and the second is gone, that is a critical finding. A replay confirms it
  only when it sent at least three writes, the two adds and the delete, and
  the application refused none. The control clicked is in a row that shows
  text the run just typed, and a replay types texts of its own. It runs during
  the crawl, once per route pattern, so a run that spends its action limit
  still makes it. With `--verbose`, a page where it started but could not
  finish is named with the reason. It does not start on a page whose form
  opens behind a button, whose form the Enter check could not use, or after
  the action limit is spent, and says nothing then.
- A second signup says the address is taken. After a signup the application
  accepted, the crawler loads the page again and submits the same values. When
  it answers with a generic failure such as "Something went wrong" and says
  nothing about the address, that is a finding. It waits up to six seconds,
  past a "Checking…" message, for a slow check. A second signup during which
  any write request got a 429, from any origin, is not a finding, in the run
  or in a replay, and "try again" alone no longer counts as a generic failure.
  Once per route pattern.
- A delete is clicked on a button only, never through a link, even with
  `--allow-deletes`: a link dressed as a button, or a button inside a link, is
  a link. The delete pass and the agent's delete followed such a link when its
  address named a record the run created; they no longer do. A replay of their
  findings finds the control by its name as well as its place, and clicks
  nothing when it is gone or renamed, instead of the first button with the
  same name or whatever now sits in its place.
- The planted-bug benchmark gives the crawler pass `--allow-deletes`, so the
  delete check reaches `delete-removes-wrong-task`, as the AI passes have.
  `benchmark/run.sh` does not pass it on the AI-built apps.

Five of these checks rely on English words, so on an application in another
language they check nothing or less. The refused-email, second-signup, and
upload checks read the page's message by its wording. The impossible-date
check runs only on a field whose name or label says date, due, birthday,
deadline, or DOB, and recognizes the date the application saved instead only
as 2026-03-01, 03/01/2026, or with an English month name, and the delete check
only clicks a control named delete, remove, destroy, or trash.

An agent's hypothesis is confirmed only by its own check. Before, when the
check the agent stated did not show the bug, or already held right before the
last step, a new failure the replay happened to show confirmed the hypothesis
anyway, under the agent's title with the other failure's evidence and check.
Now that failure becomes a finding of its own, with its own title, check, and
replay. A hypothesis that stated no check is attached to it; one whose stated
check did not show the bug stays suspected under its own title, unless its
replay showed a failure the run already holds and the hypothesis describes it,
in which case it is attached to that finding. No agent finding is confirmed by
a detector failure any more.

For contributors: `AGENTS.md` guides coding agents working on this
repository, and `docs/EMPIRICAL_HYGIENE.md` lists the mistakes it has made
before, by lens. Every pull request's description reports a review against each
lens, and the new `Empirical hygiene review` check fails until that report
covers every lens at the head commit. The check reads the report; it cannot
tell whether the reviews behind it ran. `SPEC.md` matches the
CLI again.

## 0.4.0

An AI benchmark pass whose agent did not run, or stopped on an error such as
refused credentials, now fails with the error instead of reporting the
crawler's numbers as its own, and adds no history line. `findings.json` records
the error in `summary.agentError`.

The repository moved to `render-oss/breakmyapp`. Workflows use
`render-oss/breakmyapp/action@main`, the Codex plugin installs with `codex plugin
marketplace add render-oss/breakmyapp`, and the workload identity rules in
`benchmark/README.md` name the new repository.

Each finding carries its own proof, so a reviewer who did not run BreakMyApp
can judge it without opening a trace (roadmap phase 5).

- A proof line puts what was expected beside what the replay saw, read by
  the check that confirmed the bug: `the button "Save" was enabled`, `POST
  /api/save got 500`, `the field "Due" held "2026-03-02"`. When the steps have
  a last step that causes the bug, it also says what the page held right
  before it. The report, the fix brief, the terminal, the PR comment, and the
  MCP `run_test` result show it; `findings.json` has it as `proof`.
  `breakmyapp verify`, and the baseline replays that use it, end with what
  they saw too.
- A suspected finding says why no replay confirmed it: how many replays ran
  and how, and what the page held instead, or that the check already held
  before the last step, or that a step could not run again.
- Each confirmed finding gets a marked screenshot: the screen cropped to the
  element the check is about, or the control the last step used, with a box
  around it (`evidence.marked`). The whole screen follows it in the report.
- The report shows the console message or request the check is about first
  and folds the other lines.
- Every finding says why the expected behavior is right (`rationale`), and
  what that rests on: text on the page, a convention, or another page of the
  app. The AI agent's `propose_bug` requires `why_expected` and `basis`, and
  the reviewing model rejects a hypothesis whose expected behavior rests on
  none of these. Crawler findings carry the rule of their check.
- Severity follows a written rubric of four impacts: data loss is critical, a
  blocked task high, wrong information medium, and cosmetic low. The agent
  names the `impact` and the severity follows; the reviewer corrects the
  impact, not the severity. The README lists the rules. A form that says it
  saved and shows the old value after a reload is data loss, so the crawler
  now reports it as critical instead of high.

A run can be compared with an earlier one, so a pull request shows what it
changed and not every bug the app already had (roadmap phase 6).

- `--baseline <run>` labels each finding new, still open, or flaky (confirmed
  in the baseline, only suspected now). A confirmed finding of the baseline
  that this run did not see is replayed against this run's target with its
  saved check, as `breakmyapp verify` does: fixed when the check no longer
  holds, still open when it does, and not checked when its steps no longer
  run. Two findings match by signature, then by page pattern, viewport, and
  saved check, after the origin, the run tag, and record numbers are taken
  out, so a preview address compares with another. `--baseline` takes
  `latest`, a run ID, a run folder, or a `findings.json`. The terminal
  summary, the report, and `findings.json` (`summary.changes`, `baseline`, and
  each finding's `change` and `baselineId`) show the result. On the
  planted-bug benchmark, two crawler runs with one bug turned off in the
  second report that bug fixed and nothing new.
- `breakmyapp ignore <id> --reason "…"` writes `.breakmyapp/ignore.json` in the
  project folder, keyed by signature, for the team to commit. Ignored findings
  stay in the report under a fold with their reason, and leave the counts, the
  score, `fail-on`, the PR comment, and `fix --all`. `--remove` undoes it.
- The GitHub Action downloads the latest `breakmyapp-report` artifact of the
  pull request's base branch as the baseline (`baseline: auto`, the default;
  it needs `actions: read` and runs of the workflow on that branch). The
  comment leads with new and fixed findings and folds the ones still open.
  `fail-on` gains `new-critical`, `new-high`, `new-medium`, and `new-low`, so
  an old bug does not block an unrelated pull request. New outputs: `new` and
  `fixed`.
- The MCP `run_test` tool takes a `baseline` and reads the ignore file too.
- `breakmyapp verify --auth <file>` starts from a storage state, for a finding
  behind a login that saved no cookies of its own. Before, a finding of a run
  with `--auth` replayed on the login page and exited 2. The baseline replays
  use the run's own storage state the same way.
- The report's row of numbers at the top lays out in a row again. Its grid
  rule was invalid CSS, so current browsers dropped it and stacked every
  number in one column.

The crawler checks what the application keeps, without a model. Until now it
found a bug only when something threw or a request failed, so a save that was
lost, one Enter that saved twice, and a view that broke the next visit went by
unseen. On the planted-bug benchmark the crawler alone goes from 12 to 18 of
30 bugs, with no false positive on the clean build.

- A saved value must be there after a reload. On a form that edits a record
  (every text field is filled in when the page loads, and the button says
  Save, Update, Rename, Apply, Change, Edit, or Set), the crawler types a new
  value, chooses another option in each select, submits, and loads the page
  again. When the application accepted the form without showing an error and
  a field holds its old value again, that is a finding: `The "Rename" form
  does not save Project name: the old value is back after a reload`. Emails,
  passwords, numbers, and selects for a language, role, plan, or status are
  left as they are. A typed value that the page shows somewhere else after the
  reload was kept as a new row, so that is not a finding.
- A click or a choice that changes the cookies or the local storage is
  followed by a reload of the page, at most four times per page. What fails on
  that visit and did not fail on the first one is a finding whose steps hold
  the click, such as a filter kept in local storage that the page cannot read
  back. The crawler then puts the storage back and goes on with a page that
  works. Before, the crawler's own reloads threw away what they saw.
- Enter in a form. After a form added a row with its button, the crawler
  fills it again and presses Enter, in the field with a key handler of its
  own when there is one. When the Enter sends more requests than the button
  did and adds more rows, that is a finding: `Pressing Enter in Title submits
  the "Add task" form twice`. At most two forms per page.
- A drag. The first draggable item of a page is dragged onto the third of its
  list, and a failed request or an exception is recorded like one from a
  click.
- A confirm dialog that is dismissed must send nothing. The crawler always
  dismissed a confirm, and a page that archived or deleted anyway did so
  unnoticed. Now the state-changing requests that a page sends to its own
  origin after the crawler dismisses a confirm are held back before they reach
  the server, and are a finding: `Dismissing "Archive this project?" still
  sends POST /api/projects/1/archive`. Nothing is changed, so the finding can
  be replayed: its dismissal step carries `"guard": true` in `findings.json`,
  and the replay, `breakmyapp verify`, and the exported Playwright test hold
  the request back the same way. A request to a path that names tracking,
  analytics, events, or logs is held back too, and is not a finding. The agent
  answers dialogs itself and is not guarded.
- A text field whose name or label says date, due, deadline, birthday, or dob
  gets `2026-01-15` instead of `Test value bma-7f3a1c`. A form with a due date
  typed as text was refused every time before, so nothing after it was tried.
- These checks run once per page, in the desktop pass, and only with
  `--allow-writes`, except the reload after a change of stored state and the
  drag, which a run without it also makes with its writes blocked.

A finding that a run sees while signed in to an account it created itself can
be confirmed. Before, its replay met the login page, or signed up with the
run's email address again and was refused, so the finding stayed suspected.
The first AI pass on an app built by an AI app builder lost its one real
finding this way.

- A replay signs up with an email address of its own. When the application
  accepts a form with an address the run made up, the step that typed it is
  marked `unique` in `findings.json`. Every replay of those steps types a new
  address there (`qa.tester+bma-7f3a1c-k3x9aa@example.com` for
  `qa.tester+bma-7f3a1c@example.com`), and the same one wherever the steps use
  the address again, such as a later login. This holds for the replay that
  confirms a finding, `breakmyapp verify`, `breakmyapp replay`, and the
  exported Playwright test, so they also work against a reset database. A signup the application
  refused, and a login with an address registered earlier in the run, replay
  as recorded.
- A failure the crawler or the agent's own steps hit behind a login the run
  made: when a fresh context does not show it, the replay first signs up for
  a new account with the run's signup steps, then runs the finding's steps.
  The signup becomes part of the finding's steps, so `verify` and the exported
  test need nothing from the run. This is only for failures the detectors
  find again by their signature (an exception, a failed request, a missing
  page). A check an agent stated about what the page shows is never replayed
  in another account, where it could hold for another reason.
- When that does not show it either, as for a failure on a record of the run's
  own account, the replay uses the run's cookies and local storage. The agent's
  hypotheses already did this; the crawler now does too, once it has signed up.
- `verify` no longer reports such a finding as fixed when its saved cookies
  have stopped signing in. A finding confirmed with the run's cookies records
  where the same steps end without them, usually the login page. A later replay
  that ends there exits 2 and says the session expired or the database was
  reset; the exported test fails with the same reason instead of passing.
- A signup counts as signing the run in only when the application accepted it,
  the form had a password, and the context's cookies or local storage changed.
- The agent is told when it types an address that the crawler already
  registered, and when a hypothesis with every step of the session could not
  be replayed, that it can propose it again from the last navigation.

Steps that open a record they created by its address, such as `/projects/4`
or `/#/projects/4`, replay in a new account or a reset database, where the
record has another number. Before, the replay opened an address that held
nothing there, the next step failed, and the finding stayed suspected.

- The agent records how it came to the address of a record. A `navigate` step
  to such an address keeps the link on the page before it that pointed there,
  by role and name (`via` in `findings.json`). A click or a submit that ends
  on such an address keeps it (`lands`). Only addresses with a number or an id
  in the path or the hash route get either.
- A replay performs the same steps. For a `navigate` step with a link, it
  goes to the recorded address when a visible link on the page still has it.
  Otherwise it goes where the link with that role and name points, when that
  is the same page with another number. The step is still a load of the
  address, not a click.
- When a step ends on the same page with another number than in the run, the
  replay uses that number from there on: in later addresses, in link
  selectors, and in the check, so a check on `POST /api/projects/4/done` is
  held against the request for the replay's own project. What the replay saw
  goes to the detectors in the run's numbers, so a failure keeps its
  signature. A number is only changed together with the name before it
  (`/projects/4`), never as part of a longer number, and nothing is learned
  from a step that ends on another page, such as the login page.
- This holds for the replay that confirms a finding, `breakmyapp verify`,
  `breakmyapp replay`, and the exported Playwright test. The fix brief says
  so for a finding whose steps open a record.

Not covered: an address with the record's id in the query string, or with a
slug instead of a number, replays as recorded.

Findings on the page of a record the run created confirm without the run's
cookies in two more cases. Before, both were confirmed with the cookies of the
run's own account, so after a database reset `breakmyapp verify` said the
cookies no longer sign in, and the exported test failed for the same reason.

- The crawler's findings on such a page. When a form of the crawl creates a
  record, the page of that record is explored with the steps that created it
  first: the load of the page with the form, the fills, and the submit. When
  the submit ended on the record's page, the submit keeps that address
  (`lands`). When the crawl found the page through a link that appeared on the
  page with the form, the steps load that page again and the load of the
  record's page keeps the link (`via`). A replay, after the run's signup
  steps, creates a record of its own and opens it. With several submits on
  the page, the one that typed what the link says is used, and one the
  application accepted before one it refused. Only addresses with a number or an id get these steps;
  other pages, and the mobile and delete passes, are explored as before.
- A failure the detectors see after the agent's own steps on such a page. Its
  replay tries the steps since the last navigation first, and that short
  sequence starts at the record's address, which only the run's account can
  open. Every step sequence is now tried without the cookies before any is
  tried with them, so the whole sequence, which signs up and creates the
  record, confirms the finding in a fresh context. The whole sequence is
  replayed only when the short one did not show the failure, as before; a
  finding whose short sequence reproduces costs no extra replay. This holds
  for the crawler's findings too.
- A finding confirmed after the run's signup steps says so when a record of
  the steps had another number in the replay, as other findings do.
- Firefox runs without its form history: the run, every replay, `verify`, and
  the exported test of a finding in Firefox. Firefox lists what earlier forms
  sent under a field with the same name. A run types the same value into many
  forms, so the list opened under the second field, over the button below it,
  and took the click meant for the button: the form was not sent. The longer
  steps above type a name into the signup and into the form that creates the
  record, and their exported test lost that click in about one run in five
  with every processor busy, and once in CI. The exported test adds the setting
  (`browser.formfill.enable`) to the launch options of the Playwright config
  and keeps the rest of them.
- An exported test no longer fails when it goes to an address while the page
  is still going somewhere itself. The steps above click "Sign up" and go to
  `/app` on the next line, and the application redirects to `/app` after the
  signup. When the two overlapped, the test's `page.goto` failed with
  "Navigation to /app is interrupted by another navigation to /app" (once in
  CI, in WebKit), or with `net::ERR_ABORTED` in Chromium and
  `NS_BINDING_ABORTED` in Firefox. BreakMyApp's own replay waits after every
  step; a test did not. Every navigation of an exported test after its first
  step now goes through a small `visit` function in the test: on one of these
  three errors it waits until no page has loaded for half a second and goes
  again, at most twice. Any other error fails the test as before.

Three changes from the first AI pass on the builder apps.

- The default `--ai-max-steps` with OpenAI is 60, the same as with Anthropic
  (was 30). On both builder apps, 30 steps ended after signup, a project, and
  a few tasks, before the agent reached settings, archive, or a reload.
- An application that stops answering during a run is one finding, "The
  application stopped answering during the run", and the run stops there.
  Before, every address the crawler and the agent tried next became its own
  high finding. BreakMyApp checks the origin for a few seconds first, so a dev
  server that restarts is not an outage.
- A run with a suspected finding no longer reads as a clean run. The score
  still deducts only confirmed findings, but the terminal summary, the report,
  and the badge show the number of suspected findings next to it, and the
  green "No confirmed bugs" line and the green badge are kept for runs with
  nothing suspected.

Three changes from the second AI pass, on the rebuilt builder apps. That pass
found the sidebar-count bug of the earlier Codex build again and still left it
suspected, and reported nothing on an app that calls a task due today overdue.

- A project card is found again in a replay. The link the agent came through
  (`via`) is now looked up by the same text it was recorded with. Before, the
  lookup went by role and accessible name, and for a card that is one link
  around a heading and a paragraph the two differ: the text is
  `Roadmap0 tasks`, the accessible name `Roadmap 0 tasks`. No such link ever
  got a `via`, so the replay opened the run's project number in a new account
  and the finding stayed suspected. The exported Playwright test looks the
  link up the same way.
- A hypothesis that comes back with the steps since the last navigation is
  reviewed with the steps that are left out. `request_reproduction` recommends
  this after a replay of the whole session could not perform a step, and the
  shorter replay can use the session's cookies. The reviewer saw only the
  short steps, read the claim as one about state nothing creates, and rejected
  what it had accepted a moment before. It now gets the title of the finding
  that is restated and up to 60 earlier steps of the session, and is told that
  what they created still exists for this replay. Any other hypothesis is
  reviewed as before.
- A new edge case for date fields, `today`: the date of the day in the
  browser's timezone. It is suggested second, after `feb_30`, in place of
  `leap_day`, which the agent can still ask for. An application that keeps its
  own idea of the day, such as UTC for every new account, calls a task due
  today overdue for part of every day, and no other value shows it. The step
  is marked `today` in `findings.json`, and a replay on another day
  (`verify`, `replay`, the exported test) types the date of its own day. The
  agent and the reviewer are told to keep the date out of the check, so the
  check still holds on that day.

The agent no longer acts on an element other than the one it listed. A ref
with a selector names a place on the page, such as the button of the third
row, and it was forgotten only when the address changed. A form that answers
with a redirect to the same address reloads the page and kept the refs. On a
task list, the agent added a task and then clicked its ref for "Mark as not
done"; the new task was in that row by then, the click marked it done, the
step was recorded as `click "Mark as not done"`, the replay clicked the same
row, and a finding that the button raises the done count was confirmed
against a correct application.

- Every tool that takes a ref reads the element again before it acts, the way
  `list_interactive_elements` reads it. When the element at the selector has
  another name, or is no longer one the list would show, the tool does
  nothing and says what was listed, what is there now, and to list again.
  This covers a page that reloads and one that renders again without a
  request. The destructive-action policy judged the listed name, so it too
  could pass a click on a button with another name; it no longer can.
  A ref found by a label, by a role and name, or by a link's address is not
  read again: those find the element by what it is. The text in a rich text
  editor, which the run itself changes, does not count as its name.
- A replay does not click a button whose name changed. A click or submit step
  with a selector and a name uses the selector while the button there has the
  name. Otherwise it clicks the button with that role and name, and fails when
  there is none, so the finding stays suspected. This holds for the replay
  that confirms a finding, `breakmyapp verify`, `breakmyapp replay`, and the
  crawler. The exported Playwright test still clicks by the selector first.

## 0.3.0

The crawler gets through the shapes of the first two AI-built benchmark apps.
Before, it explored one page of the Codex app, and on the Claude Code app it
never added a task, renamed or archived a project, or saved the settings.

- A hash route is a page. `#/projects` and `#/settings` are explored as
  separate pages, a link to `#/projects/3` is followed, and findings show the
  route as `/#/projects/:id`. A hash that points inside a page, such as
  `#pricing`, is still ignored. Before, every view of a hash-routed
  single-page app counted as the page already seen.
- Forms the crawler skipped are filled and submitted:
  - a form in a closed `<details>`: the crawler clicks its summary first, and
    the click is one of the finding's steps;
  - a form with a disabled or read-only field: the other fields are filled;
  - a form that a button shows, such as the form in a New project dialog, at
    most two per page;
  - the fourth and later forms of a page, when earlier ones have no fields.
    The cap of three forms per page now counts only forms with fields.
- With `--allow-writes`, a form that is one button, such as Archive or Mark
  done, is submitted. After a page's forms are submitted, the crawler reads
  the page again and tries what the new row brought: its one-button forms,
  buttons, and checkboxes, at most four per page, and it follows the link to
  the new record. A checkbox or switch outside a form is clicked like a button.
- At most two pages of one route with an identifier, such as `/projects/:id`,
  are explored, plus one of a record the run created when neither of the two
  is. `--unlimited` explores them all. The mobile pass takes one page of each
  route before a second page of the same template.
- A page that two addresses redirect to, such as the dashboard after `/login`
  and `/signup`, is explored once.
- The crawler and the agent never log out, with or without `--allow-writes`:
  a Log out or Sign out button is not clicked and a `/logout` link is not
  followed. Before, `--allow-writes` allowed both, which ended the session
  that the rest of the run and every replay needed.

- AI exploration costs less per step. An action's result now says what
  changed (the start of the new page after a navigation, or the text that
  appeared), so the agent rarely needs `get_page_state`, and it batches
  independent tool calls into one turn. The reviewer caches its system prompt,
  answers page surveys and reviews without extended thinking, and sees the
  hypotheses it already rejected on the same page. Each run writes
  `agent-usage.json` with the tokens and cost of every model call.
- The default `--ai-max-steps` is now 60 with Anthropic and 30 with OpenAI
  (was 40 for both). Haiku's cheaper steps buy more of them for less per
  confirmed bug; gpt-6-luna runs several actions per step now, so 30 steps do
  the work 40 did.
- The agent can authenticate without an API key in GitHub Actions, through
  workload identity federation. With `ANTHROPIC_FEDERATION_RULE_ID` and
  `ANTHROPIC_ORGANIZATION_ID`, or `OPENAI_IDENTITY_PROVIDER_ID` and
  `OPENAI_SERVICE_ACCOUNT_ID`, in a job with `id-token: write`, the client
  exchanges a GitHub OIDC token for a short-lived access token and mints a
  fresh one before it expires. `--ai auto` counts these as credentials. An API
  key still wins when both are set.
- A hypothesis can state what the agent saw go wrong, not only text on the
  page or the address. `propose_bug` takes `element` (a ref, or the exact text
  an element shows) with `element_state` (enabled, disabled, visible, hidden,
  checked, unchecked, focused), `element_count` (how many matching elements the
  last step adds, such as two rows for one Enter), or `field_value` (a value
  other than the one typed), plus `console_error` and `request` (method, path,
  and status). Every check given must hold. Each kind works in the live
  verifier, `breakmyapp verify`, and the exported Playwright test, and a
  finding with several checks saves them as one `all` assertion.
- The control check: before it confirms the agent's checks, the replay runs
  them right before the last step. When they already hold there, the page was
  like that before the step, so the hypothesis is not confirmed by them, and
  the agent is told why. Steps with a single action skip it.
- A stated console error or request that the run already records is added to
  that finding instead of becoming a second one.

- The agent gets six inputs beyond click and type: `hover_element`,
  `press_key` (one key, with an optional target), `scroll` (the page or an
  element), `drag_element`, `upload_file` (an image, PDF, CSV, empty, or
  12 MB file that BreakMyApp makes; never a file from disk), and
  `respond_dialog`. A native dialog now stays open for the agent: the action
  that opened it and `get_page_state` name it, and the agent accepts or
  dismisses it. Dismiss is the default; accepting needs `--allow-writes` and
  never confirms a delete or a payment. Without `--allow-writes`, the
  state-changing requests a hover, key, scroll, drag, or upload sends are
  blocked. Each input is an action kind in `findings.json`, replays in
  reproduction and `breakmyapp verify`, and exports to the Playwright test; a
  dialog answer becomes a `page.once("dialog")` handler before the step that
  opens it.
- The element list marks what each control needs: `opens_popup` on a button
  that declares a menu, `takes_file` on a file field, and a new `targets` list
  of other elements marked `hover`, `draggable`, `accepts_drop`, `editable`,
  or `takes_file`. It finds them by the events they listen for, so a span
  with a hover handler counts. A page with keyboard shortcuts says so.
- The crawler opens menus. It clicks each control that declares a popup, or
  hovers one with its own hover handler, lists what appeared, clicks up to four
  new items in it, and presses Escape. A menu in the site header is opened once
  per run and viewport.

- AI exploration uses two models. A cheap exploring model drives the browser:
  `claude-haiku-5-5` for Anthropic, `gpt-6-luna` for OpenAI. A stronger
  reviewing model gets one call for each `propose_bug`, rejects weak
  hypotheses before a replay is spent, and sharpens the assertion. It also
  reads each new page once, at most 20 per run, and returns up to three leads
  for the exploring model to check: `claude-opus-5-5` for Anthropic,
  `gpt-6.1-sol` for OpenAI. `--ai-model`
  sets the exploring model (`--model` stays as the same flag), and
  `--ai-review-model` sets the reviewing model, or `none` to turn the review
  off. A failed review lets the hypothesis go on as proposed.
- The run summary and the HTML report show the dollars per confirmed finding
  beside the total cost. `findings.json` adds `summary.agentConfirmed`.
  `--ai-max-cost` counts both models.
- Element lists send only what changed. Refs stay the same on a page, an
  element sent on the same page in the last four turns is left out, and so
  are links listed on another page, such as the site navigation. The rest
  comes ranked, and `list_interactive_elements` takes `match` and `full` for
  the rest. Page results count console and network failures already reported
  in the session instead of repeating them.
- Text that no one sees no longer counts as visible. The `visible_text`
  check in the verifier, `breakmyapp verify`, and the exported test, and the
  page text the agent and the reviewing model read, leave out screen-reader-only
  labels, clipped or collapsed boxes, closed `<details>` content,
  `<noscript>` text, and SVG text in `<defs>` that an animation copies. Before, a hidden "Body" section label confirmed as a
  stray-text bug. The text keeps CSS text transforms and tabs between table
  cells, as `innerText` does.
- The `visible_text` check counts each run of white space as one space, as
  Playwright's `toHaveText` does. Before, text across two lines, such as two
  options of one select, never matched, and a real overlap of price ranges
  stayed suspected.
- The reviewing model says what proves a bug. For a console error, an
  uncaught exception such as a hydration error, or a failed request, it
  removes the text and address checks, so only the error itself confirms the
  finding. Before, a hydration error was confirmed by the page heading, which
  a fixed page also shows, so `verify` could never report it fixed.
- An exception whose message contains a link, such as "Minified React error
  #418; visit https://react.dev/...", counts as the application's own. The
  detector read the source of an exception from the first URL in its stack,
  so it took the link in the message for a third-party script and dropped
  every minified React error, hydration errors included.
- A failure that confirmed an agent's hypothesis is not recorded again when a
  later click logs it. Before, one failed request showed as two confirmed
  findings.
- A hypothesis about a failure the run already holds, such as a failed
  request or an exception a detector recorded, is added to that finding
  instead of becoming a new one. When its replay reproduces the failure, a
  suspected finding becomes confirmed and keeps its ID. An exception first
  logged by a click counts as the same failure when the replay sees it at
  load. Before, the hypothesis showed as a second finding: suspected for a
  failed request, confirmed for an exception. The hypothesis must name the
  failure (two words of its path and status, or of its message), so a
  hypothesis about something else on the same page stays its own finding.
- Compaction runs above 60,000 tokens of context, at most once every 20 turns,
  and keeps the last four turns. On Anthropic a second cache breakpoint keeps
  the unchanged part of the transcript cached, so a compaction rewrites only
  the turns since the last one.

## 0.2.0

- A telemetry endpoint: `telemetry/server.mjs` receives the
  runs that the CLI sends after consent, and `render.yaml` deploys it to
  `s2p.breakmyapp.ai` with a Postgres database on the private network.
  It refuses any field that `docs/telemetry.md` does not list, and stores each
  run with the day it arrived, no IP address, and no headers.
- The CLI sends telemetry to `s2p.breakmyapp.ai` instead of
  `telemetry.breakmyapp.ai`. DNS blocklists often block host names that
  contain "telemetry".

- `--browser firefox` and `--browser webkit` test in Firefox and WebKit.
  Chromium stays the default. The findings file records the engine in each
  finding's `browser` field, and `replay` and the exported Playwright tests
  use it. Error text that differs by engine, such as `can't access property`
  in Firefox and `undefined is not an object` in WebKit, and network error
  codes such as `NS_ERROR_REDIRECT_LOOP`, are normalized, so one bug has the
  same signature in every engine.
- `breakmyapp mcp --browser` runs the MCP session in Firefox or WebKit.
  `verify` and the MCP `verify_finding` tool replay each finding in the
  engine that recorded it, as `replay` does.
- The GitHub Action takes a `browser` input and installs only that engine.
- CI runs the browser tests in Firefox and WebKit as well as Chromium.
- The mobile pass clicks the buttons, chooses the select options, and fills
  and submits the forms on its pages, with the same policy, per-page caps,
  and action budget as the desktop pass. It finds them again at 390×844, so
  a menu button or a filter drawer that only a phone shows is exercised.
  Findings from it carry `viewport: "mobile"`.
- An exported test for a mobile finding runs at 390×844 with touch.
- Each finding saves the check that confirmed it, as an optional `assertion`
  in `findings.json`: `visible_text`, `url_contains`, `no_page_error`,
  `http_status`, or `layout` for the responsive checks. Schema version 1 is
  unchanged; files without it still parse.
- The exported Playwright test runs that saved check. Before, a test for an AI
  finding checked only for page errors, so a wrong-link or wrong-text test
  passed on the broken app.
- `breakmyapp verify <id>` replays a finding's steps in a fresh browser and
  runs its saved check. It exits 0 when the bug is fixed, 1 when it still
  shows, and 2 when the steps no longer run. `--url` retargets the steps to
  another origin. It uses BreakMyApp's own Playwright, so the project needs no
  Playwright install. A finding that needed stored state replays with the
  cookies and local storage saved in `state/<id>.json`.
- `breakmyapp fix <id>` writes `fixes/<id>.md` in the run folder and hands a
  two-line prompt that names it to `--agent claude`, `codex`, `vscode`,
  `copy`, or `none`. The default is Claude Code when `claude` is on the PATH,
  else the clipboard. `--all` hands over every confirmed finding.
  Every run writes a brief per confirmed finding.
- The brief lists likely source locations: stack frames mapped to project
  files through the app's source maps, and git-tracked lines that contain the
  wrong text, address, or request path.
- The HTML report has Fix in Claude Code, Fix in Codex, Copy prompt, and Fix
  all. The run records its project folder for the links; shared cards and the
  report's embedded data leave it out.
- The MCP server has `get_fix_brief` and `verify_finding` tools and a
  `fix_finding` prompt. The Claude Code plugin has a `/breakmyapp:fix`
  command, and the Codex plugin has the same instructions as the
  `breakmyapp-fix` skill. The fix-loop skill proves fixes with `verify` instead
  of installing Playwright.
- The GitHub Action's PR comment shows each confirmed finding with its fix
  prompt in a code block.
- `fixtures/broken` has a wrong link for the AI tests, and `FIXED=1` serves
  the same app with every defect fixed, for the fix and verify tests.
- Safe writes on staging. `--setup "<command>"` runs before the crawl and
  writes a storage state for a fresh test account to
  `$BREAKMYAPP_STORAGE_STATE`. `--teardown "<command>"` runs after the report
  is written, also when the run or the setup fails or is interrupted.
- Every POST, PUT, PATCH, and DELETE to the target origin goes to
  `writes.json` in the run folder, with the record ID from the response. The
  teardown command gets its path in `$BREAKMYAPP_WRITES`.
- Synthetic names, emails, titles, and free text carry a run tag such as
  `bma-7f3a1c`. The crawler and the agent's `fill_input` share one source of
  test data; `fill_input` types a tagged value when the agent gives none.
- `--allow-deletes` permits delete controls only on records the run created
  and listed in the ledger, and clicks them with a locator scoped to that
  record. The crawler deletes after the crawl. Financial controls stay
  blocked.
- `--allow-writes` against a remote origin needs that origin in
  `writeOrigins` in `breakmyapp.config.json`. Local origins are unchanged.
- The crawler and the agent no longer follow a link whose text or short path
  segment names a delete, such as `/items/17/delete`, and treat sign-out
  links like sign-out buttons.
- Ctrl-C or SIGTERM while the setup command runs stops that command, runs
  teardown, and exits with 130.
- The GitHub Action takes `allow-deletes`, `setup`, and `teardown`. `breakmyapp
  mcp` takes `--allow-deletes`, keeps the ledger, and checks `writeOrigins`.

- Standalone AI mode runs on OpenAI models: `--ai openai`, or `--ai auto` when
  only `OPENAI_API_KEY` is set. The default model is `gpt-6.1-sol`. The adapter
  uses the Responses API without server-side storage, sends screenshots as
  images, reads cache hits and writes from the usage report, and elides old
  tool results by the same rule as the Anthropic adapter.
- The price table covers OpenAI models, so `--ai-max-cost` works for them. A
  model ID matches a table entry only exactly or with a dated suffix, so
  `gpt-5` never prices `gpt-5.6-sol`.
- A Codex plugin in `plugins/codex` bundles the same MCP server and fix-loop
  skill as the Claude Code plugin. `codex plugin marketplace add
  render-oss/breakmyapp` makes it installable from `/plugins`.
- The GitHub Action and the benchmark script accept `openai` as the AI
  provider.
- The Cursor rule in `plugins/cursor` is removed. Cursor can still connect to
  `breakmyapp mcp` as an MCP client.
- A planted-bug benchmark in `benchmark/bugbench`: the task tracker from
  `benchmark/prompt.md` with 30 bugs that `BUGS=` turns on by name.
  `npm run bench` runs the crawler and an AI pass per provider key against the
  all-bugs and clean builds, scores findings against `bugs.json` without an
  LLM judge, and appends recall, precision, false positives on the clean build,
  dollars per confirmed finding, and minutes to the first confirmed finding to
  `history.jsonl`. A gate fails a change that lowers recall or precision or
  raises the cost per finding. CI runs the crawler pass on every pull request.

## 0.1.3

- A Sentry tunnel on the application's own origin counts as Sentry traffic,
  so a rate-limited envelope post is not an application failure.
- A console error or exception that already shows when a page loads is one
  finding, whatever interaction logs it again on that page.
- A hypothesis can name the address its steps end on with `url_contains`, so
  a link that opens the wrong page confirms by the page it opens. The page
  title counts as visible text.
- Large tool results in old turns of the AI transcript are elided once the
  transcript passes 120,000 tokens, at most once every ten turns so the
  prompt cache keeps serving the steps between. A long run no longer grows by
  a page of elements every step.
- When a fresh browser context does not show a hypothesis, reproduction tries
  again with the cookies and local storage of the context that found it, and
  says so in the note. Bugs that depend on stored state now confirm.
- `propose_bug` refuses visible text that the steps typed into a field, and an
  address check that the steps' own navigation would satisfy, since neither
  proves anything. A hypothesis much like a suspected finding on the same page
  gets a note saying so.
- Reproduction waits up to three seconds for visible text, so a validation
  message that shows after an asynchronous check can confirm a hypothesis.
- Reproduction waits a moment after the steps for errors thrown once the page
  has settled, such as a React hydration mismatch.
- `--ai-max-tokens` counts tokens not served from the prompt cache. Cache reads
  are most of a long run and cost a tenth, so the cost cap is the better guard.

- The agent is told its action budget and asked to use it. When it stops with
  most of the budget left, the loop lists the crawled pages it has not visited
  and asks it to go on, up to twice.

- A `beforeunload` prompt is accepted instead of dismissed. Dismissing it kept
  the tab on a page with unsaved changes, and every later navigation failed
  with ERR_ABORTED, which reported every page of an authenticated app as broken.
- Pages may write to the clipboard, as they can for a real user, so "Copy"
  buttons no longer log a permission error.
- A failed request is one finding wherever it was triggered. The same endpoint
  failing with the same status from several pages or clicks is recorded once,
  with the other pages as occurrences.
- A failed Next.js prefetch (a request with the `_rsc` parameter) is rated low.
- Reproduction of a failed request or exception first replays only the steps
  since the last navigation, and falls back to the whole sequence. Findings
  carry the shorter sequence when it is enough. An AI hypothesis uses the steps
  since the last navigation unless the agent passes `steps_from: "all"`.
- AI exploration no longer ends when the crawl time cap runs out. `--timeout`
  bounds the crawl; the `--ai-max-*` flags bound the exploration.
- The AI transcript is cached between steps. A long session pays the full
  input rate only for what is new on each step.
- A 404 for a path the agent typed is not a finding. A missing page counts
  only when the site links to it.
- The agent sees which links are hidden, for example inside a closed menu,
  and is told to open the menu or go to the address instead of clicking them.
- An AI hypothesis's visible text is checked in every frame of the page, so a
  message inside an embedded widget, such as a CAPTCHA badge, can confirm it.
- The agent clicks links as a user would instead of going to their address,
  so a link that opens the wrong page or a missing page reproduces as a click.
  A click that lands on an error page now records the page's status.
- An AI hypothesis belongs to the page where the agent saw it, not the first
  page in its sequence.

## 0.1.2

- Accessibility checks are off by default. `--a11y` on `test` and `mcp`, and
  the `a11y` Action input, turn axe-core on. Only WCAG rules run, and the same
  rule on the same elements counts once across pages.
- A control covered by a sibling block in normal flow is no longer reported as
  blocked on mobile; only a positioned cover counts. Controls inside collapsed
  sections are no longer treated as visible.
- Console messages that name only vendor or foreign URLs, such as a CSP block
  of an ad pixel, are no longer findings.
- Console errors logged from another origin, such as a third-party iframe, or
  by a known vendor script are no longer findings, and exceptions whose stack
  starts in such a script are dropped too.
- The mobile menu check accepts any newly visible links, an opened menu or
  dialog, or an aria-expanded toggle as the menu opening, not only header links.
- `--unlimited` lifts the page, action, depth, and time caps. `--timeout`
  still applies when given, and the AI cost cap always applies. `run_test`
  over MCP takes `unlimited` too.
- `--ai-max-cost <usd>` stops AI exploration at an estimated dollar amount,
  5 by default, from a built-in price table for Anthropic models. The AI
  summary line and `findings.json` report the estimate.
- The AI summary line splits tokens into input, cached input, and output, and
  `findings.json` carries the same numbers under `summary.agentTokens`.

## 0.1.1

- A failure seen while a page loads is one finding across the site, with the
  other pages listed as occurrences, instead of one finding per page.
- Known analytics, consent, and monitoring vendors are recognized by host and
  by proxied path, rated low, and grouped per vendor.
- `--ignore <pattern>` on `test` and `mcp`, and an `ignore` input on the Action,
  leave out failed requests by substring or glob.
- An unhandled exception is merged into a failed request only when that request
  is the single candidate cause.
- The GitHub Action runs npx with `--prefix` so the checked-out project's
  `package.json` can no longer stop it (`EOVERRIDE`). The README, site, and
  plugins document `bunx`, `pnpm dlx`, `--prefix`, and a global install for the
  same reason.

## 0.1.0

First working release.

- `breakmyapp test`: deterministic exploration of a running web app with
  console, network, navigation, form, responsive, and accessibility detection;
  every finding reproduced in a fresh browser context; live terminal output;
  `findings.json`, an HTML report, a Playwright test per finding, screenshots
  and traces.
- `breakmyapp mcp`: the toolbox for coding agents over MCP, plus `run_test`.
- `--ai anthropic`: the standalone planning loop with step, action, and token caps.
- `breakmyapp card`, `breakmyapp badge`, `breakmyapp replay`, `breakmyapp report`.
- The GitHub Action, the Claude Code plugin, Cursor rules, and the Codex snippet.
- Opt-in telemetry, asked once after the first report.

## 0.0.2, 0.0.1

Placeholder releases that reserved the package name.
