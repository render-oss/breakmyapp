# BreakMyApp

Product specification

Version: 2.0
License: Apache 2.0
npm package: `breakmyapp`
Domain: `breakmyapp.ai`

## 1. Mission

Build the easiest way for developers to discover and fix bugs in running web applications.

Tagline: Find out what breaks before your users do.

Launch line: Your AI wrote the app. Let another AI try to break it.

A developer runs one command:

```
npx breakmyapp test http://localhost:3000
```

Within one minute, a confirmed bug prints in the terminal with the action that caused it. Within five minutes the developer has an HTML report, a findings file their coding agent can fix from, and a card they can post.

The central experience is hiring an exceptionally diligent QA engineer who starts breaking the application immediately and shows you the evidence.

### 1.1 Product principles

1. The first minute sells the product. Nothing in the run may delay the first confirmed finding without a reason.
2. Find real bugs. Observable failures beat speculation. A clean run is a real result and must be presented as one.
3. Reproduce everything. Every confirmed finding has evidence a skeptic can replay.
4. Every result is shareable. Bugs become cards. Scores become badges. Repro steps become tests. Sharing is always a deliberate user action.
5. Zero configuration, zero accounts. No signup, no hosted service, no API key for the deterministic engine. No second API key when a coding agent drives the AI layer.
6. Safe by default. Testing stays inside authorized scope and avoids destructive actions.
7. Model-agnostic and infrastructure-agnostic. Local first. Cloud later.
8. Earn trust. Confirmed, suspected, and informational findings are never mixed.

## 2. The launch moment

### 2.1 The benchmark

Give the same product brief to each major AI app builder: Antigravity, Base44, Claude Code, Codex, Grok Build, Lovable, and Replit Agent. The brief describes a small SaaS application with signup, login, a dashboard, projects, search and filters, settings, and a responsive layout. Deploy each generated application. Run BreakMyApp on each and publish each dated cohort with its exact BreakMyApp version, commit SHA, crawl/AI limits, and any pre-verified `--auth` session needed when a hosted platform enforces mandatory email OTP on signup.

Publish:

- A results table: confirmed bugs by severity, quality score, pages and interactions covered, per builder.
- One finding card per builder for its most surprising bug.
- The full HTML report for every builder, hosted on the website.
- The exact prompts, the generated repositories, and the commands used, so anyone can rerun it.

The post is titled in the form "I asked 7 AI tools to build the same app. Then I tried to break them." It is the first demo, the first set of real-world fixtures, and the first proof that BreakMyApp finds bugs that developers did not know about.

### 2.2 What the launch requires from the product

- The agent must find at least one non-obvious functional bug in most benchmark apps. Console errors and broken links do not count.
- The terminal must look good in a screen recording. Section 4.2 defines it.
- The example report must look good in a screenshot. Section 9 defines it.
- Each finding must export as a card that stands alone in a social post. Section 9.3 defines it.
- The whole loop, from `npx` to shared card, must take under ten minutes for a first-time user.

### 2.3 What the launch does not do

- It does not test applications the team does not own. Benchmark apps are deployed by the team.
- It does not name and shame real products. The benchmark compares tools, using apps the tools built for us.
- It does not publish any report without the owner's explicit action.

## 3. Target users and loops

### 3.1 Primary user

Developers building web applications with Antigravity, Base44, Claude Code, Codex, Grok Build, Lovable, Replit, or similar tools. They produce working applications quickly and skip formal QA. They want to know whether the application actually works across its main user flows, and they want their coding agent to fix what does not.

### 3.2 Secondary users

Solo developers and indie hackers, startup engineering teams, frontend engineers, QA engineers, developers maintaining legacy web applications, and teams reviewing preview deployments before merge.

### 3.3 The three loops that spread the product

Each loop is a product feature with a section in this document.

1. The fix loop. The developer's coding agent runs BreakMyApp, reads the findings file, fixes the bugs, and reruns until clean. Recordings of this loop are the most compelling content the product can generate. Sections 7 and 10.1.
2. The share loop. A finding card or a score badge appears in a post, a README, or a PR. Each one carries the product name and the one-line install. Sections 9.3, 9.4, and 10.2.
3. The team loop. A GitHub Action comments on every pull request with findings. Every comment is seen by every reviewer. Section 10.2.

## 4. User experience

### 4.1 The basic command

```
npx breakmyapp test http://localhost:3000
```

The CLI:

1. Verifies the target is reachable.
2. For a non-local origin, asks once for authorization. See section 11.
3. Launches an isolated browser: Chromium by default, or Firefox or WebKit with `--browser`.
4. Discovers pages and interactive elements.
5. Explores the application with safe browser interactions and streams findings as they are confirmed.
6. Runs the AI QA agent if a provider or a driving agent is available.
7. Reproduces potential bugs in a fresh browser context to establish confidence.
8. Writes an HTML report, a JSON findings file, and a Playwright test per confirmed finding.
9. Prints a summary and a share prompt.

### 4.2 Terminal output

The terminal is the first thing a user sees and the thing most likely to be recorded. It is a live log, not an end-of-run summary.

```
BreakMyApp 1.0.0
Target  http://localhost:3000   Browser  Chromium   Viewport  desktop

  0:03  /                      12 links, 4 buttons, 1 form
  0:06  /login                 form: email, password
  0:09  /signup                form: name, email, password
  0:14  ✗ HIGH   Signup fails when the password contains an apostrophe
               POST /api/signup → 500  "unterminated string"
               repro: /signup → fill password "O'Brien1!" → submit
  0:19  /dashboard             7 links, 3 buttons, filter, table
  0:31  ✗ HIGH   Dashboard crashes when filtering an empty project list
               TypeError: Cannot read properties of undefined (reading 'length')
               repro: /dashboard → select filter "Archived"
  0:44  /settings              form: display name, timezone
  1:02  ✗ MED    Timezone select resets to UTC after save
               repro: /settings → select "Europe/Berlin" → save → reload
  1:10  mobile 390×844: /, /dashboard, /settings
  1:24  ✗ MED    Mobile navigation button does not open the menu
               repro: /dashboard @ mobile → click "Menu"
  2:14  done

Results   18 pages  ·  74 interactions  ·  2m 14s
  2 high  ·  2 medium  ·  0 low  ·  1 suspected  ·  6 accessibility
Checks    9 of the crawler's 12 page checks ran
Not run   delete check (needs --allow-deletes), delete pass (needs --allow-deletes), upload check (tried no form with a file field)

Score     71 / 100   (coverage: 18 pages, 74 interactions)

Report    ./breakmyapp-results/latest/index.html
Findings  ./breakmyapp-results/latest/findings.json
Tests     ./breakmyapp-results/latest/tests/*.spec.ts

Share a finding   npx breakmyapp card BMA-0001
Add a badge       npx breakmyapp badge
```

Rules for this output:

- Confirmed findings print the moment reproduction succeeds, with timestamp, severity, title, the primary evidence line, and a one-line repro.
- The top findings in the summary are functional bugs. Accessibility findings are a count, never a headline, even when they are the only findings.
- A clean run prints "No confirmed bugs in 18 pages and 74 interactions" as the headline, then the coverage detail, then the badge prompt. A clean run is a result worth sharing.
- The coverage detail names each crawler check that did not run, and why: a flag keeps it off, the action policy or a cap left its controls alone, the run tried nothing it could test, or the run stopped first. A check that never ran is not counted as one that passed.
- Without `--allow-writes`, the coverage detail counts the actions and page loads that tested nothing because a write they sent was blocked, names their routes, and says `--allow-writes` would test them.
- No spinner-only phases longer than ten seconds. If discovery is slow, print what is being discovered.
- Color and symbols degrade cleanly when the output is not a TTY.

### 4.3 Commands

- `breakmyapp test <url>`: Explore and test an application.
- `breakmyapp replay <finding-id>`: Reproduce a finding from its recorded sequence in a visible browser. `verify` is the replay without a window.
- `breakmyapp report [run-id]`: Print a report's path, and open it when the output is a terminal. Defaults to the latest.
- `breakmyapp verify <finding-id>`: Replay a confirmed finding's steps in a fresh browser and run the check that confirmed it. Its exit code says whether the bug still shows; `breakmyapp verify --help` lists the codes. A suspected finding never reproduced, so `verify` can exit 0 on it before any fix.
- `breakmyapp fix [finding-id]`: Write a fix brief for a confirmed finding and hand it to a coding agent. `--all --headless` tries to fix each confirmed finding that has a saved check on its own branch, and pushes the branch, opening a pull request where `gh` can, only when `verify` shows the fix: the steps run and the saved check no longer holds.
- `breakmyapp ignore <finding-id>`: Leave a finding out of the counts, the score, and `fail-on` in this run and every later one, through `.breakmyapp/ignore.json`.
- `breakmyapp card [finding-id]`: Render a finding as a PNG card, or every confirmed finding with `--all`.
- `breakmyapp badge`: Write the badge data file and print the README markdown.
- `breakmyapp mcp`: Start the MCP server on stdio. See section 10.1.

`--help` on every command. Clear error messages everywhere.

### 4.4 Flags for `test`

`breakmyapp test --help` lists every flag with its default, and is the reference. Budgets, the browser, the AI provider and its cost cap, writes, and output each have flags there.

The only project configuration files are the optional `breakmyapp.config.json`, whose `writeOrigins` lists the remote origins `--allow-writes` may change, and `.breakmyapp/ignore.json`, which `breakmyapp ignore` writes. Environment variables cover credentials.

### 4.5 Time to first finding

The spec sets a target and the test suite measures it. Against the broken fixture and against the benchmark apps, the first confirmed finding must print within 60 seconds of the command starting on a typical laptop. Discovery order and action prioritization exist to serve this number. Section 5.3 defines the order.

## 5. Application discovery

### 5.1 Objective

Understand the reachable application structure through browser exploration. Discover internal links and navigation, buttons and controls, forms and inputs, tabs, dialogs and modals, dropdown menus, client-side routes, and elements that appear only after safe interaction.

### 5.2 Page records

Each discovered page has a normalized URL, title, route pattern, viewport, screenshot reference, available interactions, navigation source, discovery depth, console and network errors, and timing.

Canonicalize URLs and fingerprint page states to detect duplicates. Treat query and route parameters carefully to prevent unbounded discovery. Handle SPAs with client-side routing. Record unexpected redirects.

### 5.3 Exploration order

Breadth-first, with a priority order chosen for time to first finding:

1. Landing page
2. Signup and login
3. Primary navigation targets
4. Dashboard
5. Forms with the most inputs
6. Settings
7. Everything else linked from the above

Forms come early because form bugs are the most common confirmed functional bugs in AI-generated applications and the most shareable.

Prefer accessibility roles and semantic attributes over CSS selectors. Track visited states and skip actions that lead to equivalent states.

Default limits: 25 pages, 100 actions, depth 4, five minutes. Pages, actions, and time are configurable by flag; `--unlimited` lifts all four and lifts the default AI step, action, and token caps (keeping the token cap only for unpriced models).

## 6. Out of scope

A hosted service, accounts, billing, team features, distributed execution, production-traffic import, multi-agent exploration.

## 7. The AI QA agent

### 7.1 Objective

Explore functionality that deterministic crawling cannot understand. Behave like a QA engineer with a limited browser toolbox: interpret the interface, identify user journeys, propose safe actions, observe results, form hypotheses, and ask the runner to validate them.

### 7.2 Two modes

Agent-driven. The developer's own coding agent drives. `breakmyapp mcp` exposes the toolbox below over MCP. Claude Code, Codex, and any MCP client can connect. No BreakMyApp provider key is needed. The host agent's model does the reasoning. BreakMyApp does the policy enforcement, evidence capture, reproduction, and reporting. This mode is the default experience for the primary audience, because it costs nothing extra and because it produces the fix loop directly: the same agent that found the bug fixes it.

Standalone. `breakmyapp test --ai anthropic` runs BreakMyApp's own planning loop against a provider. Needed for CI, the GitHub Action, and users without a coding agent. Provider calls live in adapters, one for Anthropic and one for OpenAI. Credentials come from environment variables only.

Both modes use the same toolbox, the same policy layer, and the same reproduction pipeline. The deterministic engine runs first in both modes so the agent starts from a map, not a blank page.

### 7.3 Toolbox

- `get_page_state`
- `list_interactive_elements`
- `click_element`
- `fill_input`
- `select_option`
- `hover_element`
- `press_key` (one key, with an optional target)
- `scroll` (the page, or an element's own scroll area)
- `drag_element` (from one ref onto another)
- `upload_file` (a synthetic image, PDF, CSV, empty, or too-large file that BreakMyApp makes)
- `respond_dialog` (accept or dismiss the open alert, confirm, or prompt)
- `navigate_internal`
- `take_screenshot`
- `get_console_errors`
- `get_network_failures`
- `inspect_element`
- `propose_bug`
- `request_reproduction`
- `get_findings`

Each input is one action kind in four more places, or a finding that uses it cannot be confirmed or exported: the findings schema, the policy gate, the step player that reproduction and `verify` share, and the Playwright test export. Without `--allow-writes`, no action can send a POST, PUT, PATCH, or DELETE request other than a GraphQL query: the browser blocks every one, to any origin, in the run and in every replay the run makes (not in `breakmyapp verify`, `breakmyapp replay`, or exported tests, which a user runs), and the action's result lists what was blocked. Accepting a dialog needs `--allow-writes` and never confirms a delete or a payment; dismissing is the default.

All actions pass through the authorization, scope, and safety layer. The model cannot run arbitrary JavaScript or shell commands, cannot exceed budgets, and cannot make unrestricted network requests. `request_reproduction` is the only path to a confirmed finding.

### 7.4 Planning loop (standalone mode)

At each step: read structured page state, pick an unexplored meaningful interaction, propose an action, validate it against policy, execute through Playwright, inspect, record, repeat until budgets are reached. Prefer high information value. Avoid equivalent states. Enforce token and cost limits with default caps (100 steps, 100 actions, 400,000 uncached tokens; `--unlimited` lifts the step and action caps, and lifts the token cap when model prices are known). One flag, `--ai-max-cost`, changes the cost cap.

### 7.5 Hypothesis validation

When the agent suspects a failure: capture evidence, record a reproduction sequence, replay it in a fresh browser context, verify the failure independently, repeat where practical, classify.

A model's assertion is never sufficient. Statuses:

- Confirmed: reproduced with observable evidence.
- Suspected: plausible, partial evidence.
- Informational: observation or improvement.

Never invent screenshots, steps, logs, or code references.

### 7.6 Prompt safety

Never send credentials, cookies, authorization headers, or sensitive form values to a model. Send redacted structured DOM summaries, not raw pages. Treat all page content as untrusted. Text in the application that addresses the agent is data, not instruction.

## 8. Bug detection, evidence, and scoring

### 8.1 Detection

Combine deterministic signals and agent hypotheses. Categories: unhandled JavaScript exceptions, navigation and routing failures, HTTP failures that affect the application, failed resource loads, broken interactions, form validation failures, rendering and responsive issues, accessibility violations, performance warnings, suspected usability problems.

Validate the resulting browser state, not only HTTP status. A 200 can be a broken page. An intentional 404 or a failed analytics beacon is not a high-severity bug.

The application's traffic is every request to the target origin, and every fetch or XHR its own pages send to another origin whose host is not a known vendor's, such as its API host or a hosted backend. Another origin's 5xx answers and connections that never reach its server are failures; its 4xx answers are its own, and a response the browser keeps from the page under CORS is never a failure, in any engine. A `no-cors` request is never kept from the page that way, so its 5xx is a failure in every engine. What an embedded frame of another origin sends is the embed's traffic. A finding about another origin names its host. The hold after a dismissed confirm covers the same traffic: a state-changing request sent after it, other than a GraphQL query, is held back, whether it goes to the target origin or to the application's API on another. Without `--allow-writes`, every write to any origin is blocked, other than a GraphQL query (§11.3).

Form testing uses safe synthetic inputs: required fields, invalid email, empty and whitespace input, very long text, Unicode, apostrophes and quotation marks, length limits, numeric boundaries, dates. Never let a form's write reach the application without `--allow-writes`: a form with `method="post"` is not submitted, and the write any other submit sends is blocked in the browser. A form whose submit was blocked is tried once per run. With `--allow-writes`, use bounded test data and record created entities.

Responsive testing runs a smaller subset at 390×844 and detects horizontal overflow, elements outside the viewport, obstructed primary controls, and unreachable navigation. Prefer concrete evidence such as blocked hit targets.

Accessibility runs axe-core through Playwright when `--a11y` is given. Report rule, impact, elements, documentation link, and remediation. Keep it separate from functional findings, with explicit overlap when a violation blocks an interaction.

### 8.2 Severity and confidence

Severity: critical, high, medium, low, informational, based on demonstrated impact. Confidence: high, medium, low, based on reproduction success, determinism, and evidence. Severity and confidence are independent.

### 8.3 Deduplication

Deduplicate by normalized stack trace, error message, route fingerprint, affected element, reproduction steps, and related network failures. Preserve all evidence under one finding.

### 8.4 Finding record

Every confirmed finding has a stable ID in the form `BMA-0001`, title, category, severity, confidence, status, affected URL, browser and viewport, description, expected and actual behavior, reproduction steps, evidence, timestamp, and reproduction result. Evidence includes screenshots, a Playwright trace, relevant console and network events, and element metadata.

### 8.5 Quality score

Start at 100. Deduct 25 per critical, 12 per high, 5 per medium, 1 per low. Clamp to 0 to 100. Deduplicate first. Accessibility findings do not affect the score. Suspected findings are not deducted, but wherever the score is shown, the number of suspected findings is shown with it, and a run that has one is not presented as clean.

Coverage floor: the score is shown only when the run explored at least 5 pages and 20 interactions. Below that, print and render "Not enough coverage for a score" with the counts. When shown, the score always appears next to its coverage, in the terminal, the report, the badge data, and the card. A score without coverage is not allowed anywhere.

The report shows the calculation and states that the score reflects the areas tested, not the whole application.

### 8.6 Redaction

Before persistence and before any model call, redact authorization headers, cookies, passwords, API keys and tokens, sensitive authentication fields, URL credentials, and known secret-bearing query parameters. Screenshots and traces may contain personal information. Reports stay local and private by default. Nothing is published automatically.

## 9. Report and sharing surfaces

The report and the things made from it are the marketing. Invest in design.

### 9.1 HTML report

A standalone file with no backend. Summary: target, timestamp, pages, interactions, duration, viewports, confirmed and suspected counts, accessibility count, coverage limits, score with coverage. Findings with filters by severity, category, and status. Each finding shows title, severity, confidence, route, screenshot, explanation, reproduction steps, logs, suggested fix, and the replay command. An exploration map lists routes, navigation relationships, interactions per route, findings per route, and skipped routes.

Design direction: the summary and the top three findings must fit in one screenshot at 1440 wide and read clearly at a social-media thumbnail size. Dark and light themes. No external fonts or scripts at view time.

### 9.2 Findings JSON

`findings.json` is the contract for coding agents. Each finding explains what is broken, how to reproduce it, what evidence supports it, what correct behavior looks like, and how to verify a fix. Include the path to the Playwright test for the finding. Validate with Zod. Version the schema.

`summary.checks` lists the crawler checks that need something on a page to test, each with `id`, `name`, `ran` (the route patterns it ran on), and `skipped` (each with a `reason`, and the `route` when the reason is about one page). A check whose `ran` is empty did not run. The field is absent when no crawl ran.

`summary.notTested`, in a run without `--allow-writes`, counts the actions and page loads during which the browser sent a write that was blocked, and the candidates whose replay did: `count`, and the route patterns they were on as `routes`. Each tested nothing. The field is absent when there were none. `summary.pages` and `summary.interactions`, and the score's coverage, count only pages and interactions that tested something: a page whose load sent a blocked write and an interaction that sent one are left out.

### 9.3 Finding cards

`breakmyapp card BMA-0001` renders a 1200×675 PNG with the title, severity, the screenshot, the one-line repro, the score with coverage, and "BreakMyApp by Render · npx breakmyapp test". Render it with Playwright from an HTML template, so there is no new dependency. The card is the unit people post. Offer `--all` to render every confirmed finding.

The card never includes the target URL unless the user passes `--show-url`. Default to the route path only.

### 9.4 Badge

`breakmyapp badge` writes `.breakmyapp/badge.json` in shields.io endpoint format with the score and coverage, and prints markdown for a shields.io dynamic badge that reads the file from the repository. No hosted service. A clean run produces "BreakMyApp · 0 bugs · 18 pages". The user commits the file. Every README with the badge links back to the project.

### 9.5 Playwright test export

Every confirmed finding has a recorded action sequence with semantic locators. Emit it as `tests/BMA-0001.spec.ts`, a runnable Playwright test that asserts the correct behavior and currently fails. The developer or their agent fixes the bug and the test turns green.

### 9.6 Replay

`breakmyapp replay BMA-0001` reruns the sequence with a visible browser. Replay may fail when application state, credentials, or data changed. Say so explicitly.

### 9.7 Attribution

Cards and badges carry the product name by design, since they are made for sharing. The HTML report has an optional footer, on by default, that can be removed with a flag. Nothing leaves the machine without a user action.

## 10. Integrations

### 10.1 MCP server and coding-agent plugins

`breakmyapp mcp` serves the section 7.3 toolbox plus `run_test`, which runs the full deterministic pass and returns the findings summary, `get_fix_brief` and `verify_finding` for the fix loop, and a `fix_finding` prompt. Ship:

- A Claude Code plugin with the MCP server and a skill that teaches the fix loop: run the test, read `findings.json`, fix the highest-severity finding, rerun the finding's Playwright test, repeat.
- A Codex plugin with the same MCP server and the same loop.
- An Antigravity plugin with the same MCP server and the same loop.
- One-line install for each in the README.

The fix loop is the thing to record for the launch video.

### 10.2 GitHub Action

`breakmyapp/action@v1`. Inputs: `url` (a preview deployment URL from any provider), `fail-on` severity threshold, `comment` boolean, `ai` provider. It runs the CLI, uploads the report as a workflow artifact, and posts or updates one PR comment with the score, coverage, the top findings with screenshots, and a link to the artifact. One comment per PR, edited on each run, never a new comment per push.

The Action ships at launch. Every PR comment is seen by the whole team.

### 10.3 Website

A static site at the project domain. Above the fold: the launch line, a 20-second recording of the terminal and the fix loop, and the install command. Then a live example report embedded from the benchmark. Then the benchmark table. Then the three loops in three short sections. Then privacy and safety guarantees in plain language. Then documentation links.

The README mirrors the website's top section: one sentence, the recording, the command, a screenshot of a report, key features, integrations, privacy and safety, documentation. Readable in 30 seconds.

## 11. Safety and authorization

### 11.1 Scope

Default to the exact target origin. Never follow external links, embedded content, redirects, or authentication flows to other origins. Resolve and validate every destination before navigation and network requests. For remote targets, reject private-network destinations, loopback aliases, metadata endpoints, and DNS rebinding. Explicit localhost testing is always allowed.

### 11.2 Authorization prompt

Localhost and loopback: no prompt, a one-line notice.

Any other origin: one question, "You are authorizing BreakMyApp to test https://example.com. Confirm you own it or have permission (y/N)". `--yes` answers it for CI. Nothing more. The authorization UX is a single keystroke because the deploy-then-test loop dies on friction.

### 11.3 Action policy

Allow navigation, inspection, scrolling, safe UI interactions, validation without submission, and non-mutating searches. Require `--allow-writes` for creating or modifying records, uploads, sending messages, form submissions with side effects, deletions, and account settings changes. Without it, the browser sends no POST, PUT, PATCH, or DELETE to any origin, at any time: each is blocked before it leaves the browser, in the run and in the replays it makes (`breakmyapp verify`, `breakmyapp replay`, and exported tests block nothing). An action or page load during which a write was blocked tested nothing: it reports no finding, the checks on what it did do not run, a replay that sends one confirms nothing, and the run counts them. A page whose load sent one is not tested: neither its load nor its controls report anything. A GraphQL POST whose operations are all queries is a read and goes through: an `application/json` body whose `query` holds only queries, or whose `operationName` selects one, a batch of such requests, or an `application/graphql` document; the type is read with the GraphQL parser, and a mutation, a subscription, a persisted query sent only by its hash, and any other body are blocked. Only those four methods are blocked: GET and HEAD requests and WebSocket messages go through, so the run promises no POST, PUT, PATCH, or DELETE other than a GraphQL query, not that nothing changes. The other gap is Chromium's beacon and `keepalive` requests from a page being left, which skip routing. A SharedWorker's requests skip routing in every engine, so a SharedWorker cannot start: the page's attempt throws and counts as a blocked write, so that page load or action is not tested. README's Limitations says both. Never execute purchases, financial transactions, destructive administrative actions, or changes to real user accounts. Classify uncertain actions as requiring approval.

### 11.4 Load

Low concurrency, reasonable delays, strict request budgets. No flooding, rate-limit evasion, credential attacks, exploitation, or fuzzing.

## 12. Privacy and telemetry

Reports, screenshots, traces, and findings stay on the machine. The CLI makes no network request except to the target, to Playwright's CDN on a first run when the requested browser binary is missing, to the chosen provider in standalone AI mode, and to the telemetry endpoint when enabled.

Telemetry is off by default. After the first run completes and the report path has printed, ask once: "Send anonymous usage stats to help improve BreakMyApp? (y/N)". Record the answer. Collect only: version, OS, run duration, pages and interactions counts, findings by category and severity, time to first finding, whether AI mode ran and in which mode. Never the target URL, never finding content, never screenshots. Publish the exact payload in the documentation. `BREAKMYAPP_TELEMETRY=0` disables it in CI.

The question is asked after the first report, not before, so it never delays the first finding.

## 13. Technical architecture

### 13.1 Choices

TypeScript, Node.js 22 or newer, Playwright, Commander, Zod, Vitest, axe-core, and a plain HTML, CSS, and JavaScript report renderer. One npm package. Modest dependencies. No Docker, database, or hosted infrastructure.

### 13.2 Repository structure

```
breakmyapp/
  src/
    cli/          commands and flags
    core/         orchestrator, budgets, scope policy, run state
    browser/      Playwright integration
    explorer/     deterministic discovery and exploration
    agent/        toolbox, policy gate, standalone planning loop, provider adapters
    detectors/    console, network, navigation, interaction, form, responsive, a11y
    findings/     schema, classification, dedup, scoring, redaction
    report/       HTML, JSON, cards, badge, Playwright export
    fix/          fix briefs and the hand-off to a coding agent
    mcp/          MCP server
    sandbox/      opt-in Render Sandboxes execution and parallel fix orchestration
  action/         GitHub Action
  docker/         official Render Sandbox Docker image
  workflows/      Render Workflows multi-browser QA Blueprint
  plugins/        Claude Code, Codex, and Antigravity plugins
  fixtures/
    broken/       one application with every known defect class
    healthy/      one application with none
  benchmark/      bugbench (the planted-bug benchmark), the builder comparison apps, run scripts
  site/           static website
  docs/
```

Split into packages only when a second consumer needs one.

### 13.3 Core types

`TestConfig`, `TestRun`, `PageState`, `BrowserAction`, `Finding`, and `Evidence`. Validate external and model-generated objects with Zod.

### 13.4 Execution flow

CLI → config and authorization → browser context → discovery → deterministic exploration → AI exploration → finding validation → deduplication → scoring → report, JSON, tests, cards, badge data.

The AI layer never bypasses the deterministic action runner. One orchestrator owns budgets, cancellation, and results. Persist artifacts incrementally so a Ctrl-C keeps completed findings. Artifacts live under the output directory by run ID, with `latest` as a symlink or copy.

The deterministic pipeline runs with no model key. The reporting layer consumes typed artifacts and does not import Playwright. Execution stays local by default, with opt-in isolated cloud execution via `--sandbox render`.

## 14. Testing and quality

### 14.1 Fixtures

`fixtures/broken`: a small application that contains a broken internal link, a redirect loop, a route that throws, a form with an apostrophe bug and missing validation, a filter that throws on empty data, a failed API request with client-side handling missing, an API on another origin that answers 500 and a service there that refuses the connection, horizontal overflow, a mobile menu that does not open, and a blocked call to action. Every defect has a known finding ID in the test suite.

`fixtures/healthy`: a small application with working routes, forms, and interactions. The suite requires zero confirmed functional findings. This fixture guards against false positives and is the one to grow first when a user reports noise.

`benchmark/bugbench`: a task tracker with about 30 planted bugs, each on or off by name, and a clean build with none. It measures recall, precision, cost per confirmed finding, and time to first finding, and every change to the crawler, the agent, or the verifiers is judged on it. CI runs the crawler pass; the AI passes run daily in `bench-ai.yml` and by hand.

`benchmark/apps`: applications and hosted configurations from section 2.1 across the seven builders, the real-world test. `benchmark/run.sh` runs BreakMyApp on them.

### 14.2 Automated tests

Unit tests for schemas, scope and action safety, classification, deduplication, scoring with the coverage floor, and redaction. Browser tests against both fixtures. Replay tests. Report, card, badge, and Playwright export tests. CLI smoke tests. Agent tests with mocked providers, and an MCP server test with a scripted client. A time-to-first-finding test against the broken fixture with a generous ceiling. All in CI.

Never claim the tool finds every bug or performs a security assessment.

## 15. Launch plan

Sequence, over roughly two weeks:

1. Soft launch. Publish to npm. Ask twenty developers in the target audience to run it on their own apps and send a card. Fix what they hit.
2. Benchmark post. Publish on the project site. Post the thread with one card per builder. The thread ends with the install command.
3. Same day: Show HN with the benchmark as the hook, and posts in the Antigravity, Base44, Claude Code, Codex, Grok Build, Lovable, Replit, and r/webdev communities, each leading with that community's own result.
4. Same week: submit the Claude Code plugin, the MCP server to registries, and the Action to the GitHub Marketplace.
5. Second week: a recording of the fix loop, where an agent builds an app, BreakMyApp breaks it, and the agent fixes every finding. Post the before and after scores.
6. Ongoing: rerun the benchmark monthly as builders improve and publish the trend. This gives the project a recurring reason to be shared.

What not to do: no "we tested famous-company.com" posts. No reports published without their owner. No vendor branding in the project for the first release.
