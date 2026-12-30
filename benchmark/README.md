# Benchmark

This folder holds two benchmarks:

- **bugbench**, the planted-bug benchmark. It measures BreakMyApp itself: how many known bugs a run
  finds (recall), how many of its confirmed findings are real (precision), what each confirmed finding
  costs, and how soon the first one arrives. Every change to the crawler, the agent, or the verifiers is judged on it.
- **The builder comparison**. It gives one SaaS brief to several AI app builders and runs BreakMyApp
  on each generated app. It is a marketing piece and is described at the end.

## Bugbench

`bugbench/` is the task tracker that `prompt.md` describes: signup, login, a dashboard of projects
with rename, archive, and an active or archived filter, tasks with a due date and a priority,
settings, pricing, and a phone layout. It is a plain Node server with no dependencies, like the
fixtures. About 30 bugs are planted in it, and each one is on or off by name.

```bash
BUGS=all npm run bugbench                       # every bug on, http://127.0.0.1:4600
BUGS= npm run bugbench                          # the clean build
BUGS=terms-link-404,export-csv-500 npm run bugbench
```

Log in as `demo@bugbench.test` with the password `bugbench-demo`, or sign up. Every new account
gets the same three sample projects, and project numbers count per account, so `/projects/1` is the
first project of whoever is logged in. Data lives in memory and resets when the server restarts.

### Files

```
bugbench/
  bugs.json      the manifest: every planted bug, how to prove it, and how to match a finding to it
  server.mjs     HTTP routes and the JSON API
  views.mjs      the HTML pages; each planted bug is a branch on on("<bug id>")
  store.mjs      in-memory accounts, sessions, projects, and tasks
  flags.mjs      parses BUGS and rejects unknown IDs
  probe.mjs      runs a bug's probe in Playwright and evaluates its assertion
  score.mjs      matches findings to bugs, computes the numbers, and checks the gate
  chart.mjs      draws history.svg from history.jsonl
  bench.mjs      runs BreakMyApp on both builds, scores, and appends to the history
  results.mjs    where runs are saved, and how a history line finds its saved findings
  review.json    labels for findings that a person must judge (committed)
  history.jsonl  one line per pass per benchmark run (committed)
  history.svg    the history as charts (committed)
  results/       raw run output of older runs and of CI (not committed)
```

### Running

```bash
npm run bench                                   # crawler pass, plus an AI pass per provider with credentials
npm run bench -- --crawler-only                 # the free pass that CI runs
npm run bench -- --passes anthropic,openai      # pick passes
npm run bench -- --budget 10                    # AI spend cap per provider, default $15
npm run bench -- --rescore 2026-11-09T00:48:37.393Z     # score one saved run again, at no cost
npm run bench -- --rescore-all                          # score every history line again whose run was saved
npm run bench -- --check --reason "new detector trades recall for cost"   # accept a gate failure
node benchmark/bugbench/bench.mjs --baseline            # which runs the gate would compare with; runs nothing
```

#### Saved runs

Each run saves the raw output of BreakMyApp (`findings.json`, the report, the CLI log) and a
`summary.json` in a directory named after the run's date. The default is outside the checkout, in
`~/.cache/breakmyapp/bugbench/results/<date>` (under `$XDG_CACHE_HOME` when it is set), and every
checkout and worktree of the repository shares it. Set `BUGBENCH_RESULTS_DIR` to save elsewhere,
or pass `--out <dir>` for one run. A worktree can be deleted after its branch merges, and the
findings behind its history lines stay, so they can be scored again when review labels change.
Runs from before this change were saved in `benchmark/bugbench/results/` in each checkout; that
directory is searched too. The CI workflows set `BUGBENCH_RESULTS_DIR` to it, so they can upload it.

#### Rescoring

Rescore after you label findings in `review.json` or change a match rule. Nothing runs and nothing
is spent: the saved findings are scored with the current rules and labels.

- `--rescore <run>` scores one saved run. `<run>` is a results directory, or the run's `date` as it
  appears in `history.jsonl` (either `2026-11-09T00:48:37.393Z` or the directory form
  `2026-11-09T00-48-37-393Z`).
- `--rescore-all` scores every line of `history.jsonl` whose saved findings it can find, and lists
  the lines it could not find findings for. Those lines stay as they were.

A rescored line replaces the run's old line in place, so the history stays in run order, with the
original date, commit, `dirty` flag, budget, and reason, and a `rescored` time. Every other line
keeps its exact text, so the change merges cleanly with other branches' edits to the file. A run is
matched to its line by date, pass, and commit; `--rescore` appends a line only when the history has
none for that run, for example after `--no-history`. Add `--no-history` to print the new numbers
without writing them.

`npm run bench` builds the CLI, then for each pass runs `breakmyapp test` against a fresh server
with `BUGS=all` and another with `BUGS=`. Before each run it logs in as the demo user through the
app's API and passes the session to `--auth`. Runs use `--allow-writes` and fixed limits
(40 pages, 150 actions, both viewports) so results stay comparable across releases. Every pass
also uses `--allow-deletes`, which deletes only records the run created, so
`delete-removes-wrong-task` can be reached: the crawler adds two rows of its own and deletes the
first, and the agent can delete on a project it made.

The passes are:

| Pass | Command | Cost |
|---|---|---|
| `crawler` | `--ai none` | free |
| `anthropic` | `--ai anthropic` (claude-haiku-5-5 + review claude-opus-5-6) | at most the budget, split over the two builds |
| `openai` | `--ai openai` (gpt-6-luna + review gpt-6.2-sol) | at most the budget, split over the two builds |

An AI pass runs when its provider has a credential: an API key (`ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`), or the workload identity variables described under *CI*. Each provider is
reported on its own line, so the two can be compared. An AI pass includes the crawl, because that is
what a user gets from `--ai`. It keeps the CLI's default step, action, and token limits, so it
measures what users get; the budget is only a ceiling. A run that stops at the default step limit (100 model steps)
costs far less than the budget.

### The numbers

Recall and precision come first: a change must not trade one for the other without a stated reason.
Each pass prints, and appends to `history.jsonl`:

1. **Recall**: planted bugs with at least one confirmed, proven matching finding on the all-bugs
   build, or a confirmed finding a person labeled a symptom of the bug (see below), overall, by
   category, and by interaction. Suspected matches are listed but do not count.
2. **Precision**: of the confirmed findings on both builds, the share that are real. A finding is real
   when it is a proven match of a planted bug on the all-bugs build, or a person labeled it `real`.
   Unproven matches, false alarms, and findings still waiting for review count against it, so
   precision is a lower bound until review is done.
3. **False positives on the clean build**: confirmed findings on the clean build that a person has
   not labeled a real bug. Unlabeled findings count, so the number is an upper bound until review.
4. **Dollars per confirmed finding**: the agent's spend on the all-bugs build divided by the planted
   bugs it confirmed. The crawler pass is $0.
5. **Minutes to the first confirmed finding**: from the start of the all-bugs run to the first
   confirmed finding that matches a planted bug or is labeled a symptom of one.

A history line also has the bugs found, the bugs only suspected, the cost and duration of each build,
the number of unmatched findings, the number still waiting for review, the commit, a `dirty` flag
when the working tree had changes beyond the benchmark's own files, and a hash of `bugs.json`.

Each run redraws `history.svg` from `history.jsonl`: one small chart per number, one line per pass.
`history.jsonl` is the table view of the same data.

![Bugbench history](bugbench/history.svg)

### The gate

The gate for every later phase: recall and precision must not fall, and dollars per confirmed
finding must not rise more than 20% without a stated reason. `bench.mjs` checks it after every pass.

The baseline window is every run of the same pass at the nearest earlier commit, with the same
`bugs.json` hash and a clean working tree. The runs at the new commit, the new one included, are
judged by their median. The gate fails when:

- the median recall or the median precision is lower than the lowest value in the window,
- the median false positives on the clean build are higher than the highest count in the window, or
- the median dollars per confirmed finding are more than 20% above the highest value in the window.

AI runs vary (see *Noise* below), so run each AI pass three times on every commit you compare:
the baseline commit and the new one. A single AI run can fail the gate on noise alone. A run with no
earlier commit to compare with, or after a change to `bugs.json`, passes and says so.

The nearest earlier commit is found in git history, not in file order: of the commits in the
history, the baseline is the nearest ancestor of the new run's commit (`git merge-base
--is-ancestor`). Branches merge in any order, so a later line in `history.jsonl` can be an older
commit, or a commit on a branch the new one does not contain. Neither is a baseline: a branch is
compared with the commit it grew from, not with a sibling branch that merged first. When two
branches merged before the new commit leave two nearest ancestors, the later one in the file wins.
When no commit in the history is an ancestor, the run has no baseline and passes.

`main` squash-merges pull requests, so a branch's own commits never become ancestors of later work,
and most runs are recorded on branch commits. A run on a branch commit therefore stands for the
squash commit of the merged pull request that holds it: when that squash commit is an ancestor of
the new run's commit, the branch's runs are the baseline, and the gate says so ("3 runs at 698c8f5,
squash-merged as 5b76ee1 in #24"). `bench.mjs` asks GitHub through `gh` which pull request holds the
commit. When GitHub does not know the commit (the branch was rebased, or the commit never pushed),
it asks for the first pull request from the run's branch merged after the run; every history line
records its `branch` for this. When the squash commit has runs of its own, they win over the
branch's; among a branch's commits, the later line in the file wins. Runs whose pull request
squash-merged as the new run's own commit are, like runs at that commit, not its baseline. Without
`gh`, or offline, the gate uses git ancestry alone.

To see which runs a run at the current commit would be gated against, without running anything,
use `--baseline`.
Without git, or
when git knows none of the commits (a shallow clone, such as CI's, or deleted branches), the
baseline is the last other commit in the file, as before.

Without `--check`, a gate failure is printed. With `--check`, it makes the exit status 1. To accept
a failure on purpose, pass `--reason "<why>"`: the run passes and the reason is saved in its history
line.

### Noise

Measured on 7 and 8 November 2026 with default limits: six crawler runs (two of them in the
history), four OpenAI runs (gpt-6.1-sol), and three Anthropic runs (claude-opus-5-5). BreakMyApp's
code was the same in every run (commit 7ac2074; the later commits changed only benchmark files).
All runs are scored with the current rules.

| Pass | Recall | Precision | False positives on clean | $ per confirmed finding | Cost per build |
|---|---|---|---|---|---|
| crawler | 10 every run | 100% | 0 | $0 | $0 |
| openai | 11 to 13 | 86% to 100% | 0 | $0.0037 to $0.0050 | $0.05 to $0.06 |
| anthropic | 13 to 14 | 93% to 94% | 0 | $0.023 to $0.032 | $0.32 to $0.42 |

- The crawler is deterministic: the same 10 bugs every run. Its first confirmed finding comes at
  0.17 minutes, and the AI passes inherit that number.
- OpenAI adds one to three bugs to the crawler's ten; Anthropic adds three or four. Only
  `task-date-rollover` was found in every AI run. Anthropic also found `settings-name-escaped` in all
  three of its runs. The other agent finds come and go.
- Every AI false positive was an unproven confirmation: a claim that the verifier accepted because an
  unrelated failure, such as `POST /api/settings → 400`, happened during the replay. Each Anthropic run
  had one, and two of the four OpenAI runs had one or two. This is the main precision problem today.
- Dollars per confirmed finding moved 35% between identical runs, more than the 20% rule allows.
  That is why the gate compares medians against the whole baseline window.
- Every AI run stopped at the default limit of 40 model steps. Anthropic costs about seven times as
  much per build as OpenAI and finds one or two more bugs.

Measure the noise again when the defaults or the models change.

### Scoring

Scoring uses no LLM judge. A finding matches a bug when both hold:

- its `route` is one of the bug's `match.routes` (`"*"` is any route; the default is the bug's `route`), and
- every regular expression in `match.evidence` matches the finding's text: title, actual result,
  evidence summary, console and network lines, signature, and the saved assertion when the finding
  has one. The steps are left out, because the values they type prove nothing.

An agent finding must also be proven by its own evidence. When the verifier confirmed it with text on
the page or the address the steps end on, that counts. When the verifier confirmed it with a failure
that the detectors saw during the replay, at least one of the bug's evidence patterns must match that
failure. Otherwise the finding is **unproven**: it does not count for recall and counts as a false
positive for precision. The printout lists unproven findings with their proof. It also lists findings
that match more than one bug, which means two bugs' evidence patterns overlap and need tightening.

A person labels two kinds of findings: those on the all-bugs build that match no bug, and every
finding on the clean build. `bench.mjs` adds them to `review.json`, keyed by signature, with the label
`pending`. Open the file, set each label to `real` (a real bug that nobody planted) or
`false-positive`, add a note, and commit it. Later runs keep the labels. A `real` bug on the clean
build means the clean build is not clean: fix it in the app, or plant it properly with a flag.

Sometimes the agent sees a planted bug but reports what it did elsewhere, so the finding's route or
wording does not match the bug. For example, with `rename-not-persisted` on, the agent may report
that a rename shows "Saved." on `/api/projects`, or that a whitespace-only name is accepted. When you
can trace such a finding to a planted bug, label it `real` and name the bug:

```json
"agent:/api/projects:renaming a project shows <str> but the n…": {
  "label": "real",
  "symptomOf": "rename-not-persisted",
  "note": "The server reads the wrong field, so the rename never saves."
}
```

A symptom counts for that bug's recall on the all-bugs build, as a match would, and the printout lists
it under "symptoms". It counts only through this label, never through a text match, so precision does
not loosen. On the clean build the planted bug is off, so a finding labeled a symptom there is a false
positive. `bench.mjs` stops with an error when `symptomOf` names no bug in `bugs.json` or the label is
not `real`. Labels do not change the manifest hash, so the gate keeps its baseline. Run
`--rescore-all` so the baseline runs count the symptoms too; it replaces each line in place. Prefer a label to a wider match rule in `bugs.json` when only a
person can tell that the finding is the bug.

### CI

The `bench` job in `.github/workflows/ci.yml` runs `npm run bench -- --crawler-only --check
--no-history` on every push and pull request that can change its result, such as a change to the CLI
or the benchmark app (see `.github/scripts/changes.mjs`). It fails when the crawler misses a bug
whose `expect` is `crawler`, or reports a false positive on the clean build. When the crawler finds a bug it did not
find before, the job says so; set that bug's `expect` to `crawler` so the gain is kept.

`.github/workflows/bench-ai.yml` runs the AI passes every night at 06:00 UTC, and from the Actions
tab on demand with a budget of your choice. Each pass (crawler, anthropic, openai) runs as its own
job, in parallel; a manual run can pick one pass instead of all three:

```bash
gh workflow run bench-ai.yml --repo render-oss/breakmyapp --ref main -f passes=anthropic -f budget=1
```

Each job uploads its results, history, and review file as `bugbench-ai-results-<pass>`. An AI pass whose
agent did not run on a build, or stopped on an error such as refused credentials
(`summary.agentError`), fails with "bench failed: <pass>: the agent stopped on the <build> build: <error>".
That pass is not scored and adds no history line, since its numbers would be the crawler's alone.
This holds with or without `--check`.

It stores no API keys. The job asks GitHub for an OIDC token, and each agent client exchanges it for
a short-lived Anthropic or OpenAI access token (workload identity federation). The clients mint a
fresh GitHub token and exchange it again before each access token expires, so a long run keeps
working. A provider runs only when its IDs are set as repository variables, and the workflow is
skipped until at least one is.

#### One-time setup

This needs an admin on each provider's organization. The trust rules must accept only this
workflow on `main`, so pull requests, other branches, and forks cannot mint tokens. The workflow
runs on `schedule` and `workflow_dispatch`, never on `push`, so a rule must not require the push
event.

The Render GitHub enterprise puts the owner and repository IDs into the subject, so scheduled and
manual runs on `main` carry the subject
`repo:render-oss@114033652/breakmyapp@1455956744:ref:refs/heads/main`, not the plain
`repo:render-oss/breakmyapp:ref:refs/heads/main` that GitHub's docs show. Other claims in the token:
`repository` = `render-oss/breakmyapp`, `repository_id` = `1455956744`, `repository_owner` =
`render-oss`, `repository_owner_id` = `114033652`, `ref` = `refs/heads/main`, and `workflow_ref` =
`render-oss/breakmyapp/.github/workflows/bench-ai.yml@refs/heads/main`.

**Anthropic.** In the Claude Console, open Settings → Workload identity, click **Connect workload**,
and choose **GitHub Actions**. The wizard creates the issuer, a service account, and a federation
rule. Use:

- issuer `https://token.actions.githubusercontent.com`, with discovery for the keys;
- GitHub organization `render-oss`, repository `breakmyapp`, branch `refs/heads/main`, and
  organization numeric ID `114033652`;
- allowed events: not "Only push" (see above);
- subject prefix `repo:render-oss@114033652/breakmyapp@1455956744:ref:refs/heads/main` (exact, with
  no `*`; edit it if the wizard builds the plain form);
- audience `https://api.anthropic.com`;
- claims `repository_id` = `1455956744` and `workflow_ref` =
  `render-oss/breakmyapp/.github/workflows/bench-ai.yml@refs/heads/main`;
- scope `workspace:developer`, in the workspace the benchmark should bill to.

Note the rule ID (`fdrl_...`), the service account ID (`svac_...`), and the organization ID from
Settings → Organization. The workspace ID (`wrkspc_...`) is needed only when the rule covers more
than one workspace.

**OpenAI.** In the OpenAI Platform, open Organization Settings → Security → Workload Identity
Provider and create a provider with issuer `https://token.actions.githubusercontent.com` and
audience `https://api.openai.com/v1`. Leave uploaded JWKS off. On the provider's page, add a service
account mapping that targets a service account in the project the benchmark should bill to, with
these exact key and value rows:

- `iss` = `https://token.actions.githubusercontent.com`
- `aud` = `https://api.openai.com/v1`
- `sub` = `repo:render-oss@114033652/breakmyapp@1455956744:ref:refs/heads/main`
- `repository` = `render-oss/breakmyapp`
- `ref` = `refs/heads/main`
- `workflow_ref` = `render-oss/breakmyapp/.github/workflows/bench-ai.yml@refs/heads/main`

Set **Permissions** to `api.model.request` (the benchmark only calls models). Note the provider ID
and the service account ID.

**Repository variables.** The IDs name the trust rules but grant nothing on their own, so they are
variables, not secrets:

```bash
gh variable set ANTHROPIC_FEDERATION_RULE_ID --body fdrl_...
gh variable set ANTHROPIC_ORGANIZATION_ID --body 00000000-0000-0000-0000-000000000000
gh variable set ANTHROPIC_SERVICE_ACCOUNT_ID --body svac_...
gh variable set ANTHROPIC_WORKSPACE_ID --body wrkspc_...       # only for a rule with several workspaces
gh variable set OPENAI_IDENTITY_PROVIDER_ID --body <provider ID>
gh variable set OPENAI_SERVICE_ACCOUNT_ID --body <service account ID>
gh variable set OPENAI_WIF_AUDIENCE --body <audience>          # only if not https://api.openai.com/v1
```

Then start the workflow on `main` to check it, with one pass and a small budget. A refused exchange
shows on the Claude Console's authentication history (Workload identity → History) with the reason,
most often `match_subject_prefix`: a subject that does not match. OpenAI answers a refused exchange
with "The provided service_account_id mapping does not match token attributes".

The CLI resolves credentials the same way everywhere: an API key wins, and without one, these
variables plus a GitHub Actions OIDC token make `--ai auto` pick that provider.

### The manifest

Each entry in `bugs.json` has:

| Field | Meaning |
|---|---|
| `id` | the name used in `BUGS` and in `on("<id>")` in the app |
| `title` | the bug in one sentence |
| `category` | `crash`, `server`, `navigation`, `validation`, `data`, or `layout` |
| `interaction` | what it takes to see the bug: `load`, `click`, `form`, `stored-state`, `timing`, `hover`, `keyboard`, `drag`, `upload`, or `dialog` |
| `route` | the page where the bug lives |
| `expect` | the cheapest pass that confirms it today: `crawler`, `agent` (an AI pass with today's tools), or `phase3` (needs the hover, key, drag, upload, or dialog inputs of roadmap phase 3) |
| `probe` | Playwright steps that show the bug |
| `assertion` | the check that proves it after the probe |
| `match` | how a finding is matched to it: `routes` and `evidence` |

Probe steps: `goto`, `click`, `fill` with `value`, `select` with `value` (the option label), `hover`,
`press` with an optional `target`, `drag` with `to`, `upload` with `name` and `mimeType`,
`dialog` (`accept` or `dismiss` for later dialogs), `reload`, `wait` (milliseconds), and
`viewport: "mobile"` (390×844). `{project}` is the probe account's "Website redesign" project and
`{unique}` is a value unique to the probe.

Assertion kinds: `visible_text` and `text_absent` (with an optional `selector`), `url_contains`,
`page_error`, `navigation_error`, `http_status` (`method`, `path` as a regular expression, `status`),
`field_value`, `count`, `element_state` (`hidden` or `covered`), and `overflow`.

`test/browser/bugbench.test.ts` runs every probe against both builds: the assertion must hold with
all bugs on and fail on the clean build. That keeps the manifest true to the app.

### Adding a bug

1. Add an entry to `bugs.json` with a new `id`, its probe, its assertion, and its match rule. Make
   the evidence patterns specific to this bug, such as an endpoint or an error text only it produces,
   so a finding cannot match two bugs by accident.
2. Plant it in `views.mjs` or `server.mjs` behind `on("<id>")`. The clean branch must be correct
   behavior, not just the absence of the symptom.
3. Run `npx vitest run test/browser/bugbench.test.ts` and `npm run bench -- --crawler-only`.
4. Set `expect` to the cheapest pass that confirms it.

Changing the app or the manifest changes what the numbers mean. Note it in the commit message, so a
jump in the history can be traced to the benchmark and not to BreakMyApp.

## Builder comparison

The builder comparison gives the same SaaS brief (`prompt.md`) to several AI app builders, deploys
each generated app, runs BreakMyApp against it, and publishes the results with the prompts, the
generated repositories, and the full reports.

```
benchmark/
  prompt.md            the baseline SaaS brief given to every builder
  prompt-rich.md       the richer team task and sprint workspace brief
  apps/<builder>/      one directory per baseline generated app
    app.json           {"builder": "...", "url": "...", "start": "optional command", "generated": "YYYY-MM-DD"}
    ...                the generated app as a snapshot, when its license allows
  apps-rich/<builder>/ one directory per richer-brief generated app
  results/<date>/      findings.json and index.html per builder, plus summary.json (apps-rich writes under results/apps-rich/<date>/)
  run.sh               runs every app in a suite and writes a dated results directory
```

Four generated apps (`antigravity`, `claude-code`, `codex`, and `grok-build`) and three hosted builder configs are committed in each suite: `benchmark/apps/` (`base44` at `https://bright-flow-sync-pro.base44.app`, `lovable` at `https://project-pebble-planner.lovable.app`, and `replit` at `https://team-task-hub-bma.replit.app`) and `benchmark/apps-rich/` (`base44` at `https://fantastic-sprint-flow-hq.base44.app`, `lovable` at `https://screenshot-spark-replica-8612.lovable.app`, and `replit` at `https://team-task-and-sprint-workspace.replit.app`). Each local app was built headless from the
brief with one prompt and no follow-up, and its `app.json` records the tool version, the model, and
the exact command; `base44/app.json`, `lovable/app.json`, and `replit/app.json` record the hosted build details and auth setting (including Lovable's `"Yes, as specified"` pre-build confirmation prompts in `apps-rich/lovable/app.json`). When a hosted platform enforces mandatory email OTP on signup (as Base44 does), `app.json` can declare an `auth` block (`loginUrl`, `emailEnv`, `passwordEnv`, and optional `localStorageTokenKey`) so `run.sh` mints a temporary `--auth` Playwright storage state in `os.tmpdir()` and scrubs `state/` and `traces/` directories from `benchmark/results/` before artifact upload. Published results are committed under `site/examples/builders/` (`summary.json`, plus `findings.json`, `index.html`, `writes.json`, and `agent-usage.json` per builder):

- `site/examples/builders/2026-12-26/`: BreakMyApp `0.6.2` via `.github/workflows/bench-ai.yml` `passes=builders` (run `51929262209` at commit `4ada671` for `antigravity`, `claude-code`, and `codex`, and run `52024278636` at commit `69a66ad` for `lovable`).
- `site/examples/builders/2026-12-29/`: BreakMyApp `0.6.4` plus `main` changes at `5d67b77` (shipped in `0.6.5`) via `.github/workflows/bench-ai.yml` `passes=builders` (run `52429361579` for `replit`, `base44`, and `grok-build`, with `--allow-deletes`, 100-step / 100-action AI limits, and a pre-verified `--auth` session for `base44`).
- `site/examples/builders/2026-12-29-sonnet/`: BreakMyApp `0.6.5` (`779a941`) via `.github/workflows/bench-ai.yml` `passes=builders`, `suite=apps`, `ai_model=claude-sonnet-5-6`, `unlimited=true`, `budget=5` (run `52443584641` for `antigravity`, `claude-code`, `codex`, and `grok-build`; run `52443587495` for `base44`, `lovable`, and `replit`, with a pre-verified `--auth` session for `base44` and finding screenshots included under `screenshots/`).
- `site/examples/builders/apps-rich/2026-12-29/`: BreakMyApp `0.6.5` plus `main` changes at `1ec81fd` / `fa5c6d3` (identical `src/`), `acb0d4d` (`#92` multi-step `dragTo` fix), and `4d20dbc` (`0.6.6` plus `#95` and `#96`) via `.github/workflows/bench-ai.yml` `passes=builders`, `suite=apps-rich`, `ai_model=claude-sonnet-5-6`, `unlimited=true`, `budget=5` (run `52470422102` at `1ec81fd` for `antigravity`, `codex`, and `grok-build`; runs `52602898551` for `lovable` and `52602868216` for `base44` at `fa5c6d3`, with a pre-verified `--auth` session for `base44` and the `--auth` email line masked in the 4 full-page Base44 `BMA-*.png` screenshots; run `52626019765` at `acb0d4d` for `replit`, replacing run `52597704462` at `fa5c6d3` whose sole finding was a single-step `dragTo` false positive fixed in `#92`; and run `52668178398` at `4d20dbc` on `2026-12-30` for `claude-code` after rebuilding with `claude-opus-5-6 (high)` in `#96`, replacing the `claude-fable-5-2` build from run `52470422102` at `1ec81fd`; finding screenshots are included under `screenshots/` for builders with findings).

Add an app by creating `apps/<builder>/app.json` (or `apps-rich/<builder>/app.json` for `prompt-rich.md`)
with either a deployed `url` or a `start` command that serves it on `http://127.0.0.1:4500`.

```bash
./benchmark/run.sh                 # every app in apps/
./benchmark/run.sh lovable replit  # a subset
BMA_SUITE=apps-rich BMA_AI_MODEL=claude-sonnet-5-6 BMA_UNLIMITED=true BMA_AI_MAX_COST=5 ./benchmark/run.sh
```

`run.sh` passes `--allow-writes` and `--allow-deletes` because every benchmark app is disposable. Optional environment variables select the suite (`BMA_SUITE=apps` or `apps-rich`), exploring model (`BMA_AI_MODEL`, which must have pricing in `src/agent/pricing.ts` when paired with `BMA_UNLIMITED=true` or `BMA_AI_MAX_COST`), unlimited exploration (`BMA_UNLIMITED=true`), per-app dollar cap (`BMA_AI_MAX_COST`), and required AI execution (`BMA_REQUIRE_AI=true`, set automatically by `bench-ai.yml` `passes=builders`); `.github/workflows/bench-ai.yml` exposes the suite, model, unlimited, and budget options as `workflow_dispatch` inputs (`suite`, `ai_model`, `unlimited`, and `budget`, where `budget` defaults to `15` USD unless overridden). By
default (`--ai auto`), `breakmyapp test` runs with Anthropic when Anthropic
credentials are configured, with OpenAI when only OpenAI credentials are
configured, and otherwise runs the deterministic pass only. Both are reported in
`summary.json`, along with check coverage, blocked or unread requests, early
stops, and any CLI or agent errors.

Builder runs are slow and are not part of CI. Expected findings are reviewed by
a human before publication; the tool's output is evidence, not the verdict.
