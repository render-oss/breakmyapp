# BreakMyApp GitHub Action

Test a [Render preview environment](https://render.com/docs/preview-environments)
or any preview deployment on every pull request, upload the report as a
workflow artifact, and keep one PR comment up to date with the score, the
coverage, and the top findings. The comment is edited on each run; there is
never a new comment per push.

Each confirmed finding in the comment has a fix prompt in a code block. Paste
it into Claude Code, Codex, or Antigravity in your checkout of the branch. It tells
the agent to download the report artifact with `gh run download`, read the
finding's brief, make the smallest fix, and run `breakmyapp verify` against
your local app until the check that confirmed the bug passes.

```yaml
name: BreakMyApp
on:
  pull_request:
  push:
    branches: [main]     # the runs on main are the baseline of each pull request

permissions:
  contents: read
  actions: read          # to download the report of the latest run on main
  pull-requests: write

jobs:
  breakmyapp:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: render-oss/breakmyapp/action@v0.6.10
        with:
          url: ${{ github.event_name == 'pull_request' && format('https://my-app-pr-{0}.onrender.com', github.event.pull_request.number) || 'https://my-app-staging.onrender.com' }}
          diff: auto
          fail-on: new-high      # none (default), low, medium, high, critical, or new-low … new-critical
```

Keep the workflow on `pull_request` (baseline comparison, `diff: auto`, and PR
comments run on `pull_request` events) and add a wait step before BreakMyApp so
the preview environment finishes deploying the new commit before the run starts
(waiting only for HTTP 200 confirms the first deploy, whereas later pushes may
serve the previous build until the new deploy is live). Render preview URLs vary
by service name and may include a service suffix; substitute your own preview
URL pattern above.

## Baselines

On a pull request, the Action downloads the `breakmyapp-report` artifact of
the latest run on the base branch and passes it to `--baseline`. Each finding
is then new, still open, or flaky, and the base branch's findings that the
pull request's run did not see are replayed against the preview: fixed when
their check no longer holds. The comment shows new findings and fixed ones
first, with a fix prompt for each new one, and folds the ones still open.

`fail-on: new-high` fails only on new confirmed findings at high or above, so
a bug that is already on the base branch does not block an unrelated pull
request. `fail-on: high` still counts every confirmed finding. Without a
baseline every finding is new, so the two behave the same.

The baseline needs runs of the same workflow on pushes to the base branch,
and `actions: read` for the token. When there is none, or the download
fails, the run goes on without one and says why in the log. Set
`baseline: none` to turn it off, or pass the path of a run folder or a
`findings.json` that an earlier step put in the workspace.

Findings in `.breakmyapp/ignore.json` in the checked-out repository are left
out of the counts, the score, `fail-on`, and the comment. Write that file with
`npx breakmyapp ignore <id> --reason "…"` and commit it; the job must check
out the repository for the run to read it.

Inputs: `url` (required), `fail-on`, `baseline` (`auto`, `none`, or a path),
`diff` (`auto`, `none`, or a git revision; on checked-out pull requests `auto` fetches the PR base commit automatically even on shallow checkouts, whereas an explicit branch ref such as `origin/main` requires checking out that ref with `fetch-depth: 0` or an explicit `git fetch`),
`brief` (path to a UTF-8 text or Markdown product brief file in the checked-out repository for AI exploration and review, treated as untrusted data),
`comment`, `ai`, `allow-writes`,
`allow-deletes`, `setup`, `teardown`, `max-pages`, `max-actions`, `timeout`, `ignore` (comma-separated URL substrings
or globs of failed requests to leave out), `ai-max-cost` (dollar cap for AI
exploration, default 5), `a11y` (run axe-core, default false), `browser`
(`chromium`, `firefox`, or `webkit`, default `chromium`; the Action installs
only that engine), `version`,
`github-token`. Outputs:
`score`, `confirmed`, `report`, `new`, and `fixed` (the last two are empty
without a baseline).

Set `ai: anthropic` and `ANTHROPIC_API_KEY`, or `ai: openai` and
`OPENAI_API_KEY`, in the job `env` to run AI exploration. Set
`allow-writes: "true"` only for disposable preview environments, because
signup and create forms are then submitted with synthetic data.

To test create, edit, and delete flows on a staging app, give each run a
disposable account with `setup` and remove it with `teardown`. The job must
check out the repository first, because `allow-writes` against a remote URL
needs that origin in `writeOrigins` in the committed `breakmyapp.config.json`,
and the commands usually run scripts from the repository:

```yaml
    steps:
      - uses: actions/checkout@v7
      - uses: render-oss/breakmyapp/action@v0.6.10
        with:
          url: https://my-app-staging.onrender.com
          allow-writes: "true"
          allow-deletes: "true"
          setup: node scripts/bma-setup.mjs
          teardown: node scripts/bma-teardown.mjs
```

The uploaded report includes `writes.json`, the list of every state-changing
request the run sent. See "Safe writes on staging" in the main README for the
setup and teardown contract.

The Action passes `--yes` to the CLI. By using it you confirm you own the
preview deployment or have permission to test it.
