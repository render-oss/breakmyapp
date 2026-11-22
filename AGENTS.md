# breakmyapp

Read these before you change anything:

- [`CONTRIBUTING.md`](./CONTRIBUTING.md): setup, where code lives, and how to run things.
- [`docs/EMPIRICAL_HYGIENE.md`](./docs/EMPIRICAL_HYGIENE.md): the mistakes this repository has
  already made, and how each was fixed.

Read these when your change needs them:

- [`SPEC.md`](./SPEC.md), when it changes what BreakMyApp does or reports: what the product is for,
  and what it promises about safety, privacy, and evidence.
- [`docs/architecture.md`](./docs/architecture.md), when it changes how a run moves through the
  code.

## The two rules

Every change keeps [the two rules in `CONTRIBUTING.md`](./CONTRIBUTING.md#the-two-rules): no
fabricated findings, and no noise. They are why a developer can trust a finding.

## Working on the code

- **Check your plan against the lenses before writing code.** Go through each lens in
  [`docs/EMPIRICAL_HYGIENE.md`](./docs/EMPIRICAL_HYGIENE.md) and change the plan wherever it would
  draw a finding. Changing a plan is free. The same finding at review costs a rewrite.
  - **Fabricated findings:** a finding confirmed by anything except its own check in a fresh replay.
  - **Noise:** correct behavior reported as a bug, often caused by the run itself.
  - **Benchmark overfitting:** a check, default, or flag whose only evidence is bugbench.
  - **Band-aid fixes:** matching wording, a word list, or one case instead of the real signal.
  - **Discarded error evidence:** an error or a missing comparison turned into a pass.
  - **Engine drift:** Chromium, Firefox, and WebKit behaving differently.
  - **Provider drift:** the Anthropic and OpenAI adapters diverging.
  - **Arbitrary waits:** a sleep, retry, or timeout that hides a race.
  - **Action budget:** a check that uses up the action limit, so later pages never get tested.
  - **Scope and safety:** a way around the action policy, or a change the user wouldn't make.
  - **Hand-rolling:** reimplementing something Playwright, axe-core, or Vitest already does.
  - **Duplication:** the same rule in two places that can drift apart.
  - **Config-matrix expansion:** new flags, environment variables, or modes.
  - **Overclaiming:** output that reads as clean or complete when it isn't.
  - **Benchmark records:** bench history or labels edited by hand, lost, or never reviewed.
- **Fix every instance.** When you find a bug or a pattern worth changing, search `src/`, `test/`,
  `fixtures/`, `benchmark/`, `plugins/`, and `action/` for the same pattern and fix all of it in
  the same change.
- **Prefer the smaller system.** Remove or consolidate code before adding a layer, flag, or special
  case. If a fix grows the code, look for a version that shrinks it.
- **Fix the cause in the shared code.** A bug tells you something about the design. Before you
  patch one detector, check, or provider, ask whether the fix belongs in code they all use: the
  recorder, the action executor, the reproduction step, or the provider interface.
- **Prove a detection change on real pages.** Run the CLI against `fixtures/healthy` and
  `fixtures/broken`, and run `npm run bench` before and after. Put the bugbench score and
  precision from both runs in the pull request. Say so if the healthy fixture or the clean
  benchmark build gained a finding. Then run it on at least one application not built for
  bugbench, and report what it found there and any false positives.
- **Test what a user or caller sees.** Run the code and check its output. Don't assert on source
  text. A bug fix's test should fail on the old code, through the real path. Locally, run
  typecheck and the tests your change affects; CI runs the full suite in shards.
- **List interface changes in the pull request.** Name every CLI flag, environment variable, MCP
  tool, and `findings.json` field you added, removed, or changed, with its default and the reason.
  If you changed none, say so.

## Empirical hygiene review

Every pull request gets an independent review against every lens, recorded in its description.
The `Empirical hygiene review` CI check fails until the record covers every lens for the head
commit.

1. **Collect the evidence.** In a scratch directory outside the checkout, save the diff against
   `origin/main` and the commands you ran with their real output: typecheck, tests, CLI runs
   against the fixtures, and bugbench before and after. Reviewers get these files and the source
   tree. They never get your summary.
2. **Triage.** Give one subagent on the latest Haiku model the diff and every lens not marked
   _always reviewed_. It marks each lens relevant or not relevant, with a one-line reason. A lens is
   relevant when the diff changes code, tests, or claims in that lens's area; a changelog that only
   names an existing flag does not make Config-matrix expansion relevant by itself. If it's unsure about a lens, that lens is relevant.
3. **Review.** Start one fresh subagent for each relevant lens and each _always reviewed_ lens, all
   in parallel. Keep working on the pull request while they run. Each reviewer reads its lens and
   examples, examines the diff and the code it touches, and judges what the pull request adds,
   changes, or claims. A problem the pull request inherits from main is not its to fix, unless its
   own claims cover it or its changes newly reach or expose it. Report any other inherited problem
   you find as a note in the assessment, without requesting changes for it.

   Request changes only for a problem this pull request adds or makes worse that a user would
   hit: a false or noisy finding, a broken safety promise, a claim its own evidence contradicts,
   or a check that quietly does nothing. Show it with `file:line`, and for behavior, with a run or
   a probe that reproduces it. Everything else is a note on an Accept: small duplication, wording,
   style, a test that could be stronger, or an edge case nobody has reproduced. A note can be
   followed up later; it does not hold the pull request. Two things hold it without a probe: a path
   around the action policy or to a fabricated confirmation that the reviewer can trace through the
   code by `file:line`, and evidence this guide requires that is missing, such as the bench before
   and after or the run on an application not built for bugbench. Each reviewer returns:
   - **Accept** or **Request changes**
   - a **score out of 100**, higher is better
   - **one or two sentences** citing `file:line`, with the smallest correction needed or the
     reason the lens has nothing to find

   Scores are for information only. Nothing adds them up or sets a threshold.
4. **Record the results** in the description, and leave the rest of it as it is:

   ```markdown
   ## Empirical hygiene review

   **Each lens is a mistake this repository has made before.** [Read the lenses](https://github.com/render-oss/breakmyapp/blob/main/docs/EMPIRICAL_HYGIENE.md)

   Reviewed commit: `<full head sha>`

   | Lens | Verdict | Score | Reviewer | Assessment |
   | :--- | :---: | :---: | :--- | :--- |
   | [Noise](https://github.com/render-oss/breakmyapp/blob/main/docs/EMPIRICAL_HYGIENE.md#noise-always-reviewed) | ✅ Accept | ![90/100](https://img.shields.io/badge/90-1a7f37?style=flat-square) | Opus 5.5 | ... |
   | [Engine drift](https://github.com/render-oss/breakmyapp/blob/main/docs/EMPIRICAL_HYGIENE.md#engine-drift) | ➖ Not relevant | — | Haiku 5.5 triage | The diff touches no browser code. |
   ```

   Write one row per lens, in the guide's order, named exactly as its heading and linked to its
   section. Use each reviewer's own verdict, score, and words. Mark a review that's still running
   as `⏳ Pending`, and fill it in when it returns. Never invent a result, and never put your own
   review in place of a reviewer's.

   - Verdicts: `✅ Accept`, `🟡 Waived`, `➖ Not relevant`, `❌ Request changes`, `⏳ Pending`. The
     check fails a row whose marker, when it has one, does not match its word.
   - Scores are badges, `![N/100](https://img.shields.io/badge/N-COLOR?style=flat-square)`, whose
     number and alt text must match. COLOR is `1a7f37` for 90 and up, `4d7c0f` for 80 to 89,
     `9a6700` for 70 to 79, `bc4c00` for 60 to 69, and `cf222e` below 60, all dark enough for the
     badge's white text. The check does not read the color. A Not relevant row has `—`.
5. **Act on requested changes** before merging. Fix what was requested and nothing more; leave
   notes for a later pull request. After new commits, have fresh reviewers reassess the lenses that
   requested changes and any lens whose area the new commits touch. Carry the other rows forward, say in the report which
   rows were carried and from which commit, and update the reviewed commit.

Only a maintainer can waive a lens, for one pull request, in their own words. To record it, keep
the reviewer's score, set the verdict to `Waived`, and write the assessment as `Waived by <name>:
<the objection that was waived>`. Never write a waiver a maintainer didn't give.

## Growing the guide

When a review or an incident shows a pattern again, add it as an example under its lens in
`docs/EMPIRICAL_HYGIENE.md`: the pull request, the date, what happened, and where it stands now.
Only a maintainer adds a lens or changes a lens's text.
