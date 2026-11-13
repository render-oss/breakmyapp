# Security policy

## Scope

BreakMyApp runs on your machine against an application you name. It opens a
browser, interacts with the application, and writes reports to a local
directory. It is not a security scanner and does not test for vulnerabilities.

What it protects:

- **Scope.** Only the exact origin you pass is tested. External links, embedded
  content, and redirects to other origins are not followed. Private-network
  addresses other than localhost are refused.
- **Authorization.** Remote origins require a confirmation, or `--yes` in CI.
- **Actions.** Destructive and financial controls are never clicked. State-changing
  forms are submitted only with `--allow-writes`, with synthetic data.
- **Data.** Reports stay local. Authorization headers, cookies, bearer tokens, URL
  credentials, and secret-bearing query parameters are redacted before anything
  is written or sent to a model. Telemetry is opt-in and never includes the target
  URL or finding content.
- **Models.** In AI modes the model receives redacted, structured page summaries
  and can act only through the toolbox. It cannot run JavaScript or shell
  commands, leave the origin, or exceed the action budget.

## Reporting a vulnerability

If you find a way to make BreakMyApp leave its origin, bypass the action policy,
leak data it should redact, or execute code it should not, email
**security@breakmyapp.ai**. Do not open a public issue.

Include the version, the command, and steps to reproduce. You will get a reply
within three working days and a fix or a mitigation plan within fourteen days
for confirmed reports. Credit is given in the release notes unless you prefer
otherwise.

## Supported versions

The latest minor release receives fixes.
