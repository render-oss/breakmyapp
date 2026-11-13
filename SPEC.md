# BreakMyApp

Product specification and implementation instructions

Version: 2.0
Status: Ready for implementation
License: Apache 2.0
Repository name: `breakmyapp`
npm package: `breakmyapp` (available as of 2026-11-05; reserve it before any other work)
Domain: `breakmyapp.ai` (registered 2026-11-05). The `.com` is taken; `.dev`, `.sh` and `.app` were free by DNS on 2026-11-05 and are not registered.
GitHub: the `breakmyapp` handle is taken by a user. Host the repository under the team's own organization.
Initial release: Open-source CLI, MCP server, GitHub Action, and a static website with a live example report

## 0. What changed from version 1.0

Version 1.0 was an engineering specification. Version 2.0 is a launch specification that contains an engineering specification. The product has not changed much. The order, the scope, and the surfaces have.

1. The AI QA agent ships in the first release. It was phase 3. It is now phase 2, before form, responsive, and accessibility testing.
2. The user's own coding agent can drive BreakMyApp through MCP. No second API key is needed for the primary audience.
3. Findings stream to the terminal as they are confirmed. The first confirmed bug is the product's magic moment, and the spec now measures time to it.
4. Sharing surfaces are product features: a score badge, finding cards, a Playwright test export, and a PR comment. They were one optional attribution line.
5. The launch post is written before the code. A public benchmark of AI app builders is the demo, the fixture set, and the launch.
6. Scope is cut to what the launch needs. One package. Three commands plus the integrations. No config file format, no source-code-aware fixes, no Firefox or WebKit, no `init`, `doctor`, or `list`.
7. The quality score has a coverage floor and excludes accessibility, so a shared score cannot mislead.
8. Render is not mentioned in the code, the README, or the website for the first release.

Everything cut is listed in section 6.3 and can return after launch, driven by issues people file.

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

Write the launch post first. Build what it needs.

### 2.1 The benchmark

Give the same product brief to each major AI app builder: Lovable, Bolt, v0, Replit Agent, Cursor, Claude Code, and Codex. The brief describes a small SaaS application with signup, login, a dashboard, projects, search and filters, settings, and a responsive layout. Deploy each generated application. Run BreakMyApp on each with identical settings.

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

Developers building web applications with Claude Code, Codex, Cursor, Replit, Lovable, Bolt, or similar tools. They produce working applications quickly and skip formal QA. They want to know whether the application actually works across its main user flows, and they want their coding agent to fix what does not.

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
3. Launches an isolated Chromium browser.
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
- No spinner-only phases longer than ten seconds. If discovery is slow, print what is being discovered.
- Color and symbols degrade cleanly when the output is not a TTY.

### 4.3 Commands

- `breakmyapp test <url>`: Explore and test an application.
- `breakmyapp replay <finding-id>`: Reproduce a finding from its recorded sequence, with the browser visible by default.
- `breakmyapp report [run-id]`: Open a report. Defaults to the latest.
- `breakmyapp card <finding-id>`: Render a finding as a PNG card.
- `breakmyapp badge`: Write the badge data file and print the README markdown.
- `breakmyapp mcp`: Start the MCP server on stdio. See section 10.1.

`--help` on every command. Clear error messages everywhere.

### 4.4 Flags for `test`

- `--max-pages` default 25
- `--max-actions` default 100
- `--timeout` seconds, default 300
- `--viewport` desktop, mobile, or both; default both, with mobile as a smaller subset
- `--auth <storage-state.json>` Playwright storage state
- `--ai` provider name; default auto-detect from `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`; `none` disables
- `--ai-model` exploring model for the selected provider (`--model` is the same flag)
- `--ai-review-model` reviewing model that checks each proposed bug before its replay, or `none`
- `--out` output directory, default `./breakmyapp-results`
- `--json` print the findings JSON to stdout at the end
- `--headed` show the browser
- `--yes` accept the authorization prompt non-interactively, for CI
- `--allow-writes` enable state-changing test actions
- `--verbose`

Document every default and its behavior. No configuration file in the first release. Environment variables cover credentials.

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

Default limits: 25 pages, 100 actions, depth 4, five minutes. All configurable by flag.

## 6. Scope of the first release

### 6.1 Ships

1. Deterministic discovery and exploration
2. Console, network, navigation, and interaction failure detection
3. Safe form testing with synthetic inputs
4. Mobile viewport subset with overflow and blocked-control detection
5. Accessibility via axe-core, reported separately
6. The AI QA agent in both modes: driven by the user's coding agent over MCP, or standalone with a provider key
7. Reproduction in a fresh context, confidence levels, deduplication
8. HTML report, findings JSON, Playwright test export, finding cards, badge
9. MCP server and Claude Code plugin
10. GitHub Action with PR comment
11. Static website with the live example reports and the benchmark
12. The broken fixture, the healthy fixture, and the benchmark apps

### 6.2 Does not ship

A hosted service, accounts, billing, team features, distributed execution, baselines and regression comparison across runs, autonomous fixing, production-traffic import, multi-agent exploration.

### 6.3 Cut from version 1.0 of this spec

These were in the previous MVP and are deferred. Each should return only when users ask.

- `init`, `doctor`, and `list` commands
- `breakmyapp.config.ts` and JSON configuration files
- Firefox and WebKit, including the browser interface
- Source-code-aware fix recommendations (old section 11.1)
- Configurable redaction rules; a fixed built-in list ships instead
- Local authentication setup scripts; storage state only
- The nine-package monorepo; one package with internal modules
- Four separate synthetic broken fixtures; one combined broken fixture
- Route include and exclude patterns; exact origin scope only

## 7. The AI QA agent

### 7.1 Objective

Explore functionality that deterministic crawling cannot understand. Behave like a QA engineer with a limited browser toolbox: interpret the interface, identify user journeys, propose safe actions, observe results, form hypotheses, and ask the runner to validate them.

### 7.2 Two modes

Agent-driven. The developer's own coding agent drives. `breakmyapp mcp` exposes the toolbox below over MCP. Claude Code, Codex, and any MCP client can connect. No BreakMyApp provider key is needed. The host agent's model does the reasoning. BreakMyApp does the policy enforcement, evidence capture, reproduction, and reporting. This mode is the default experience for the primary audience, because it costs nothing extra and because it produces the fix loop directly: the same agent that found the bug fixes it.

Standalone. `breakmyapp test --ai anthropic` runs BreakMyApp's own planning loop against a provider. Needed for CI, the GitHub Action, and users without a coding agent. Provider calls live in adapters. Anthropic ships first. OpenAI second. Credentials come from environment variables only.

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

Each input is one action kind in four more places, or a finding that uses it cannot be confirmed or exported: the findings schema, the policy gate, the step player that reproduction and `verify` share, and the Playwright test export. Without `--allow-writes`, a hover, key, scroll, drag, or upload cannot send a state-changing request to the target: it is blocked, in the run and in every replay. Accepting a dialog needs `--allow-writes` and never confirms a delete or a payment; dismissing is the default.

All actions pass through the authorization, scope, and safety layer. The model cannot run arbitrary JavaScript or shell commands, cannot exceed budgets, and cannot make unrestricted network requests. `request_reproduction` is the only path to a confirmed finding.

### 7.4 Planning loop (standalone mode)

At each step: read structured page state, pick an unexplored meaningful interaction, propose an action, validate it against policy, execute through Playwright, inspect, record, repeat until budgets are reached. Prefer high information value. Avoid equivalent states. Enforce token and cost limits with a default cap and a flag.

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

Form testing uses safe synthetic inputs: required fields, invalid email, empty and whitespace input, very long text, Unicode, apostrophes and quotation marks, length limits, numeric boundaries, dates. Never submit a state-changing form without `--allow-writes`. With it, use bounded test data and record created entities.

Responsive testing runs a smaller subset at 390×844 and detects horizontal overflow, elements outside the viewport, obstructed primary controls, and unreachable navigation. Prefer concrete evidence such as blocked hit targets.

Accessibility runs axe-core through Playwright. Report rule, impact, elements, documentation link, and remediation. Keep it separate from functional findings, with explicit overlap when a violation blocks an interaction.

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

### 9.3 Finding cards

`breakmyapp card BMA-0001` renders a 1200×675 PNG with the title, severity, the screenshot, the one-line repro, the score with coverage, and "Found by BreakMyApp · npx breakmyapp test". Render it with Playwright from an HTML template, so there is no new dependency. The card is the unit people post. Offer `--all` to render every confirmed finding.

The card never includes the target URL unless the user passes `--show-url`. Default to the route path only.

### 9.4 Badge

`breakmyapp badge` writes `.breakmyapp/badge.json` in shields.io endpoint format with the score and coverage, and prints markdown for a shields.io dynamic badge that reads the file from the repository. No hosted service. A clean run produces "BreakMyApp · 0 bugs · 18 pages". The user commits the file. Every README with the badge links back to the project.

### 9.5 Playwright test export

Every confirmed finding has a recorded action sequence with semantic locators. Emit it as `tests/BMA-0001.spec.ts`, a runnable Playwright test that asserts the correct behavior and currently fails. The developer or their agent fixes the bug and the test turns green. This is the regression test that previous roadmap items promised for a later phase. It costs almost nothing now.

### 9.6 Replay

`breakmyapp replay BMA-0001` reruns the sequence with a visible browser. Replay may fail when application state, credentials, or data changed. Say so explicitly.

### 9.7 Attribution

Cards and badges carry the product name by design, since they are made for sharing. The HTML report has an optional footer, on by default, that can be removed with a flag. Nothing leaves the machine without a user action.

## 10. Integrations

### 10.1 MCP server and coding-agent plugins

`breakmyapp mcp` serves the section 7.3 toolbox plus `run_test`, which runs the full deterministic pass and returns the findings summary. Ship:

- A Claude Code plugin with the MCP server and a skill that teaches the fix loop: run the test, read `findings.json`, fix the highest-severity finding, rerun the finding's Playwright test, repeat.
- A Codex plugin with the same MCP server and the same loop.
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

Allow navigation, inspection, scrolling, safe UI interactions, validation without submission, and non-mutating searches. Require `--allow-writes` for creating or modifying records, uploads, sending messages, form submissions with side effects, deletions, and account settings changes. Never execute purchases, financial transactions, destructive administrative actions, or changes to real user accounts. Classify uncertain actions as requiring approval.

### 11.4 Load

Low concurrency, reasonable delays, strict request budgets. No flooding, rate-limit evasion, credential attacks, exploitation, or fuzzing.

## 12. Privacy and telemetry

Reports, screenshots, traces, and findings stay on the machine. The CLI makes no network request except to the target and, in standalone AI mode, to the chosen provider.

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
    mcp/          MCP server
  action/         GitHub Action
  plugins/        Claude Code and Codex plugins
  fixtures/
    broken/       one application with every known defect class
    healthy/      one application with none
  benchmark/      prompts, generated apps as snapshots, run scripts, results
  site/           static website
  docs/
```

Split into packages only when a second consumer needs one.

### 13.3 Core types

`TestConfig`, `TestRun`, `PageState`, `BrowserAction`, `Finding`, and `Evidence` as in version 1.0. Validate external and model-generated objects with Zod.

### 13.4 Execution flow

CLI → config and authorization → browser context → discovery → deterministic exploration → AI exploration → finding validation → deduplication → scoring → report, JSON, tests, cards, badge data.

The AI layer never bypasses the deterministic action runner. One orchestrator owns budgets, cancellation, and results. Persist artifacts incrementally so a Ctrl-C keeps completed findings. Artifacts live under the output directory by run ID, with `latest` as a symlink or copy.

The deterministic pipeline runs with no model key. The reporting layer consumes typed artifacts and does not import Playwright. The execution layer stays local but keeps the browser behind an interface so remote workers can come later.

## 14. Testing and quality

### 14.1 Fixtures

`fixtures/broken`: a small application that contains a broken internal link, a redirect loop, a route that throws, a form with an apostrophe bug and missing validation, a filter that throws on empty data, a failed API request with client-side handling missing, horizontal overflow, a mobile menu that does not open, and a blocked call to action. Every defect has a known finding ID in the test suite.

`fixtures/healthy`: a small application with working routes, forms, and interactions. The suite requires zero confirmed functional findings. This fixture guards against false positives and is the one to grow first when a user reports noise.

`benchmark/`: the AI-generated applications from section 2.1, committed as snapshots, with the expected findings recorded after human review. They are the real-world test. Benchmark runs are not part of CI because they are slow; a weekly job runs them and posts a summary.

### 14.2 Automated tests

Unit tests for schemas, scope and action safety, classification, deduplication, scoring with the coverage floor, and redaction. Browser tests against both fixtures. Replay tests. Report, card, badge, and Playwright export tests. CLI smoke tests. Agent tests with mocked providers, and an MCP server test with a scripted client. A time-to-first-finding test against the broken fixture with a generous ceiling. All in CI.

### 14.3 Quality bar

The first release is complete only when:

1. One command works on a local application with no account and no key.
2. The first confirmed finding prints within 60 seconds against the broken fixture.
3. Every known defect in the broken fixture is found and correctly classified.
4. The healthy fixture produces zero confirmed functional findings.
5. The agent finds at least one non-obvious functional bug in a majority of benchmark apps, in both modes.
6. Replay works when state allows and says so when it does not.
7. The HTML report, cards, badge, findings JSON, and Playwright tests are generated for every run.
8. The MCP server runs the fix loop end to end from Claude Code.
9. The GitHub Action posts one comment on a PR against a preview URL.
10. Scope and authorization are enforced and tested.
11. Sensitive data is redacted before logging and model calls.
12. Ctrl-C and timeout exit cleanly and keep completed artifacts.
13. The README and website explain install, use, privacy, safety, and limitations.

Never claim the tool finds every bug or performs a security assessment.

## 15. Development phases

### Phase 1: Deterministic vertical slice

Repository, CLI, Playwright integration, scope policy, discovery, console and network capture, navigation and interaction detection, finding schema, reproduction in a fresh context, streaming terminal output, findings JSON, a first HTML report, the broken and healthy fixtures, CI.

Exit: the broken fixture produces accurate findings that print live and appear in a readable report. The healthy fixture produces none.

### Phase 2: The agent

Toolbox and policy gate, MCP server, Claude Code plugin, standalone loop with the Anthropic adapter, hypothesis validation, token and cost limits, the benchmark apps generated and deployed, first benchmark runs.

Exit: in both modes the agent finds validated bugs in benchmark apps that phase 1 missed. The fix loop runs end to end from Claude Code.

### Phase 3: Sharing surfaces and remaining detection

Report design pass, finding cards, badge, Playwright export, GitHub Action, form testing, mobile subset, axe integration, deduplication hardening, false-positive work driven by the benchmark.

Exit: a stranger can go from `npx` to a posted card in under ten minutes. The Action comments on a real PR.

### Phase 4: Launch

Website with embedded example reports, benchmark post, recording of the terminal and the fix loop, README, contributor guide, security policy, issue templates, versioned release, npm publish, the Codex plugin, telemetry opt-in.

Exit: an unfamiliar developer can install, run, understand, and share the tool without help, and the benchmark post is ready to publish.

## 16. Launch plan

Sequence, over roughly two weeks:

1. Soft launch. Publish to npm. Ask twenty developers in the target audience to run it on their own apps and send a card. Fix what they hit.
2. Benchmark post. Publish on the project site. Post the thread with one card per builder. The thread ends with the install command.
3. Same day: Show HN with the benchmark as the hook, and posts in the Claude Code, Cursor, Lovable, Bolt, and r/webdev communities, each leading with that community's own result.
4. Same week: submit the Claude Code plugin, the MCP server to registries, and the Action to the GitHub Marketplace.
5. Second week: a recording of the fix loop, where an agent builds an app, BreakMyApp breaks it, and the agent fixes every finding. Post the before and after scores.
6. Ongoing: rerun the benchmark monthly as builders improve and publish the trend. This gives the project a recurring reason to be shared.

What not to do: no "we tested famous-company.com" posts. No reports published without their owner. No vendor branding in the project for the first release.

## 17. Post-launch roadmap

Continuous testing: baselines, regression detection between runs, status checks, alerts on primary-flow regressions.

Autonomous fixing: `breakmyapp fix` with explicit approval, verifying the fix against the exported test, opening a PR.

Source-aware recommendations: stack traces and source maps to likely files and proposed changes, marked as hypotheses.

Configuration: a config file, route include and exclude, redaction rules, auth scripts, additional browsers.

Production-traffic-informed testing, multi-agent exploration, and hosted execution with remote browsers, sandboxes, scheduled runs, history, and shared reports. Keep the architecture portable across providers.

## 18. Instructions to the implementing coding agent

You are the principal engineer for BreakMyApp. Build a production-quality open-source repository that implements this specification.

1. Reserve the npm name first.
2. Implement working code. Do not stop at a plan or a skeleton.
3. Build phase 1 as a complete vertical slice before adding anything from later phases.
4. Measure time to first finding from the start and keep it under the target.
5. Use TypeScript, Playwright, and the architecture above unless a concrete constraint makes an alternative clearly better.
6. Make reasonable product and engineering decisions independently.
7. Write maintainable code with clear module boundaries inside one package.
8. Include meaningful automated tests, run them, and fix failures.
9. Run the tool against both fixtures and inspect the reports. Confirm evidence matches real failures.
10. No placeholders, no fabricated results, no invented findings.
11. Document incomplete features and limitations accurately.
12. Add no services, accounts, infrastructure, or configuration the launch does not need.
13. Preserve the safety and authorization model throughout.
14. Commit in coherent, reviewable increments.
15. Prepare the repository for open-source publication.

Deliverables: the CLI, the exploration engine, evidence capture, detection and reproduction, the agent in both modes, the MCP server and Claude Code plugin, the HTML report, findings JSON, cards, badge, Playwright export, the GitHub Action, both fixtures, the benchmark harness, automated tests, CI, README and architecture docs, the website, and the Apache 2.0 license.

Priorities: P0 is the deterministic slice with live output and accurate findings. P1 is the agent and the MCP fix loop. P2 is the sharing surfaces and the Action. P3 is the remaining detection and launch polish. Do not sacrifice P0 quality for later work.

Definition of success: a developer with an unfamiliar web application installs BreakMyApp, runs one command, sees a real bug within a minute, hands reproducible findings to a coding agent that fixes them, and posts the result.

Begin with the repository, the first end-to-end CLI flow, the broken fixture, and the tests. Continue through the phases without routine confirmation. At completion, report what works, how it was tested, what remains, and the exact commands to run the product locally.
