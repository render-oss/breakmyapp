import { routePath } from "../core/scope.js";

/**
 * Known analytics, consent, tag-manager, monitoring, and support vendors.
 * Matched against the full URL and its path, so vendors proxied through the
 * application's own origin (for example /seg/cdn/... for Segment) still count.
 */
const VENDORS: Array<[string, RegExp]> = [
  ["Segment", /segment\.(io|com)|\/analytics\.min\.js|\/v1\/projects\/[a-z0-9]+\/settings|\/analytics-next\//i],
  ["Osano", /osano/i],
  ["Google Tag Manager", /googletagmanager|\/gtm\.js|\/gtag\/js/i],
  ["Google Analytics", /google-analytics\.com|\/collect\?v=|analytics\.google\.com|\/ga\.js\b/i],
  ["Hotjar", /hotjar/i],
  ["Intercom", /intercom(cdn|\.io|\.com)|widget\.intercom/i],
  ["Mixpanel", /mixpanel/i],
  ["Amplitude", /amplitude\.com|\/amplitude.*\.js/i],
  // A Sentry tunnel posts envelopes through the application's own origin; the query names the SDK.
  ["Sentry", /sentry\.io|sentry-cdn|ingest\.sentry|\/sentry.*\.js|[?&]sentry_key=|\/api\/\d+\/envelope\//i],
  ["Datadog", /datadoghq|dd-rum|browser-logs/i],
  ["FullStory", /fullstory/i],
  ["PostHog", /posthog|\/ingest\/|\/e\/\?ip=/i],
  ["Heap", /heap(analytics)?\.(io|com)|heap-\d+\.js/i],
  ["HubSpot", /hubspot|hs-scripts|hsforms/i],
  ["Microsoft Clarity", /clarity\.ms/i],
  ["Meta Pixel", /connect\.facebook\.net|facebook\.com\/tr/i],
  ["Google Ads", /doubleclick|googleadservices|googlesyndication/i],
  ["LinkedIn Insight", /snap\.licdn|linkedin\.com\/px|px\.ads\.linkedin/i],
  ["Cookiebot", /cookiebot/i],
  ["OneTrust", /onetrust|cookielaw\.org/i],
  ["Drift", /drift\.com|driftt\.com/i],
  ["Plausible", /plausible\.io|\/js\/script\.js\b/i],
  ["Fathom", /usefathom|cdn\.fathom/i],
  ["Vercel Analytics", /\/_vercel\/insights|\/_vercel\/speed-insights|va\.vercel-scripts/i],
  ["Lovable Analytics", /\/__l5e\/(trackevents|events\.)/i],
  ["Replit Analytics", /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*i\.replit\.com(?=$|[:/])/i],
  ["Base44 Analytics", /^(?:\/api\/app-logs\/[a-f0-9]{24}\/log-user-in-app\/|\/api\/apps\/[a-f0-9]{24}\/analytics\/track\/)/i],
  ["New Relic", /newrelic|nr-data\.net/i],
  ["LaunchDarkly", /launchdarkly/i],
  ["Statsig", /statsig/i],
  ["Optimizely", /optimizely/i],
  ["Crisp", /crisp\.chat/i],
  ["Zendesk", /zendesk|zdassets/i],
  ["Stripe.js", /js\.stripe\.com|m\.stripe/i],
  ["reCAPTCHA", /recaptcha|gstatic\.com\/recaptcha/i],
  ["Twitter Pixel", /static\.ads-twitter|analytics\.twitter/i],
  ["TikTok Pixel", /analytics\.tiktok/i],
  ["Reddit Pixel", /redditstatic|alb\.reddit\.com/i],
  ["Rudderstack", /rudderstack|rudderlabs/i],
  ["June", /june\.so/i],
  ["Customer.io", /customer\.io|customerio/i],
  ["Apollo", /apollo\.io/i],
  ["6sense", /6sc\.co|6sense/i],
  ["Clearbit", /clearbit/i],
];

const VENDOR_FAILURE = "net:thirdparty:";

/** The signature of a failed request to a known vendor: one finding per vendor and outcome. */
export function vendorFailureSignature(vendor: string, outcome: string | number | undefined): string {
  return `${VENDOR_FAILURE}${vendor}:${outcome}`;
}

/** The vendor whose failed request a finding or candidate is about, or undefined when it is about the application's own. */
export function failedVendor(item: { signature: string }): string | undefined {
  return item.signature.startsWith(VENDOR_FAILURE) ? item.signature.slice(VENDOR_FAILURE.length).split(":")[0] : undefined;
}

/** Name of the known vendor a request belongs to, or undefined for the application's own traffic. */
export function thirdPartyVendor(url: string): string | undefined {
  const path = routePath(url);
  for (const [name, pattern] of VENDORS) {
    if (pattern.test(url) || pattern.test(path)) return name;
  }
  return undefined;
}

/**
 * Whether a request is the application's own traffic: any request to the target's origin, and a
 * fetch or XHR to another origin, such as its API host or a hosted backend, unless that host is a
 * known vendor's. On another origin only the host is matched: a path such as /ingest/ there is the
 * application's own API, not PostHog's. The detectors, the write guards of a run, and the exported
 * test all use this rule, so it is JavaScript source the exported test embeds.
 */
export const APP_TRAFFIC_SOURCE = `function isAppTraffic(url, resourceType, origin) {
  let target;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (target.origin === origin) return true;
  if (resourceType !== "fetch" && resourceType !== "xhr") return false;
  return ![${VENDORS.map(([, pattern]) => pattern.toString()).join(", ")}].some((pattern) => pattern.test(target.host));
}`;

/** See APP_TRAFFIC_SOURCE. */
export const isAppTraffic = new Function(`return ${APP_TRAFFIC_SOURCE}`)() as (url: string, resourceType: string, origin: string) => boolean;

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(escaped, "i");
}

/** True when a request URL matches one of the user's --ignore patterns (substring, or glob with * and ?). */
export function isIgnored(url: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  const path = routePath(url);
  return patterns.some((pattern) => {
    if (!pattern) return false;
    if (/[*?]/.test(pattern)) {
      const regex = globToRegExp(pattern);
      return regex.test(url) || regex.test(path);
    }
    const needle = pattern.toLowerCase();
    return url.toLowerCase().includes(needle) || path.toLowerCase().includes(needle);
  });
}
