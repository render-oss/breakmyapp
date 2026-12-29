import net from "node:net";
import type { Candidate } from "./types.js";

/** Browser errors that mean no connection to the server was made, whatever address was asked for. */
export const CONNECTION_ERROR = /ERR_(CONNECTION_(REFUSED|RESET|CLOSED|FAILED|TIMED_OUT)|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|EMPTY_RESPONSE|INTERNET_DISCONNECTED)/;

/** True for a browser error that says the server could not be reached at all. */
export function isConnectionError(error: string | undefined): boolean {
  return error !== undefined && CONNECTION_ERROR.test(error);
}

/** The connection error a failed page load or request reports, such as net::ERR_CONNECTION_REFUSED. */
export function connectionError(candidate: Pick<Candidate, "assertion">): string | undefined {
  const assertion = candidate.assertion;
  return assertion?.kind === "http_status" && isConnectionError(assertion.value) ? assertion.value : undefined;
}

function connects(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const finish = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

/**
 * True when the origin accepts a connection. It tries a few times over a few seconds, so a dev
 * server that restarts after a file change does not count as an outage.
 */
export async function originAnswers(origin: string, attempts = 4, waitMs = 1000, timeoutMs = 2000): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return true;
  }
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    if (await connects(host, port, timeoutMs)) return true;
  }
  return false;
}

/**
 * Checks whether `url` accepts an HTTP request. Returns `undefined` when reachable, or the failure
 * code or message when the target cannot be reached.
 */
export async function reachable(url: string, timeoutMs = 10_000): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetch(url, { method: "GET", redirect: "manual", signal: controller.signal });
    return undefined;
  } catch (error) {
    return (error as { cause?: { code?: string } }).cause?.code ?? (error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
  }
}
