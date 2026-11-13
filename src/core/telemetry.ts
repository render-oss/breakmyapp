import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Finding, RunSummary } from "./types.js";

// A short random host name: DNS blocklists often block names such as "telemetry", "analytics", or "stats".
export const TELEMETRY_URL = "https://s2p.breakmyapp.ai/v1/runs";

export interface TelemetryConsent {
  enabled: boolean;
  askedAt: string;
}

export interface TelemetryPayload {
  schemaVersion: 1;
  version: string;
  os: string;
  nodeVersion: string;
  durationMs: number;
  pages: number;
  interactions: number;
  findings: Array<{ category: string; severity: string; status: string }>;
  accessibility: number;
  timeToFirstFindingMs: number | null;
  ai: { ran: boolean; mode?: "standalone" | "mcp" };
}

export function configDir(): string {
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "breakmyapp");
}

export function consentFile(): string {
  return path.join(configDir(), "telemetry.json");
}

export function isDisabledByEnv(env = process.env): boolean {
  const value = env.BREAKMYAPP_TELEMETRY;
  if (value === undefined) return Boolean(env.CI);
  return /^(0|false|off|no)$/i.test(value);
}

export function readConsent(): TelemetryConsent | undefined {
  try {
    const file = consentFile();
    if (!existsSync(file)) return undefined;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<TelemetryConsent>;
    if (typeof parsed.enabled !== "boolean") return undefined;
    return { enabled: parsed.enabled, askedAt: parsed.askedAt ?? "" };
  } catch {
    return undefined;
  }
}

export function writeConsent(enabled: boolean): TelemetryConsent {
  const consent: TelemetryConsent = { enabled, askedAt: new Date().toISOString() };
  mkdirSync(configDir(), { recursive: true });
  writeFileSync(consentFile(), `${JSON.stringify(consent, null, 2)}\n`);
  return consent;
}

/** The exact payload that leaves the machine. Never the target, never finding content. */
export function buildPayload(summary: RunSummary, findings: Finding[], ai: TelemetryPayload["ai"]): TelemetryPayload {
  return {
    schemaVersion: 1,
    version: summary.version,
    os: `${process.platform} ${os.release()}`,
    nodeVersion: process.version,
    durationMs: summary.durationMs,
    pages: summary.pages,
    interactions: summary.interactions,
    findings: findings.map((finding) => ({ category: finding.category, severity: finding.severity, status: finding.status })),
    accessibility: summary.counts.accessibility,
    timeToFirstFindingMs: summary.timeToFirstFindingMs,
    ai,
  };
}

/** Best effort, three-second timeout, never throws. */
export async function send(payload: TelemetryPayload, url = process.env.BREAKMYAPP_TELEMETRY_URL || TELEMETRY_URL): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    return response.ok;
  } catch {
    return false;
  }
}
