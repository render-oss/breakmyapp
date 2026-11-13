import { afterEach, describe, expect, it, vi } from "vitest";
import {
  anthropicClient,
  anthropicGithubFederation,
  githubOidcAvailable,
  githubOidcToken,
  hasAnthropicCredentials,
  hasOpenAICredentials,
  openaiClient,
  openaiGithubFederation,
} from "../../src/agent/credentials.js";
import { detectProvider } from "../../src/agent/registry.js";

const GITHUB = {
  ACTIONS_ID_TOKEN_REQUEST_URL: "https://pipelines.actions.example/idtoken?api-version=2.0",
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token",
};
const ANTHROPIC = { ANTHROPIC_FEDERATION_RULE_ID: "fdrl_1", ANTHROPIC_ORGANIZATION_ID: "org-1", ANTHROPIC_SERVICE_ACCOUNT_ID: "svac_1" };
const OPENAI = { OPENAI_IDENTITY_PROVIDER_ID: "idp_1", OPENAI_SERVICE_ACCOUNT_ID: "sa_1" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A fake GitHub OIDC endpoint that mints a new JWT per request and records the audiences asked for. */
function githubIssuer() {
  const audiences: string[] = [];
  const handle = (url: URL, init?: RequestInit): Response | undefined => {
    if (url.host !== "pipelines.actions.example") return undefined;
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer request-token");
    expect(url.searchParams.get("api-version")).toBe("2.0");
    audiences.push(url.searchParams.get("audience") ?? "");
    return json({ value: `github-jwt-${audiences.length}` });
  };
  return { audiences, handle };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GitHub OIDC token", () => {
  it("is available only with both request variables", () => {
    expect(githubOidcAvailable(GITHUB)).toBe(true);
    expect(githubOidcAvailable({ ACTIONS_ID_TOKEN_REQUEST_URL: GITHUB.ACTIONS_ID_TOKEN_REQUEST_URL })).toBe(false);
    expect(githubOidcAvailable({})).toBe(false);
  });

  it("requests the audience, encoded, with the request token", async () => {
    const issuer = githubIssuer();
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => issuer.handle(new URL(String(input)), init)!);
    await expect(githubOidcToken("https://api.openai.com/v1", GITHUB, fetchImpl as typeof fetch)).resolves.toBe("github-jwt-1");
    expect(issuer.audiences).toEqual(["https://api.openai.com/v1"]);
    expect(String(fetchImpl.mock.calls[0][0])).toContain("audience=https%3A%2F%2Fapi.openai.com%2Fv1");
  });

  it("fails without the request variables, on a refusal, and on an empty response, without echoing tokens", async () => {
    await expect(githubOidcToken("aud", {})).rejects.toThrow(/id-token: write/);
    const refused = vi.fn(async () => new Response("nope request-token", { status: 403, statusText: "Forbidden" }));
    const error = await githubOidcToken("aud", GITHUB, refused as typeof fetch).catch((caught: Error) => caught);
    expect(error.message).toMatch(/403 Forbidden/);
    expect(error.message).not.toContain("request-token");
    const empty = vi.fn(async () => json({}));
    await expect(githubOidcToken("aud", GITHUB, empty as typeof fetch)).rejects.toThrow(/no token/);
  });
});

describe("federation settings", () => {
  it("uses Anthropic federation in GitHub Actions when no key or identity token is set", () => {
    expect(anthropicGithubFederation({ ...GITHUB, ...ANTHROPIC })).toEqual({
      federationRuleId: "fdrl_1",
      organizationId: "org-1",
      serviceAccountId: "svac_1",
      workspaceId: undefined,
      audience: "https://api.anthropic.com",
    });
    expect(anthropicGithubFederation({ ...GITHUB, ...ANTHROPIC, ANTHROPIC_WORKSPACE_ID: "wrkspc_1", ANTHROPIC_WIF_AUDIENCE: "custom" })).toMatchObject({ workspaceId: "wrkspc_1", audience: "custom" });
    expect(anthropicGithubFederation({ ...GITHUB, ...ANTHROPIC, ANTHROPIC_API_KEY: "key" })).toBeUndefined();
    expect(anthropicGithubFederation({ ...GITHUB, ...ANTHROPIC, ANTHROPIC_AUTH_TOKEN: "token" })).toBeUndefined();
    expect(anthropicGithubFederation({ ...GITHUB, ...ANTHROPIC, ANTHROPIC_IDENTITY_TOKEN_FILE: "/tmp/jwt" })).toBeUndefined();
    expect(anthropicGithubFederation({ ...ANTHROPIC })).toBeUndefined();
    expect(anthropicGithubFederation({ ...GITHUB, ANTHROPIC_FEDERATION_RULE_ID: "fdrl_1" })).toBeUndefined();
  });

  it("uses OpenAI federation in GitHub Actions when no key is set", () => {
    expect(openaiGithubFederation({ ...GITHUB, ...OPENAI })).toEqual({ identityProviderId: "idp_1", serviceAccountId: "sa_1", audience: "https://api.openai.com/v1" });
    expect(openaiGithubFederation({ ...GITHUB, ...OPENAI, OPENAI_WIF_AUDIENCE: "custom" })?.audience).toBe("custom");
    expect(openaiGithubFederation({ ...GITHUB, ...OPENAI, OPENAI_API_KEY: "key" })).toBeUndefined();
    expect(openaiGithubFederation({ ...OPENAI })).toBeUndefined();
    expect(openaiGithubFederation({ ...GITHUB, OPENAI_IDENTITY_PROVIDER_ID: "idp_1" })).toBeUndefined();
  });

  it("counts keys and federation as credentials", () => {
    expect(hasAnthropicCredentials({ ANTHROPIC_API_KEY: "key" })).toBe(true);
    expect(hasAnthropicCredentials({ ANTHROPIC_AUTH_TOKEN: "token" })).toBe(true);
    expect(hasAnthropicCredentials({ ...GITHUB, ...ANTHROPIC })).toBe(true);
    expect(hasAnthropicCredentials({ ...ANTHROPIC, ANTHROPIC_IDENTITY_TOKEN_FILE: "/tmp/jwt" })).toBe(true);
    expect(hasAnthropicCredentials({ ...ANTHROPIC })).toBe(false);
    expect(hasAnthropicCredentials({ ...GITHUB })).toBe(false);
    expect(hasOpenAICredentials({ OPENAI_API_KEY: "key" })).toBe(true);
    expect(hasOpenAICredentials({ ...GITHUB, ...OPENAI })).toBe(true);
    expect(hasOpenAICredentials({ ...OPENAI })).toBe(false);
    expect(hasOpenAICredentials({ ...GITHUB })).toBe(false);
  });

  it("lets --ai auto pick a provider from federation settings", () => {
    for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_IDENTITY_TOKEN_FILE", "ANTHROPIC_FEDERATION_RULE_ID", "OPENAI_IDENTITY_PROVIDER_ID"]) vi.stubEnv(name, "");
    for (const [name, value] of Object.entries({ ...GITHUB, ...OPENAI })) vi.stubEnv(name, value);
    expect(detectProvider()).toBe("openai");
    for (const [name, value] of Object.entries(ANTHROPIC)) vi.stubEnv(name, value);
    expect(detectProvider()).toBe("anthropic");
  });
});

describe("federated clients", () => {
  it("Anthropic exchanges a fresh GitHub token for each access token", async () => {
    const issuer = githubIssuer();
    const exchanges: Record<string, unknown>[] = [];
    const bearers: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const fromGithub = issuer.handle(url, init);
        if (fromGithub) return fromGithub;
        if (url.pathname === "/v1/oauth/token") {
          exchanges.push(JSON.parse(String(init?.body)));
          // Expires within the SDK's mandatory refresh window, so the next request exchanges again.
          return json({ access_token: `sk-ant-oat01-${exchanges.length}`, expires_in: 10, token_type: "Bearer" });
        }
        bearers.push(new Headers(init?.headers).get("authorization") ?? "");
        return json({ data: [], has_more: false, first_id: null, last_id: null });
      }),
    );
    const client = anthropicClient({ ...GITHUB, ...ANTHROPIC });
    await client.models.list();
    await client.models.list();
    expect(issuer.audiences).toEqual(["https://api.anthropic.com", "https://api.anthropic.com"]);
    expect(exchanges.map((body) => body.assertion)).toEqual(["github-jwt-1", "github-jwt-2"]);
    expect(exchanges[0]).toMatchObject({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", federation_rule_id: "fdrl_1", organization_id: "org-1", service_account_id: "svac_1" });
    expect(bearers).toEqual(["Bearer sk-ant-oat01-1", "Bearer sk-ant-oat01-2"]);
  });

  it("OpenAI exchanges a GitHub token for its access token", async () => {
    const issuer = githubIssuer();
    const exchanges: Record<string, unknown>[] = [];
    const bearers: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const fromGithub = issuer.handle(url, init);
        if (fromGithub) return fromGithub;
        if (url.pathname === "/oauth/token") {
          const body = init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : JSON.parse(String(init?.body));
          exchanges.push(body);
          return json({ access_token: `oai-access-${exchanges.length}`, issued_token_type: "urn:ietf:params:oauth:token-type:access_token", token_type: "Bearer", expires_in: 3600 });
        }
        bearers.push(new Headers(init?.headers).get("authorization") ?? "");
        return json({ object: "list", data: [] });
      }),
    );
    const client = openaiClient({ ...GITHUB, ...OPENAI });
    await client.models.list();
    expect(issuer.audiences).toEqual(["https://api.openai.com/v1"]);
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]).toMatchObject({ subject_token: "github-jwt-1", identity_provider_id: "idp_1", service_account_id: "sa_1" });
    expect(bearers).toEqual(["Bearer oai-access-1"]);
  });
});
