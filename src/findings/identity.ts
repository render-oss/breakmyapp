import { isWriteMethod } from "../core/scope.js";
import type { Assertion, BrowserAction, Capture, NetworkEvent } from "../core/types.js";
import { isAppTraffic, thirdPartyVendor } from "../detectors/thirdparty.js";
import { mapStrings, RecordAddresses } from "./records.js";

/**
 * An application takes an email address once: a second signup with it is rejected. So a replay of
 * steps that registered an address cannot type the same one. The step that typed it is marked
 * `unique`, and every replay (the confirmation, `breakmyapp verify`, the exported test) types an
 * address of its own in its place, and the same one wherever the steps use the address again.
 * Steps the application refused because of a bug, and that would register their values once it is
 * fixed, mark their run-tagged values the same way, so a second verify does not meet the first.
 */

/** The addresses the steps registered, in the order they were typed. */
export function uniqueValues(steps: BrowserAction[]): string[] {
  const values = steps.filter((step) => step.kind === "fill" && step.unique && step.value).map((step) => step.value as string);
  return [...new Set(values)];
}

/** A short random part that tells one replay's addresses from another's. */
export function makeNonce(): string {
  return Math.random().toString(36).slice(2, 8).padEnd(6, "0");
}

/** The two halves of an address that a nonce goes between: "user.bma-1@example.com" becomes "user.bma-1-" and "@example.com". */
export function splitUnique(value: string): [string, string] {
  const at = value.lastIndexOf("@");
  return at < 0 ? [`${value}-`, ""] : [`${value.slice(0, at)}-`, value.slice(at)];
}

/** The address a replay types in place of a registered one. It keeps the run tag, so teardown still finds the account. */
export function freshValue(value: string, nonce: string): string {
  const [head, tail] = splitUnique(value);
  return `${head}${nonce}${tail}`;
}

/**
 * The values of one replay: what it types in place of the addresses the run registered, and where
 * the records that the steps open are this time (see records.ts). The first is known before the
 * replay starts; the second it learns step by step, so ask for a check when it is held, not before.
 */
export interface ReplayValues {
  /** True when the replay types addresses of its own. */
  readonly changed: boolean;
  /** Where the records of the steps are in this replay. The step player teaches it. */
  readonly records: RecordAddresses;
  /** Steps with the values the replay has. Descriptions keep the recorded values. */
  steps(steps: BrowserAction[]): BrowserAction[];
  /** The same without what the replay learns as it goes: the step player puts that in itself. */
  typed(steps: BrowserAction[]): BrowserAction[];
  /** A check in the replay's values, to hold against what the replay saw: its page shows the replay's address, not the recorded one. */
  fresh<T extends Assertion | undefined>(assertion: T): T;
  /** What the replay saw, in the recorded values, so the detectors give a failure the signature it had in the run. */
  recorded<T>(seen: T): T;
}

/** The values for one replay of these steps. Steps that registered no address are typed as recorded. */
export function replayValues(steps: BrowserAction[], nonce: string = makeNonce()): ReplayValues {
  const values = uniqueValues(steps);
  const records = new RecordAddresses();
  // An address also travels in a query string or a form body, where it is percent-encoded.
  const pairs = values.flatMap((value) => {
    const fresh = freshValue(value, nonce);
    const plain: Array<[string, string]> = [[value, fresh]];
    return encodeURIComponent(value) === value ? plain : [...plain, [encodeURIComponent(value), encodeURIComponent(fresh)] as [string, string]];
  });
  const forward = (text: string) => pairs.reduce((out, [from, to]) => out.split(from).join(to), text);
  const back = (text: string) => pairs.reduce((out, [from, to]) => out.split(to).join(from), text);
  const typed = (steps: BrowserAction[]) =>
    pairs.length === 0
      ? steps
      : steps.map((step) => ({
          ...step,
          ...(step.value !== undefined ? { value: forward(step.value) } : {}),
          ...(step.text !== undefined ? { text: forward(step.text) } : {}),
          ...(step.url !== undefined ? { url: forward(step.url) } : {}),
          ...(step.locator ? { locator: mapStrings(step.locator, forward) } : {}),
          ...(step.target ? { target: mapStrings(step.target, forward) } : {}),
        }));
  return {
    changed: pairs.length > 0,
    records,
    typed,
    steps: (steps) => (records.changed ? typed(steps).map((step) => records.step(step)) : typed(steps)),
    fresh: (assertion) => (pairs.length === 0 && !records.changed ? assertion : mapStrings(assertion, (text) => records.inReplay(forward(text)))),
    recorded: (seen) => (pairs.length === 0 && !records.changed ? seen : mapStrings(seen, (text) => back(records.inRun(text)))),
  };
}

/**
 * The same for the exported Playwright test, as code: `header` declares a `fresh` function that
 * puts the test run's own address in a text, and `wrap` passes every string of a line of test code
 * that holds a registered address through it. Undefined when the steps registered no address.
 */
export function ownAddressCode(steps: BrowserAction[]): { header: string[]; wrap(line: string): string } | undefined {
  const values = uniqueValues(steps);
  if (values.length === 0) return undefined;
  const js = (text: string) => JSON.stringify(text);
  const swaps = values.flatMap((value) => {
    const [head, tail] = splitUnique(value);
    const plain = `.split(${js(value)}).join(${js(head)} + nonce + ${js(tail)})`;
    if (encodeURIComponent(value) === value) return [plain];
    return [plain, `.split(${js(encodeURIComponent(value))}).join(${js(encodeURIComponent(head))} + nonce + ${js(encodeURIComponent(tail))})`];
  });
  return {
    header: [
      `// The application accepts an email address once, so each run of this test signs up with an address of its own.`,
      `const nonce = Math.random().toString(36).slice(2, 8).padEnd(6, "0");`,
      `const fresh = (text: string) => text${swaps.join("")};`,
      ``,
    ],
    wrap(line) {
      if (line.trimStart().startsWith("//")) return line;
      return line.replace(/"(?:[^"\\]|\\.)*"/g, (literal) => (values.some((value) => literal.includes(js(value).slice(1, -1))) ? `fresh(${literal})` : literal));
    },
  };
}

/** True for an email address that carries the run tag: the run made it up, so no account had it before the run. */
export function isRunAddress(value: string | undefined, tag: string | undefined): value is string {
  return Boolean(value && tag && value.includes(tag) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
}

/**
 * The addresses the application has accepted in this run, for the crawler and the agent together.
 * A submit that the application accepts with a new address registered it. When the submit also
 * signed the visitor in, that is a signup for an account; with an address already registered it is
 * a login to that account.
 */
export class Signups {
  /** Each registered address, with the steps that registered it when they also signed the visitor in. */
  private readonly registered = new Map<string, BrowserAction[] | undefined>();
  /** Non-email run-tagged text values accepted by the application in this run. */
  private readonly acceptedValues = new Set<string>();

  constructor(private readonly tag: string | undefined) {}

  /** True when the application has accepted this address in this run. */
  has(address: string): boolean {
    return this.registered.has(address);
  }

  /** Every address the application has accepted in this run, in registration order. */
  addresses(): string[] {
    return [...this.registered.keys()];
  }

  /** Every run-tagged text value the application has accepted in this run. */
  values(): string[] {
    return [...this.acceptedValues];
  }

  /**
   * Call after a submit. `steps` are the steps since the page loaded, the submit last. When the
   * application accepted it, the fills that typed a new address are marked `unique`, in place.
   * Returns the steps that make the account the context is now signed in to, if the submit signed it in.
   *
   * `signedIn` says the form had a password and the submit changed the cookies or local storage.
   */
  submitted(steps: BrowserAction[], outcome: { accepted: boolean; signedIn: boolean }): BrowserAction[] | undefined {
    if (!outcome.accepted) return undefined;
    if (this.tag) {
      for (const step of steps) {
        if (step.kind === "fill" && step.value && step.value.includes(this.tag) && !step.value.includes("@")) {
          this.acceptedValues.add(step.value);
        }
      }
    }
    const fills = steps.filter((step) => step.kind === "fill" && isRunAddress(step.value, this.tag));
    if (fills.length === 0) return undefined;
    const fresh = fills.filter((fill) => !this.registered.has(fill.value as string));
    for (const fill of fresh) fill.unique = true;
    if (fresh.length === 0) return outcome.signedIn ? this.registered.get(fills.at(-1)!.value as string) : undefined;
    const signup = outcome.signedIn ? steps.map((step) => ({ ...step })) : undefined;
    for (const fill of fresh) this.registered.set(fill.value as string, signup);
    return signup;
  }
}

/**
 * Whether a captured request is a state-changing request to the application itself or its API on
 * another origin (isAppTraffic), excluding GraphQL read queries and known third-party vendors.
 */
export function isAppWrite(event: NetworkEvent, origin: string, options: { withDelete?: boolean } = {}): boolean {
  if (!isWriteMethod(event.method, options) || event.graphqlRead || event.rpcRead) return false;
  if (!isAppTraffic(event.url, event.resourceType, origin) || thirdPartyVendor(event.url)) return false;
  return ["fetch", "xhr", "document"].includes(event.resourceType);
}

/**
 * Whether the application accepted what a submit sent: it sent at least one state-changing request
 * to the application or its API, and none was refused or failed.
 */
export function submitAccepted(capture: Capture, origin: string): boolean {
  return writesAccepted(capture, origin);
}

/**
 * Whether the application accepted every state-changing request it was sent, and there were at
 * least `atLeast`. `withDelete` counts DELETE requests too, as a delete control sends.
 */
export function writesAccepted(capture: Capture, origin: string, options: { withDelete?: boolean; atLeast?: number } = {}): boolean {
  const writes = submitWrites(capture, origin, options);
  return writes.length >= (options.atLeast ?? 1) && writes.every((event) => event.failure === undefined && (event.status ?? 0) < 400);
}

/**
 * The state-changing requests a capture holds to the application or its API on another origin.
 * `withDelete` counts DELETE requests too, as a delete control sends.
 */
export function submitWrites(capture: Capture, origin: string, options: { withDelete?: boolean } = {}): NetworkEvent[] {
  return capture.network.filter((event) => isAppWrite(event, origin, options));
}
