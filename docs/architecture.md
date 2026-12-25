# Architecture

One npm package, TypeScript, Node 22, Playwright. No services, no database.

## A run, start to finish

```
cli/test
  └─ core/scope        validate the target, decide local vs remote, authorization
  └─ core/run          launch the browser (Chromium, Firefox, or WebKit, installed on first use), create the Recorder
       ├─ explorer/explore      breadth-first discovery and interaction (desktop)
       │     ├─ explorer/discover   links, buttons, forms, selects with semantic locators
       │     ├─ explorer/forms      synthetic input variants
       │     ├─ explorer/statechecks  what the app keeps: a reload after a save, Enter, a drag
       │     └─ detectors/*         console, network, navigation, form, a11y
       ├─ explorer/mobile       revisit a subset at 390×844: responsive checks, a11y
       ├─ explorer/deletes      with --allow-deletes: delete only records this run created (in writes.json or a run-tagged row it just added)
       ├─ agent/loop            optional: the standalone planning loop
       └─ core/recorder         for every candidate:
             ├─ findings/dedup        one finding per signature
             ├─ findings/reproduce    replay the steps in a fresh context, verify
             ├─ findings/assertion    the saved check: live verifier, `verify`, and test code
             ├─ findings/redact       strip secrets
             ├─ report/*              findings.json, index.html, tests/, written incrementally
             └─ fix/*                 fixes/<id>.md briefs, prompts, deep links, source hints
```

## The pieces

**Candidate → Finding.** Detectors return `Candidate` objects: a title, severity,
category, the `BrowserAction[]` that led there, evidence, and a `signature`.
The `Recorder` owns the rest. It deduplicates by signature, replays the steps
in a fresh browser context, and runs a verifier. The deterministic verifier
reruns the detectors and looks for the same signature. Responsive findings
rerun the responsive scan. An agent hypothesis is confirmed only by the checks
the agent stated, all of which must hold. When they do not confirm it, the
first new failure the detectors find in its replay goes to `record`, to be a
finding of its own with its own title, check, and replay; it never confirms
the hypothesis. A hypothesis with no stated check is attached to that
failure's finding, and one that describes a failure the run already holds is
attached to that one. Right before the
last step, the replay runs the stated checks once more as a control: when they
already hold there, the last step did not cause the bug, so they confirm
nothing. Steps with a single action skip the control. A finding is `confirmed` only when the verifier
succeeds; otherwise it is `suspected`, never scored, and marked as such.

**Replays behind the run's own signup.** `findings/identity` holds the rules.
An application accepts an email address once, so the step that typed an
address the application then accepted is marked `unique`, and every replay
types an address of its own there: the confirming replay, `verify`, and the
exported test. `reproduce` tries, in order: the steps in a fresh context; for
a detector's candidate found signed in, the run's signup steps and then the
steps, in a fresh context; the steps with the cookies and local storage of
the context that saw the failure. The second is not used for an agent's
stated check, which could hold in a new, empty account for another reason. A
finding confirmed by the third saves the state file and the address where the
steps end without it, so a later replay can tell a lost session from a fix.
A detector's candidate has two step sequences, the steps since the last
navigation and all of them (`reproductionSequences`). The `Recorder` tries
both without the cookies before it tries either with them: the short one may
start at the address of a record that only the run's account can open, while
all the steps create a record of their own. The long replay runs only when
the short one did not show the failure.

**Records at another number.** `findings/records` holds the rules. The
application numbers the records it creates, so the project a replay creates in
a new account or a reset database is not `/projects/4` again. The agent
records how it came to the address of a record: `via` on a `navigate` step is
the link on the page before it that pointed there, by its text, and `lands` on
any other step is the address the step ended on. The crawler does the same for
the page of a record that one of its forms created (`Arrival` in
`explorer/explore`): the steps on that page start with the fills and the submit
that created the record, then the submit's `lands`, or a load of the page with
the form and the `via` link to the record. The step player (`browser/actions`)
opens the address the `via` link has in the replay when no visible link has
the recorded one, and tells the replay's `RecordAddresses` where each such
step ended. From then on the steps and the checks use the replay's number, and
what the replay saw goes to the detectors in the run's numbers. A verifier
must therefore ask for a check (`values.fresh`) when it holds it, not before
the steps run. The exported test carries the same rules as code; the unit test
of `records` runs that code against the same cases.

**The saved check.** A verifier returns the check that showed the bug, and the
finding saves it as `assertion`. `findings/assertion` defines each kind once
and gives it three uses: the live verifier, `breakmyapp verify`, and the code
of the exported test. Keep the three in step, so a fix that passes `verify`
also passes the test. Kinds: visible text, the address, a page error, a
request's status, a layout check, an element's state, the number of elements
the last step adds (counted right before it, in all three uses), a field's
value, a console error, and `all`, which combines them.

**Signatures.** `category:route:context:normalizedMessage`. Route patterns
replace numeric and UUID segments with `:id`, so the same bug on `/projects/1`
and `/projects/2` is one finding. Site-wide defects, such as a navigation menu
that does not open, use a signature without the route.

**Steps and locators.** Every finding carries its steps with semantic locators:
role and name, a label, or a CSS path when names are ambiguous. The same steps
drive reproduction, `breakmyapp replay`, and the exported Playwright test.

**The agent and the crawler share everything.** The agent session wraps the
same browser, the same detectors, and the same recorder. The crawler produces
a map first; the agent starts from it. Deterministic failures the agent triggers
are recorded exactly like crawler findings. `propose_bug` only records a
hypothesis; `request_reproduction` is the only path to a confirmed finding.
A hypothesis whose replay shows only a failure the recorder already holds,
and that names it, is that finding seen again: the recorder adds it as an
occurrence, and confirms the finding if it was suspected (`Recorder.holder`,
the `belongsTo` option of `recordWith`).

**The policy gate** sits between any driver and the browser: exact-origin
navigation, label-based blocking (`priority.ts`) of payment/transfer/refund,
sign-out/sign-off, and `delete`/`remove`/`destroy`/`trash` clicks (with
`--allow-deletes` permitting single-record delete controls only on non-financial
records the run created, either listed in `writes.json` or in a row the run just
added with its run tag), state-changing submits only with `--allow-writes` (and
`writeOrigins` for remote origins and remote APIs), synthetic values only, and
an action budget. The MCP server and the standalone loop both go through it.

**Blocked writes.** Without `--allow-writes`, every context the session opens
has a route that aborts every POST, PUT, PATCH, and DELETE, to any origin
(`SessionContext.blockWrites`), so the gate does not have to guess which click
saves. A GraphQL POST whose operations are all queries goes through
(`isGraphQLRead` in `src/core/graphql.ts`, which the write ledger also uses). The capture lists them as `blockedWrites`, and a capture with any tests
nothing: `detect` returns no candidate for it, the crawler runs none of the
checks on what the action did and tries no control of a page whose load sent
one, the agent treats every action on such a page as blocked, and both tell
`Coverage.blocked`, which counts it for
`summary.notTested`, and a replay whose capture has one confirms nothing. A
blocked write stays in the capture across `resetCapture` until a flush, so a
late one counts against the next action rather than vanishing.

**Reporting consumes typed artifacts.** `src/report` reads `FindingsFile` and
never imports Playwright directly (`cards.ts` uses `browser/engines` to render PNGs).

## Budgets and interruption

The recorder owns the deadline and the abort signal. The explorer checks them
before every page, action, and form fill. `findings.json` and `index.html` are
rewritten after every finding, so a Ctrl-C or a timeout leaves a complete
report with everything found so far.

## Testing

Unit tests for the pure parts: scope, detectors, scoring, redaction, dedup,
schemas, policy, badge, cards, the Action scripts. Browser tests against
`fixtures/broken`, which must yield every known defect once, and
`fixtures/healthy`, which must yield nothing. Agent tests use a scripted
provider; the MCP test uses a scripted client. No test uses a network service.
