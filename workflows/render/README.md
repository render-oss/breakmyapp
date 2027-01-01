# BreakMyApp on Render Workflows

Durable multi-browser QA for [Render Preview Environments](https://render.com/docs/preview-environments) and staging URLs, built with [Render Workflows](https://render.com/docs/workflows) and [Render Sandboxes](https://render.com/docs/sandboxes).

## What it does

`qaPreviewFlow` runs four durable stages:

1. **Wait for preview readiness (`ctx.step` + `ctx.sleep`):** Polls the preview URL (and an optional deploy header) until it responds with HTTP 2xx/3xx, calling `ctx.sleep` between probes so long waits can suspend without holding an active container (short sleeps may finish within the same attempt).
2. **Parallel multi-browser fan-out (`ctx.invoke`):** Launches `runBrowserPass` concurrently for `chromium`, `firefox`, and `webkit`. Each task runs `breakmyapp test <url> --browser <engine> --sandbox render --yes` in its own isolated Firecracker sandbox with `maxRetries: 1` (one automatic retry on task failure).
3. **Cross-browser aggregation:** Merges confirmed and suspected findings by signature while preserving confirming-browser evidence and separate confirmed vs suspected browser attribution, making single-engine bugs (such as WebKit-only or Firefox-only failures) easy to spot. Preserves incomplete-coverage metadata (`notTested`, `stoppedEarly`, `agentError`, `unreadRequests`, `rateLimitedRequests`).
4. **Optional GitHub PR comment:** When `githubRepo`, `prNumber`, and `GITHUB_TOKEN` are set, paginates existing PR comments and creates or updates a single `<!-- breakmyapp-workflow-report -->` comment.

## Deploy on Render

1. Deploy from the Render Dashboard (**New > Blueprint**), setting the Blueprint file path explicitly to **`workflows/render/render.yaml`** (the repository root has its own `render.yaml` for `breakmyapp.ai`), or create a **Node** workflow service with:
   - **Root Directory:** `workflows/render`
   - **Build Command:** `npm ci && npm run build`
   - **Start Command:** `npm start`
2. Set the service environment variables:
   - `RENDER_API_KEY` (required when `sandbox: "render"`): Render API key with Sandbox lifecycle, snapshot, execution, and file-transfer permissions.
   - `RENDER_WORKSPACE_ID` (required when `sandbox: "render"`): Workspace ID (`tea-...`).
   - `GITHUB_TOKEN` (optional): Token with `pull-requests: write` to post PR comments.
   - `BREAKMYAPP_VERSION` (optional): Pin a specific `breakmyapp` npm version (for example `0.6.10`) for the `npx --yes breakmyapp` invocation used on deployed workflow services where the monorepo root `dist/` is not built.
   - `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` (optional): Enables AI exploration in addition to the deterministic crawler.

> Note: Render Workflows does not build preview copies of workflow services. Deploy `breakmyapp-qa` once in your workspace and trigger it for every preview URL. Do not pass URLs with embedded credentials or secret query parameters; Render retains workflow inputs and results, so `qaPreviewFlow` rejects secret-bearing URLs upfront.

## Trigger a run

### Render SDK (TypeScript)

```typescript
import { Render } from "@renderinc/sdk";

const render = new Render();
const finished = await render.workflows.runFlow(
  "breakmyapp-qa/qaPreviewFlow",
  [
    {
      url: "https://my-app-pr-42.onrender.com",
      browsers: ["chromium", "firefox", "webkit"],
      githubRepo: "owner/repo",
      prNumber: 42,
    },
  ],
  { idempotencyKey: "qa-pr-42-<commit-sha>" },
);

if (finished.status !== "succeeded") {
  throw new Error(`qaPreviewFlow ended with status ${finished.status}`);
}
console.log(finished.results);
```

### GitHub Actions

Trigger the workflow as soon as a pull request opens; Render Workflows waits durably while your Render Preview Environment builds:

```yaml
- name: Trigger BreakMyApp QA on Render Workflows
  env:
    RENDER_API_KEY: ${{ secrets.RENDER_API_KEY }}
  run: |
    curl --fail --silent --show-error -X POST https://api.render.com/v1/flow-runs \
      -H "Authorization: Bearer $RENDER_API_KEY" \
      -H "Content-Type: application/json" \
      -d "{\"flow\":\"breakmyapp-qa/qaPreviewFlow\",\"idempotencyKey\":\"qa-pr-${{ github.event.pull_request.number }}-${{ github.sha }}\",\"input\":[{\"url\":\"https://my-app-pr-${{ github.event.pull_request.number }}.onrender.com\",\"githubRepo\":\"${{ github.repository }}\",\"prNumber\":${{ github.event.pull_request.number }}}]}"
```

## Local development

Requires Render CLI `v2.46.0` or later (`render --version`).

```bash
# If running from a checkout of render-oss/breakmyapp, build the repo root first so the
# workflow uses the local CLI build instead of downloading breakmyapp from npm:
npm run build

cd workflows/render
npm ci && npm run build
render workflows dev -- npm start
```

In another terminal, trigger a local run against a live URL:

```bash
render workflows tasks runs start qaPreviewFlow -o json --local \
  --input='[{"url":"https://example.com","browsers":["chromium","webkit"],"maxPages":3,"maxActions":10,"ai":"none","sandbox":"render"}]'
```

Inspect status and output:

```bash
render workflows tasks runs show <run-id> -o json --local
```
