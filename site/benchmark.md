# BreakMyApp Benchmark

HTML version: [https://breakmyapp.ai/benchmark/](https://breakmyapp.ai/benchmark/)

Which AI app builder ships the fewest bugs? Seven builders tested on two published specs with BreakMyApp (deterministic crawl plus `claude-sonnet-5-6` exploration and `claude-opus-5-6` review), alongside our 30-bug regression suite.

## Pass 2: Richer team workspace brief (all 7 builders)

Built from [benchmark/prompt-rich.md](https://github.com/render-oss/breakmyapp/blob/main/benchmark/prompt-rich.md) (board drag-and-drop, timezone overdue counts, CSV export, avatar upload, keyboard shortcuts, and read-only archived projects). Tested on `2026-12-29` and `2026-12-30` on BreakMyApp `0.6.5` plus `main` (and `0.6.6` plus [#95](https://github.com/render-oss/breakmyapp/pull/95) for Claude Code) with `--unlimited`, `--allow-writes`, `--allow-deletes`, and a `$5` per-app ceiling. Listed alphabetically.

| Builder | Score | Confirmed bugs | Coverage | Report |
| :--- | :--- | :--- | :--- | :--- |
| Antigravity (Antigravity CLI 1.6.4 · Gemini 4 Neon High · `1ec81fd`) | 88 / 100 | 1 high (0 suspected) | 25 pages · 198 interactions · 3/11 crawler checks + 138 AI actions | [Report](https://breakmyapp.ai/examples/builders/apps-rich/2026-12-29/antigravity/index.html) · [App](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps-rich/antigravity) |
| Base44 (Base44 · Base44 Auth (`--auth`) · `fa5c6d3`) | 85 / 100 | 3 medium (1 suspected) | 9 pages · 424 interactions · 4/11 crawler checks + 218 AI actions (signed-in via `--auth`; `/login`, `/register`, and `/forgot-password` crawled, but signup/login success flows and logged-out states untested; 7 endpoints HTTP 429) | [Report](https://breakmyapp.ai/examples/builders/apps-rich/2026-12-29/base44/index.html) · [Live](https://fantastic-sprint-flow-hq.base44.app) · [Config](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps-rich/base44) |
| Claude Code (Claude Code 2.1.358 · Opus 5.6 high · `4d20dbc`) | 100 / 100 | 0 (0 suspected) | 16 pages · 361 interactions · 4/11 crawler checks + 158 AI actions | [Report](https://breakmyapp.ai/examples/builders/apps-rich/2026-12-29/claude-code/index.html) · [App](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps-rich/claude-code) |
| Codex (Codex CLI 0.177.4 · GPT-6.3 Astra max · `1ec81fd`) | 95 / 100 | 1 medium (0 suspected) | 11 pages · 352 interactions · 3/11 crawler checks + 195 AI actions | [Report](https://breakmyapp.ai/examples/builders/apps-rich/2026-12-29/codex/index.html) · [App](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps-rich/codex) |
| Grok Build (Grok Build 2.0.30 · grok-4.7 high · `1ec81fd`) | 95 / 100 | 1 medium (1 suspected) | 9 pages · 213 interactions · 5/11 crawler checks + 94 AI actions | [Report](https://breakmyapp.ai/examples/builders/apps-rich/2026-12-29/grok-build/index.html) · [App](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps-rich/grok-build) |
| Lovable (Lovable · Lovable Cloud · `fa5c6d3`) | 95 / 100 | 1 medium (1 suspected) | 17 pages · 187 interactions · 3/11 crawler checks + 104 AI actions | [Report](https://breakmyapp.ai/examples/builders/apps-rich/2026-12-29/lovable/index.html) · [Live](https://screenshot-spark-replica-8612.lovable.app) · [Config](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps-rich/lovable) |
| Replit Agent (Replit Agent · same-origin session auth · `acb0d4d`) | 100 / 100 | 0 (0 suspected) | 11 pages · 287 interactions · 3/11 crawler checks + 157 AI actions | [Report](https://breakmyapp.ai/examples/builders/apps-rich/2026-12-29/replit/index.html) · [Live](https://team-task-and-sprint-workspace.replit.app) · [Config](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps-rich/replit) |

## Pass 1: Baseline SaaS brief (all 7 builders)

Built from [benchmark/prompt.md](https://github.com/render-oss/breakmyapp/blob/main/benchmark/prompt.md) and tested on `2026-12-29` on BreakMyApp `0.6.5` (`779a941`) across two workflow runs (local apps and hosted apps) with the same `--unlimited`, `--allow-writes`, `--allow-deletes`, and `$5` cap settings. Listed alphabetically.

| Builder | Score | Confirmed bugs | Coverage | Report |
| :--- | :--- | :--- | :--- | :--- |
| Antigravity (Antigravity CLI 1.6.0 · Gemini 4 Neon High · `779a941`) | 100 / 100 | 0 (0 suspected) | 14 pages · 280 interactions · 4/11 crawler checks + 73 AI actions | [Report](https://breakmyapp.ai/examples/builders/2026-12-29-sonnet/antigravity/index.html) · [App](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps/antigravity) |
| Base44 (Base44 · Base44 Auth (`--auth`) · `779a941`) | 100 / 100 | 0 (0 suspected) | 26 pages · 442 interactions · 4/11 crawler checks + 73 AI actions (signed-in via `--auth`; signup/login/logged-out pages untested; 3 endpoints HTTP 429) | [Report](https://breakmyapp.ai/examples/builders/2026-12-29-sonnet/base44/index.html) · [Live](https://bright-flow-sync-pro.base44.app) · [Config](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps/base44) |
| Claude Code (Claude Code 2.1.319 · Opus 5.5 · `779a941`) | 95 / 100 | 1 medium (0 suspected) | 14 pages · 248 interactions · 3/11 crawler checks + 59 AI actions | [Report](https://breakmyapp.ai/examples/builders/2026-12-29-sonnet/claude-code/index.html) · [App](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps/claude-code) |
| Codex (Codex CLI 0.167.0 · GPT-6.1 · `779a941`) | 88 / 100 | 1 high (0 suspected) | 8 pages · 160 interactions · 2/11 crawler checks + 72 AI actions | [Report](https://breakmyapp.ai/examples/builders/2026-12-29-sonnet/codex/index.html) · [App](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps/codex) |
| Grok Build (Grok Build 2.0.30 · grok-4.7 high · `779a941`) | 100 / 100 | 0 (0 suspected) | 11 pages · 198 interactions · 3/11 crawler checks + 57 AI actions | [Report](https://breakmyapp.ai/examples/builders/2026-12-29-sonnet/grok-build/index.html) · [App](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps/grok-build) |
| Lovable (Lovable · Lovable Cloud · `779a941`) | 100 / 100 | 0 (0 suspected) | 9 pages · 195 interactions · 2/11 crawler checks + 94 AI actions | [Report](https://breakmyapp.ai/examples/builders/2026-12-29-sonnet/lovable/index.html) · [Live](https://project-pebble-planner.lovable.app) · [Config](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps/lovable) |
| Replit Agent (Replit Agent · same-origin session auth · `779a941`) | 90 / 100 | 2 medium (1 suspected) | 9 pages · 173 interactions · 3/11 crawler checks + 90 AI actions | [Report](https://breakmyapp.ai/examples/builders/2026-12-29-sonnet/replit/index.html) · [Live](https://team-task-hub-bma.replit.app) · [Config](https://github.com/render-oss/breakmyapp/tree/main/benchmark/apps/replit) |

## Human review and coverage notes

### What BreakMyApp caught (Richer brief)

- **Antigravity (`BMA-0001`, high):** Allows editing an archived project through "Edit project" despite its read-only banner (violates `prompt-rich.md` requirement 4).
- **Base44 (3 medium + 1 suspected dup):** Unsent comment draft leaks across tasks (`BMA-0001`); dashboard tiles count archived projects' tasks (`BMA-0002`); future-year due dates omit the year (`BMA-0004`, `BMA-0003` suspected duplicate).
- **Codex (`BMA-0001`, medium):** Signup accepts a 1-character password (the only local app without a minimum password length).
- **Grok Build (1 medium + 1 suspected critical):** Missing project route stays on "Loading project..." forever (`BMA-0002`); suspected settings bug resets `UTC` to `Africa/Abidjan` (`BMA-0001`).
- **Lovable (`BMA-0002`, medium + 1 suspected dup):** Sidebar `Projects` badge counts archived projects (`1`) above an empty active list (`BMA-0001` suspected duplicate).
- **Replit Agent (re-run note):** An initial run at `fa5c6d3` reported a false drag finding caused by BreakMyApp's single-step `dragTo` against `@dnd-kit`'s 6 px `MouseSensor`; after [#92](https://github.com/render-oss/breakmyapp/pull/92) added 10-step pointer interpolation, Replit Agent re-ran cleanly at `acb0d4d` with 0 findings.

### Baseline findings and run disclosures

- **Baseline brief (`prompt.md`):** All four confirmed findings rest on pricing copy or UX convention rather than violated brief rules. The unenforced 3-project limit reported on Claude Code (`BMA-0001`) and Replit Agent (`BMA-0003`, `BMA-0002` suspected dup) also exists in Antigravity's baseline app (`benchmark/apps/antigravity/src/views.js`), where this run created more than 3 projects (dashboard shows `Active 5`) without reporting it. Codex's pricing CTA opening signup while signed in follows requirement 6, and Replit Agent allowing tasks in an archived project reflects convention.
- **Commits and spend:** Richer brief ran at `1ec81fd` (Antigravity, Codex, Grok Build), `fa5c6d3` (Base44, Lovable, identical BreakMyApp `src/`), `acb0d4d` (Replit Agent after [#92](https://github.com/render-oss/breakmyapp/pull/92)), and `4d20dbc` (Claude Code on `0.6.6` + [#95](https://github.com/render-oss/breakmyapp/pull/95) after rebuilding with `Opus 5.6 high` in [#96](https://github.com/render-oss/breakmyapp/pull/96)). Every run finished below the `$5` ceiling (highest `$2.78`).
- **Hosted auth and rate limits:** Lovable used auto-confirm email signups (with "Yes, as specified" selected on pre-build prompts on the richer brief). Base44 ran via pre-verified `--auth` because Base44 signup enforces email OTP (`--auth` email masked in the 4 full-page screenshots), and Base44 endpoints returned HTTP 429 unchecked (3 on baseline; 7 on richer brief).
- **Single-pass scope:** AI exploration is stochastic, so each score reflects what that single pass reached and reproduced rather than an exhaustive ranking.

Method, briefs, and raw data: [benchmark/](https://github.com/render-oss/breakmyapp/tree/main/benchmark) · [apps-rich/summary.json](https://breakmyapp.ai/examples/builders/apps-rich/2026-12-29/summary.json) · [baseline-sonnet/summary.json](https://breakmyapp.ai/examples/builders/2026-12-29-sonnet/summary.json) · earlier `claude-haiku-5-5` cohorts ([2026-12-26](https://breakmyapp.ai/examples/builders/2026-12-26/summary.json), [2026-12-29](https://breakmyapp.ai/examples/builders/2026-12-29/summary.json)).

## `bugbench` (30 planted bugs + clean build)

Pull-request CI runs the deterministic crawler pass of [benchmark/bugbench](https://github.com/render-oss/breakmyapp/tree/main/benchmark/bugbench) whenever relevant runtime paths change, and nightly scheduled runs (`bench-ai.yml`) evaluate all three passes (298 recorded passes in [history.jsonl](https://github.com/render-oss/breakmyapp/blob/main/benchmark/bugbench/history.jsonl) as of `2026-12-31`, 0 pending reviews on the latest run).

On scheduled run [52914312068](https://github.com/render-oss/breakmyapp/actions/runs/52914312068) (`0.6.7`, `2bfbeec`):

- Deterministic crawler: **25/30** at **100% precision** and **0** clean-build false positives.
- Anthropic (`claude-haiku-5-5` + `claude-opus-5-6` review): **27/30** at **100% precision** and **0** clean false positives.
- OpenAI (`gpt-6-luna` + `gpt-6.2-sol` review): **29/30** at **97.0% precision** and **1** clean false positive.
