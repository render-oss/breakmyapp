# Empirical hygiene

These are the mistakes this repository has already made, with when each happened and how it was
fixed. Every pull request is reviewed against every lens below (see `AGENTS.md`). Lenses
marked _always reviewed_ get a reviewer on every pull request, even when triage thinks they don't
apply.

`AGENTS.md` says who may change this guide. A new lens needs a real example.

## Fabricated findings (always reviewed)

A finding is confirmed only when its own check shows the bug in a fresh-context replay. Anything
else that confirms it is a fabrication, including:

- the model saying so
- an unrelated failure during the replay
- a check that already held before the last step
- a step that clicked a different element than the one the finding names

A developer who catches one false bug stops trusting the rest.

- **Any new failure counted as proof.** `requestReproduction` in `src/agent/session.ts` accepted any new detector failure as proof before it looked at the claim. In the baseline Anthropic runs, every unproven finding rested only on a `POST /api/projects` or `POST /api/settings` 400 from a blank-name submit. The fix checks the hypothesis's own `visible_text` or `url_contains` first, and never accepts a 4xx answer to a write. Anthropic's median precision went from 82% to 100% (`benchmark/bugbench/history.jsonl`, ab193ed to 511ba8c). (2026-11-08, merged)
- **Any new failure counted as proof, again.** After that fix, `requestReproduction` still fell back to the detectors when the stated check held before the last step, did not show, or was not given, and confirmed the hypothesis with any new failure under the agent's title. On the assertions fixture, "Refreshing the status leaves it Active", which the page showed before the click, was confirmed by an unrelated `POST /api/refresh` 500. The fix records that failure as a finding of its own, with its own title and check, and attaches a hypothesis with no check to it. ([render-oss/breakmyapp#12](https://github.com/render-oss/breakmyapp/pull/12), 2026-11-14, open)
- **A check that already held.** On the clean build, 3 of 12 OpenAI runs confirmed "Clicking Archive project leaves the project active" from `visible_text "Active"` (`benchmark/bugbench/history.jsonl`, ab193ed and 511ba8c). The page likely showed that text before the click. The fix runs the checks right before the last step and refuses them if they already hold. (2026-11-09, merged)
- **Text no one can see.** Live runs confirmed a hidden "Body" label as stray text and SVG `<defs>` text as a duplicated word. A hydration error was confirmed by the page heading, so `verify` could never call it fixed. The fix reads only visible text (`src/browser/visibletext.ts`) and drops text checks when the proof is an error. (2026-11-08, merged)
- **A stale reference.** After a redirect to the same URL, a ref listed as "Mark as not done" clicked a different task's button, and BMA-0002 was confirmed against a correct application. The fix, `currentRef`, re-reads what the element is now and refuses a mismatch. (2026-11-10, merged)
- **The agent's word about state.** The reviewer accepted clean-build findings on the agent's word about state the page did not show, until a fix made it judge from the evidence (2026-11-09). A day later the reviewer still accepted "Archived project still accepts new tasks", which the brief does not say. (2026-11-10, listed as not covered)

## Noise (always reviewed)

Noise is correct behavior reported as a bug: a clean-build false positive on bugbench, a finding on
`fixtures/healthy`, or a report from a real application. The cause is usually something the run
did or brought with it: the browser's defaults, BreakMyApp's own earlier actions, or data that differs per
account. Ask what the run did to produce the state it reports.

- **Dismissed dialogs.** Findings that "Archive project" and "Log out" do nothing were false. The headless browser dismissed `confirm()`, and the application correctly cancelled. Dialog support was added to handle it. (2026-11-09, merged)
- **The run's own account.** The agent's second apostrophe signup hit the account it had just made, and the reviewer accepted the 409 as a bug on the clean build. The fix adds a `.2` or `.3` suffix to repeated edge-case emails. (2026-11-09, merged)
- **Per-account sample data.** "New user can view and edit another account's project by URL" was labelled a false positive more than once. Each account gets its own sample projects, so `/projects/1` was the user's own copy. (2026-11-09, merged)
- **Input validation reported as a failure.** A 4xx answer to a write sent by an input, such as Enter on a blank title or a 12 MB upload, was reported as a bug. It now counts as validation. (2026-11-09, merged)
- **The run's own second signup, rate limited.** The duplicate-signup check submits the same form twice, so an application that rate limits the second try would have been reported for answering it with "Please try again later." A 429 on a write, in the run or in a replay, now drops the finding. ([render-oss/breakmyapp#13](https://github.com/render-oss/breakmyapp/pull/13), 2026-11-15, merged)

## Benchmark overfitting (always reviewed)

`benchmark/bugbench` plants textbook cases of common bugs, so a good check will often use the same
probe value a planted bug does. That alone isn't overfitting. The mistake is a change whose only
evidence is bugbench: a check, default, ranking, or flag that raises the score with nothing to show
it works on an application nobody planted bugs in. The same people write the planted bugs and the
checks, so a bugbench gain partly measures itself.

For each new check, give:

- the kind of bug it targets, beyond the planted one
- the control that rules out correct behavior, such as a plain value the same form accepted
- a run on at least one application not built for bugbench, with what it found and any false
  positives
- any wording or language the check depends on

Past examples:

- **Bugbench as the only evidence.** #7's crawler checks took the crawler from 18 to 24 of 30 planted bugs. Its only other evidence was a run on two AI-built apps that reported nothing, which shows no false positives there but no finds either. #8 took the crawler to 26 of 30, with the same kind of run on the same two apps, which again reported nothing. The checks themselves target common bugs and most compare against a control. What's missing is proof that they find those bugs anywhere else. ([render-oss/breakmyapp#7](https://github.com/render-oss/breakmyapp/pull/7), 2026-11-13; [render-oss/breakmyapp#8](https://github.com/render-oss/breakmyapp/pull/8), 2026-11-14; on main)
- **Re-ranking for a missed bug.** Edge-case variants were added because the agent never found two planted input bugs. A later change moved email ahead of date, number, and text, because no run had put the apostrophe in the signup email. (2026-11-09, merged)
- **A flag for one bug.** The AI bench passes switched to `--allow-deletes` to reach `delete-removes-wrong-task`. No AI run recorded that day found it (`benchmark/bugbench/history.jsonl`, 2026-11-09). (2026-11-09, merged)

## Band-aid fixes (always reviewed)

A band-aid fixes a symptom by matching its wording, a word list, or a single case. A word list or a
regex over page text, request paths, or error messages is a guess about every application
BreakMyApp will ever test. Use the structural signal where one exists: the element's role, the
request's method and response, the event that fired. Patching a test around a product bug is a
band-aid too.

- **English word lists in crawler checks.** `GENERIC_FAILURE`, `NAMES_TAKEN`, and `PROGRESS` in `src/explorer/contentchecks.ts`, and `refusesEmailFormat`, decide findings by matching English phrases. They miss the same bug in any other language. `GENERIC_FAILURE` also matched "Please try again", which is how many apps word a rate limit, and the duplicate-signup check submits the same form twice. ([render-oss/breakmyapp#7](https://github.com/render-oss/breakmyapp/pull/7), 2026-11-13; [render-oss/breakmyapp#8](https://github.com/render-oss/breakmyapp/pull/8), 2026-11-14; the English lists are on main. The release 0.5.0 pull request took "try again" out of `GENERIC_FAILURE` and drops a second signup answered with 429.)
- **Two shared words make a match.** `describes()` attaches an agent proposal to a known failure when at least two of the failure's words appear in the hypothesis. (2026-11-09, on main)
- **Word lists for forms and requests.** An edit form is one whose button says Save, Update, Rename, Apply, Change, Edit, or Set. A date field matches `/\b(date|due|birthday|deadline|dob)\b/`, copied into `src/agent/edgecases.ts`, `src/explorer/forms.ts`, and `src/explorer/contentchecks.ts`. A held-back request whose path names tracking, analytics, events, or logs is not a finding. (2026-11-09 to 11-13, on main. [render-oss/breakmyapp#16](https://github.com/render-oss/breakmyapp/pull/16) makes the date rule one function, `dateField` in `src/explorer/forms.ts`, that reads the input type first and the words only for a plain text input; the words are still English.)
- **A test patched before the product.** A Firefox `change`-handler exception was worked around by starting the test's crawl on `/dashboard`. The product fix, waiting for capture to go quiet after a fill or select, came later the same day. (2026-11-09, fixed)

## Discarded error evidence (always reviewed)

An error, a missing comparison, or an unconfirmed finding gets turned into a pass, so a run, a
gate, or a report looks green. A failure has to reach whoever reads the result, with enough detail
to diagnose it. A fallback is fine when the result says it fell back. This lens covers code that
swallows an error or a skip, and output that reports a skipped or failed check as a pass; such a
claim is also Overclaiming.

- **AI pass scored without an agent.** OpenAI and then Anthropic refused the credentials. The CLI kept the crawler's findings, and the bench scored them as the AI pass: green, at $0. The fix records `summary.agentError` and fails the pass. ([render-oss/breakmyapp#4](https://github.com/render-oss/breakmyapp/pull/4), 2026-11-13, merged)
- **A check that gave up without a word.** The delete check returned quietly when its rows did not show, its row had no delete button, or the reload after the delete failed, so a run where it checked nothing read like one where deletes worked. Each of those now logs why in `--verbose`. The check still says nothing when it never starts: on a page whose form opens behind a button, whose form the Enter check could not use, or after the action limit is spent; and the second-signup check skips a page that sends a signed-in visitor away without a word. ([render-oss/breakmyapp#13](https://github.com/render-oss/breakmyapp/pull/13), 2026-11-15; those skips, now logged, merged; the quiet ones on main)
- **Failures on another origin dropped.** The detectors skipped every request outside the target's origin, so an app whose API is on another host, or on a hosted backend, could fail every call and the run would print "No confirmed bugs". A main-frame fetch or XHR to another origin now counts as the application's unless its host is on the vendor list, and its 5xx answers are findings. A failure with no status stays out there, since a 4xx without CORS headers looks the same. The vendor list is what decides it: an unlisted analytics host counts as the application's. ([render-oss/breakmyapp#15](https://github.com/render-oss/breakmyapp/pull/15), 2026-11-22, fixed)
- **A gate with nothing to compare.** Main squash-merges, so branch runs are never ancestors of later commits. The bench gate "usually printed 'gate: no earlier commit to compare with' and passed without checking anything". The fix resolves squash commits through `gh`. (2026-11-09, merged)

## Engine drift

Chromium, Firefox, and WebKit word errors differently, fire events at different times, and draw
their own UI over the page. A run, a replay, and an exported test must behave the same on all
three. Fix a difference in the code that drives the browser rather than in one test, and check the
change on every engine CI runs.

- **Error wording.** Firefox and WebKit network errors are mapped to `net::` codes. Tests that matched Chromium's TypeError wording failed on the other engines until they matched the error type instead. (2026-11-07 and 11-09, merged)
- **Late change handlers.** A Firefox `change`-handler exception arrived after capture had closed. The fix waits for capture to go quiet after a fill or select. (2026-11-09, merged)
- **Browser UI over the page.** Firefox's form-history popup covered "Create project" and swallowed the click in 22 of 100 runs. The fix turns `browser.formfill.enable` off in runs and exported tests. (2026-11-10, merged)
- **A browser test pinned to Chromium.** A new browser test called `chromium.launch()` directly, so the Firefox and WebKit CI jobs ran it in Chromium again. It now launches `browserType(TEST_BROWSER)`. ([render-oss/breakmyapp#13](https://github.com/render-oss/breakmyapp/pull/13), 2026-11-15, merged)
- **A lost form submission.** In WebKit, a deferred form submission was lost when an exported test's `goto` ran. That failed a required check in 2 of 3 runs. The fix added a wait for the page's own navigations before each visit, on top of a retry helper added three days earlier for the same family of failures. ([render-oss/breakmyapp#5](https://github.com/render-oss/breakmyapp/pull/5), 2026-11-13, merged)

## Provider drift

The Anthropic and OpenAI adapters should give the agent the same job and the same limits. A
default tuned on one provider's runs can break the other. Put any real difference in the adapter,
and say why it's there.

- **Step defaults.** After a 40-step OpenAI run failed the cost gate, the defaults split: Anthropic 60 steps, OpenAI 30. The two adapters also cache differently. (2026-11-09, merged)
- **A shared default that broke one provider's gate.** OpenAI went back to 60 steps, and two later pull requests each report the OpenAI pass failing the cost gate because of it: the cost per confirmed finding came out above the gate's limit. (2026-11-10, not fixed in those pull requests)

## Arbitrary waits

An arbitrary wait is a sleep, quiet window, retry count, or timeout picked to make a race or
slowness go away. Each one slows every run on every application, and the race comes back later.
Find the event the code is waiting for. If a bound is still needed, say what sets it.

- **A retry for an unknown cause.** `visit` waited for 0.5 s of quiet and retried twice. After a 30-second WebKit timeout whose "cause is not known", the inner wait was capped at 5 s. All three are still on main. (2026-11-10; [render-oss/breakmyapp#5](https://github.com/render-oss/breakmyapp/pull/5) later found the real race and added another wait, of up to 10 s, before each `goto`)
- **A wait after every action.** A first version waited after every action, which moved the capture window and broke the `/late` test. It was narrowed to fill and select. (2026-11-09, merged)
- **Raised limits.** The duplicate-signup check waits up to 6 s for a slow answer, and a test hook's limit went from 120 s to 4 minutes because "a setup that crawls a whole fixture grows with every check the crawler gains" ([render-oss/breakmyapp#8](https://github.com/render-oss/breakmyapp/pull/8), 2026-11-14). CI job limits went from 20 to 30 minutes when the suite outgrew them (2026-11-09). Both merged.

## Action budget

A run has a fixed action limit. A check that acts on every page spends it, and the pages and passes
at the end of the crawl get cut. The user never sees findings from them. Say how many actions a new
check spends on a typical application, and where the run stops now.

- **Key presses on every page.** Pressing shortcut keys on every page spent 26 of the 150 actions, so the crawl never reached `/account`. ([render-oss/breakmyapp#7](https://github.com/render-oss/breakmyapp/pull/7), 2026-11-13, fixed in the same pull request)
- **Checks on every project and signup page.** The new checks spent the limit on every project and signup page, and the crawl stopped reaching `/settings` and `/account`. They now run once per route pattern. ([render-oss/breakmyapp#8](https://github.com/render-oss/breakmyapp/pull/8), 2026-11-14, fixed in the same pull request)
- **A blocked form on every page.** Once writes were blocked at the request, the sign-in and signup dialogs in the header of the Codex-built benchmark app were opened, filled, and blocked again on every page. A run without `--allow-writes` spent all 100 actions and the mobile pass got none. A form whose submit was blocked is now tried once per run, in both passes, and the same run takes 91 actions. ([render-oss/breakmyapp#15](https://github.com/render-oss/breakmyapp/pull/15), 2026-11-22, fixed before merging)
- **The mobile pass cut.** New state checks took both benchmark runs to the 150-action cap, and the cut fell on the last page of the mobile pass. (2026-11-10, merged)

## Scope and safety (always reviewed)

A run must not change anything the user wouldn't, leave the authorized origin, or find a way around
the action policy. Every way of acting goes through the same policy: a link, a button, a key, a
replay, an exported test. The policy judges what the element is when the action runs.

- **Links around the button policy.** Any in-scope link was followed, so a plain link got around the button policy. The fix refuses delete links, requires `writeOrigins` for remote writes, and only deletes records the run made. (2026-11-08, merged)
- **Logging out.** The agent accepted "Log out of Bugbench?" and killed the session for every later replay. Then the crawler clicked Log out on a benchmark application with `--allow-writes`. Logout is now always refused. (2026-11-09, merged)
- **Writes after a dismissed dialog.** The crawler dismissed confirms, but a buggy build archived three projects per run anyway. State-changing requests after a dismissal are now held back. (2026-11-10, merged)
- **A delete through a link dressed as a button.** The delete pass and the agent's delete proved ownership from a control's own address, so `<a href="/tasks/17/delete" role="button">` or a button inside a link was clicked on a record the run made, though delete links are never followed. Any control inside `a[href]` is now refused. (initial commit and #8; [render-oss/breakmyapp#13](https://github.com/render-oss/breakmyapp/pull/13), 2026-11-15, fixed)
- **A replay that clicks something else.** The owned-delete locator carried the control's role and name, so a replay that no longer found it clicked the first button with that name, with the confirm accepted. Removing the name made a control on the record's own page match by its place alone, so a layout change could put Log out there. The selector now names the control as well as its place, and clicks nothing when either changed. Removing the name is what opened the second hole. ([render-oss/breakmyapp#13](https://github.com/render-oss/breakmyapp/pull/13), 2026-11-15, fixed)
- **A policy that read the old name.** `checkClick` judged the listed name. A ref listed as "Mark as done" whose selector now found "Delete" would have passed. (2026-11-10, merged)
- **A write gate that read the markup.** Without `--allow-writes`, a form counted as safe to submit when its `method` attribute was not `post`, and a missing attribute reads as GET, which is what most React forms have. Only a hover, key, scroll, drag, or upload had its writes blocked, and only to the target's origin. On a probe app with its API on a second origin, a crawl without `--allow-writes` sent four POSTs and logged one in `writes.json`. Every fixture form had `method="post"`, so no test saw it. The first fix blocked writes only while an action ran, so a change handler's or a debounced autosave's write after a fill or a select still got through, on every engine in review. The second blocked every write the context sends, at the request itself, except while a page loads, but the load window opened as the load began, so the old page's save on pagehide went through; in Firefox it went through even with the window opened at the new document's commit, which Firefox reports first. The fix leaves the old page for about:blank, with writes blocked, before each load. Chromium still sends a keepalive request or a beacon from an unloading page past the route, and the README says so. ([render-oss/breakmyapp#15](https://github.com/render-oss/breakmyapp/pull/15), 2026-11-22, fixed)

## Hand-rolling

Hand-rolling is reimplementing what Playwright, axe-core, Vitest, or another dependency already
does. Our copy drifts from theirs and misses their fixes. If the library falls short, say how, and
keep our code as small as the gap.

- **Visible text.** A custom visible-text reader collapses white space "as Playwright's `toHaveText` does". (2026-11-08, merged)
- **Link lookup.** Link lookup moved from Playwright's role-and-name match to the recorded text, because the accessible names differed in white space. (2026-11-10, merged)

## Duplication

The same rule lives in two places that can drift apart, such as the replay and the exported test,
the crawler and the agent, or the code and the benchmark's records. One place should own it, and
the other should use it.

- **Replay rules copied into exported tests.** The exported Playwright test carries the replay's id-mapping rules as generated code. It still clicks by selector first, because reading the name "needs the list's logic in the generated code". (2026-11-10, on main)
- **The same probe date twice.** `"2026-02-30"` is defined in `src/agent/edgecases.ts` and again as `IMPOSSIBLE_DATE` in `src/explorer/contentchecks.ts`. ([render-oss/breakmyapp#7](https://github.com/render-oss/breakmyapp/pull/7), 2026-11-13; [render-oss/breakmyapp#16](https://github.com/render-oss/breakmyapp/pull/16) keeps one `IMPOSSIBLE_DATE` in `src/explorer/forms.ts`, which the agent's `feb_30` edge case types.)

## Config-matrix expansion

Every flag, environment variable, and mode adds to what a user has to understand and what the tests
have to cover, and none has ever been removed. The spec promises zero configuration. Prefer one
default that's right for everyone, or behavior the run can work out for itself. When a flag really
is the answer, say what each combination does and how it's tested.

- **Flags added in one week.** `--browser`, `--setup`, `--teardown`, `--allow-deletes`, `writeOrigins`, `--ai-model`, `--ai-review-model`, `--unlimited`, `--baseline`, `new-*` values for `fail-on`, and a per-provider step default (now 60 for both). (2026-11-07 to 11-12, all on main)
- **Headless fixes.** `--headless`, `--agent-timeout`, `--restart`, `--remote`, `--url` and `--auth` for `fix`, and an agent remembered in `~/.cache/breakmyapp/agents.json`. ([render-oss/breakmyapp#9](https://github.com/render-oss/breakmyapp/pull/9), 2026-11-14, merged)

## Overclaiming

Output reads as clean or complete when coverage or confirmation is missing. That output can be a
score, a badge, a summary line, a benchmark table, a pull request, or the changelog. A clean run
counts as a result only when it says what it covered and what it couldn't confirm. A check that was
off, or found nothing to test, did not run: say so, and why, rather than count its silence as
clean.

- **"No confirmed bugs" at 100/100.** A run with a real but unconfirmed bug reported a clean score. The fix shows suspected findings beside the score and on the badge. (2026-11-10, merged)
- **"Found nothing" from checks that never ran.** The 0.5.0 changelog said the new crawler checks found nothing on the two AI-built apps. Review after review found another check that had not run there: the delete check was off (no `--allow-deletes`), both apps take dates with a date picker, neither has a file field, and one app sends a signed-in visitor away from its signup page. The changelog now says which checks ran. ([render-oss/breakmyapp#13](https://github.com/render-oss/breakmyapp/pull/13), 2026-11-15, fixed before merging)
- **Results that would read as clean.** The first builder-app results were left out of a pull request because they would read as clean reports: the crawler never reached the core flows, and nobody knew whether those applications had other kinds of bugs. (2026-11-09, caught before committing)

## Benchmark records

The benchmark's history, labels, and saved results back every recall and precision number a pull
request reports. If they're edited by hand, lost, or never reviewed, nobody can reproduce those
numbers. Change them only through the bench tooling, keep the raw results each label is based on,
and get a maintainer to sign off on new ground-truth labels. A recall or precision number in a pull
request or the changelog names the committed history line it comes from. A local results cache or
a CI artifact can back it up, but neither is the record: one stays on one machine, and GitHub
deletes the other after 90 days.

- **Labels applied without raw findings.** The baseline runs' raw findings were deleted along with a temporary worktree, so a relabel was written into six history entries directly. (2026-11-09, merged)
- **Hand-edited history.** Several lines of the bench history on main had been edited by hand, and an earlier failure "can't be checked now". Saved results moved to `~/.cache`. (2026-11-09, merged)
- **Agent-set ground truth.** A review noted that 11 ground-truth labels the agent had set "require human sign-off". That pull request and two later ones that set labels asked a person to check them. (2026-11-08, merged)
- **Numbers nobody committed.** In the 0.5.0 changelog's "18 to 24", the 18 is a committed history line (`976eb52`, 2026-11-10), but the 24 came from an `npm run bench --no-history` run on a tree with uncommitted changes, saved only in one person's local results cache. Its "26 of 30" came from the nightly run on `93a56ac`, whose history line is only in that run's artifact, which GitHub deletes on 2027-02-13. Neither the 24 nor the 26 is in the committed history. ([render-oss/breakmyapp#13](https://github.com/render-oss/breakmyapp/pull/13), 2026-11-15, fixed: the nightly benchmark now records its history lines on main through a pull request, and the nightly lines since 2026-11-13 were backfilled from their artifacts, including the 26 of 30 on `93a56ac`. The local run behind the 24 was never committed and stays unrecorded.)
- **Labels pushed after a merge.** `symptomOf` labels for three findings were pushed to a pull request's branch after it had merged, so main never had them, and another pull request had to add them. (2026-11-09, fixed)
