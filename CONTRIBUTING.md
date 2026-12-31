# Contributing to BreakMyApp

Thanks for helping. This guide covers the setup, the rules that keep the
engine honest, and how to send a change.

## Setup

```bash
git clone https://github.com/render-oss/breakmyapp.git
cd breakmyapp
npm install
npx playwright install chromium
npm test
```

Node 22 or newer. The tests start the two fixture applications themselves
and need no API key.

## The two rules

1. **No fabricated findings.** A finding exists only when its steps reproduce
   in a fresh browser context and a check sees the failure there: the detector
   that found it, or the check it states (visible text, a URL, an element's
   state, and so on). A verifier that runs that check right before the last
   step refuses the finding if the check already holds there. Some do not run
   it, such as the lost-save and wrong-row delete checks, which read the page after a reload,
   and the mobile-menu check, which taps the menu itself. An agent's
   hypothesis is confirmed only by the check it states. The first new failure
   the detectors see in its replay is recorded as a finding of its own, under
   its own title and check, and never proves the hypothesis. A model's assertion is never enough. If you
   add a detector, add the defect to `fixtures/broken` and the assertion to
   `test/browser`.
2. **No noise.** `fixtures/healthy` must stay at zero findings and zero
   accessibility violations on both viewports. When a user reports a false
   positive, add the pattern to the healthy fixture first, then fix the
   detector.

## Where things live

| Directory | What it owns |
| --- | --- |
| `src/cli` | Commands and flags |
| `src/core` | The run orchestrator, the recorder, scope policy, terminal output |
| `src/browser` | The Playwright session and the action executor |
| `src/explorer` | Discovery, the exploration loop, form probing, the mobile pass |
| `src/detectors` | Console, network, navigation, form, responsive, and axe-core detection |
| `src/findings` | Schema, reproduction, deduplication, scoring, redaction |
| `src/report` | findings.json, the HTML report, cards, badge, Playwright export |
| `src/agent` | The toolbox, policy gate, provider adapters, planning loop |
| `src/fix` | Fix briefs and the hand-off to a coding agent |
| `src/mcp` | The MCP server |
| `action/` | The GitHub Action |
| `plugins/` | Claude Code, Codex, and Antigravity plugins |
| `fixtures/` | The broken and healthy applications |
| `benchmark/` | The launch benchmark harness |
| `site/` | The website, a static site deployed from `render.yaml` on every push to `main` |

`docs/architecture.md` explains how a run flows through these.
`AGENTS.md` is the guide for coding agents working on this repository.
`docs/EMPIRICAL_HYGIENE.md` lists mistakes the repository has made before.

## Running things

```bash
npm run fixture:broken                                   # http://127.0.0.1:4310
npm run dev -- test http://127.0.0.1:4310 --allow-writes # the CLI from source
npm run test:unit                                        # fast
npm run test:browser                                     # both fixtures, about 20 minutes
npx vitest run test/browser --shard=1/10                 # a tenth of them, as one CI job runs
npm run typecheck
```

## Sending a change

- One concern per pull request. Keep detectors, report, and agent changes apart.
- Add or update a test. A detector change without a fixture defect will not be merged.
- Run `npm run typecheck` and `npm test` before you push. CI runs the same.
  CI skips the jobs a change can't affect, so a docs-only pull request finishes
  in seconds, and skips Firefox and WebKit for non-browser source and tooling
  files already covered by unit tests and Chromium. The lists are in
  `.github/scripts/changes.mjs`. If you add a test that reads a file the `test`
  job skips, take the file off that list.
- CI runs the browser tests in ten parallel shards per engine, balanced by each
  file's running time in `test/helpers/sequencer.ts`. A new browser test file
  that takes more than a minute or two should get its time there, or it can
  make one shard the slowest. Split a file that grows past about five minutes.
- Write commit messages and PR descriptions in plain, direct English: what
  changed and why.
- Main requires signed commits. Rewriting a branch's commits (an amend, a
  rebase, or a message filter) drops their signatures, and GitHub then blocks
  the merge with every check green. Re-sign them, for example with
  `git rebase --exec 'git commit --amend --no-edit -S' origin/main`.
- Every pull request gets an empirical hygiene review against the lenses in
  `docs/EMPIRICAL_HYGIENE.md`: a quick triage, then an independent reviewer
  for each lens that applies and each lens marked always reviewed, with the
  results in the PR description. `AGENTS.md` explains the steps, and a coding agent
  working in this repository runs them. If you don't use one, a maintainer
  runs the review for you. The `Empirical hygiene review` check stays red
  until then.
- User-facing text uses American English and never claims BreakMyApp finds
  every bug or performs a security assessment.

## Reporting a false positive

Open an issue with the "False positive" template. Include the finding's title,
the `findings.json` entry, and what the application actually does. A minimal
page that triggers it is the fastest path to a fix.

## Security

See `SECURITY.md`. Do not open public issues for vulnerabilities.
