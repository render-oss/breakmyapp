# Telemetry

Telemetry is off by default. After the first run finishes and the report path
has printed, the CLI asks once:

```
Send anonymous usage stats to help improve BreakMyApp? Never the URL or the findings; the exact payload is documented. (y/N)
```

The answer is stored in `~/.config/breakmyapp/telemetry.json` and the question
is never asked again. In CI, or when stdin is not a terminal, nothing is asked
and nothing is sent.

Disable it any time, including in CI:

```bash
BREAKMYAPP_TELEMETRY=0
```

`CI=true` disables it too.

## The exact payload

One POST per completed run to `https://s2p.breakmyapp.ai/v1/runs`, with a
three-second timeout. A failure is silent and never affects the run.

```json
{
  "schemaVersion": 1,
  "version": "0.6.10",
  "os": "darwin 25.2.0",
  "nodeVersion": "v22.23.3",
  "durationMs": 47210,
  "pages": 10,
  "interactions": 30,
  "findings": [
    { "category": "http-failure", "severity": "high", "status": "confirmed" },
    { "category": "form", "severity": "medium", "status": "confirmed" }
  ],
  "accessibility": 2,
  "timeToFirstFindingMs": 4120,
  "ai": { "ran": false }
}
```

Never included: the target URL, page content, finding titles or evidence,
screenshots, file paths, environment variables, user or machine identifiers.
There is no cookie and no ID that links two runs.

## What the server keeps

The endpoint is `telemetry/server.mjs`, deployed on Render from `render.yaml`.
It checks each POST against the payload above and refuses one with any other
field, a field of the wrong type, or a body over 64 KB. A payload that passes
is stored as one row in Postgres with the day it arrived. The row has no IP
address, no request headers, and no time of day. The database accepts
connections only from Render's private network.

Render's request logs for the service can record the client IP address, as
logs for any web service do. The endpoint does not copy it anywhere.

`BREAKMYAPP_TELEMETRY_URL` overrides the endpoint for self-hosted collection.
Run `telemetry/server.mjs` with `DATABASE_URL` set to collect your own.
The payload builder is `src/core/telemetry.ts`; the test suite checks that it
contains only the fields above.
