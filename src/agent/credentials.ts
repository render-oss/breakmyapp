import Anthropic from "@anthropic-ai/sdk";
import { oidcFederationProvider } from "@anthropic-ai/sdk/lib/credentials/oidc-federation";
import OpenAI from "openai";

/**
 * Keyless credentials for the agent: workload identity federation from a GitHub Actions OIDC token.
 *
 * A job with `id-token: write` can mint a short-lived JWT for any audience at
 * ACTIONS_ID_TOKEN_REQUEST_URL. Both SDKs exchange such a JWT for their own short-lived access token
 * and exchange again before it expires. The JWT lives about five minutes and each one may be
 * exchanged only once, so the clients get a callback that mints a fresh JWT for every exchange
 * instead of a token file that would go stale. That keeps a run longer than one access token working.
 */

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export const ANTHROPIC_AUDIENCE = "https://api.anthropic.com";
export const OPENAI_AUDIENCE = "https://api.openai.com/v1";

/** Whether this process runs in a GitHub Actions job that may request an OIDC token. */
export function githubOidcAvailable(env: Env = process.env): boolean {
  return Boolean(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
}

/** Mints a fresh GitHub Actions OIDC token for the audience. The token never appears in an error. */
export async function githubOidcToken(audience: string, env: Env = process.env, fetchImpl: Fetch = fetch): Promise<string> {
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) throw new Error("No GitHub Actions OIDC token: the job needs `permissions: id-token: write`.");
  const url = new URL(requestUrl);
  url.searchParams.set("audience", audience);
  const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${requestToken}` }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`GitHub refused the OIDC token request (${response.status} ${response.statusText}).`);
  const body = (await response.json()) as { value?: unknown };
  if (typeof body.value !== "string" || !body.value) throw new Error("GitHub's OIDC token response had no token.");
  return body.value;
}

type AnthropicFederation = { federationRuleId: string; organizationId: string; serviceAccountId?: string; workspaceId?: string; audience: string };

/**
 * The Anthropic federation settings to use with a GitHub OIDC token, or undefined when an API key
 * or token is set, the federation IDs are missing, or the SDK can read an identity token itself.
 */
export function anthropicGithubFederation(env: Env = process.env): AnthropicFederation | undefined {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return undefined;
  // With an identity token file or value, the SDK's own environment resolution does the federation.
  if (env.ANTHROPIC_IDENTITY_TOKEN_FILE || env.ANTHROPIC_IDENTITY_TOKEN) return undefined;
  const federationRuleId = env.ANTHROPIC_FEDERATION_RULE_ID;
  const organizationId = env.ANTHROPIC_ORGANIZATION_ID;
  if (!federationRuleId || !organizationId || !githubOidcAvailable(env)) return undefined;
  return {
    federationRuleId,
    organizationId,
    serviceAccountId: env.ANTHROPIC_SERVICE_ACCOUNT_ID || undefined,
    workspaceId: env.ANTHROPIC_WORKSPACE_ID || undefined,
    audience: env.ANTHROPIC_WIF_AUDIENCE || ANTHROPIC_AUDIENCE,
  };
}

type OpenAIFederation = { identityProviderId: string; serviceAccountId: string; audience: string };

/** The OpenAI workload identity settings to use with a GitHub OIDC token, or undefined. */
export function openaiGithubFederation(env: Env = process.env): OpenAIFederation | undefined {
  if (env.OPENAI_API_KEY) return undefined;
  const identityProviderId = env.OPENAI_IDENTITY_PROVIDER_ID;
  const serviceAccountId = env.OPENAI_SERVICE_ACCOUNT_ID;
  if (!identityProviderId || !serviceAccountId || !githubOidcAvailable(env)) return undefined;
  return { identityProviderId, serviceAccountId, audience: env.OPENAI_WIF_AUDIENCE || OPENAI_AUDIENCE };
}

/** Whether the environment holds an Anthropic credential: a key, a token, or federation settings. */
export function hasAnthropicCredentials(env: Env = process.env): boolean {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return true;
  if (!env.ANTHROPIC_FEDERATION_RULE_ID || !env.ANTHROPIC_ORGANIZATION_ID) return false;
  return Boolean(env.ANTHROPIC_IDENTITY_TOKEN_FILE || env.ANTHROPIC_IDENTITY_TOKEN || githubOidcAvailable(env));
}

/** Whether the environment holds an OpenAI credential: a key or federation settings. */
export function hasOpenAICredentials(env: Env = process.env): boolean {
  return Boolean(env.OPENAI_API_KEY || openaiGithubFederation(env));
}

/**
 * An Anthropic client. Without federation settings for GitHub Actions, the SDK resolves
 * ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, its own federation variables, or an `ant auth login` profile.
 */
export function anthropicClient(env: Env = process.env): Anthropic {
  const federation = anthropicGithubFederation(env);
  if (!federation) return new Anthropic();
  return new Anthropic({
    // The SDK caches the access token and exchanges a fresh GitHub token two minutes before it expires.
    credentials: oidcFederationProvider({
      identityTokenProvider: () => githubOidcToken(federation.audience, env),
      federationRuleId: federation.federationRuleId,
      organizationId: federation.organizationId,
      serviceAccountId: federation.serviceAccountId,
      workspaceId: federation.workspaceId,
      baseURL: env.ANTHROPIC_BASE_URL || "https://api.anthropic.com",
      fetch,
    }),
  });
}

/** An OpenAI client. Without federation settings for GitHub Actions, the SDK reads OPENAI_API_KEY. */
export function openaiClient(env: Env = process.env): OpenAI {
  const federation = openaiGithubFederation(env);
  if (!federation) return new OpenAI();
  return new OpenAI({
    // The SDK exchanges a fresh GitHub token before each access token expires.
    workloadIdentity: {
      identityProviderId: federation.identityProviderId,
      serviceAccountId: federation.serviceAccountId,
      provider: { tokenType: "jwt", getToken: () => githubOidcToken(federation.audience, env) },
    },
  });
}
