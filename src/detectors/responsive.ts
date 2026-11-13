import type { Page } from "playwright";
import { routePath, routePattern } from "../core/scope.js";
import type { BrowserAction, Candidate } from "../core/types.js";

interface ResponsiveScan {
  overflowPx: number;
  viewportWidth: number;
  widestElement?: string;
  blocked: Array<{ name: string; coveredBy: string }>;
  menu?: { name: string; hiddenLinks: number };
}

function scanPage(): ResponsiveScan {
  const label = (el: Element): string =>
    (el.getAttribute("aria-label") || (el as HTMLInputElement).value || el.textContent || el.getAttribute("title") || el.tagName.toLowerCase())
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
  const describe = (el: Element): string => {
    const id = el.id ? `#${el.id}` : "";
    const cls = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}` : "";
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  // Visible means: has a box, not hidden by CSS or opacity, and not clipped away by an ancestor
  // with overflow hidden (a collapsed "more options" section keeps its children in layout).
  const visible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const check = (el as HTMLElement & { checkVisibility?: (o: object) => boolean }).checkVisibility;
    if (typeof check === "function" && !check.call(el, { checkOpacity: true, checkVisibilityCSS: true })) return false;
    let node: Element | null = el.parentElement;
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node);
      if (style.overflow !== "visible" || style.overflowX !== "visible" || style.overflowY !== "visible") {
        const box = node.getBoundingClientRect();
        const overlapX = Math.min(rect.right, box.right) - Math.max(rect.left, box.left);
        const overlapY = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
        if (overlapX <= 1 || overlapY <= 1) return false;
      }
      node = node.parentElement;
    }
    return true;
  };
  // A cover is only a real obstruction when it is taken out of normal flow: a sticky header,
  // a fixed banner, an absolutely positioned overlay. A sibling block in normal flow that
  // happens to overlap is a layout quirk, not something a user cannot tap through.
  const positionedCover = (hit: Element): boolean => {
    let node: Element | null = hit;
    while (node && node !== document.body) {
      const position = getComputedStyle(node).position;
      if (position === "fixed" || position === "sticky" || position === "absolute") return true;
      node = node.parentElement;
    }
    return false;
  };

  const viewportWidth = window.innerWidth;
  const overflowPx = Math.max(0, document.documentElement.scrollWidth - viewportWidth);
  let widestElement: string | undefined;
  if (overflowPx > 0) {
    let widest: Element | undefined;
    let widestRight = viewportWidth;
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.right > widestRight && !el.closest("script, style")) {
        widest = el;
        widestRight = rect.right;
      }
    }
    if (widest) widestElement = `${describe(widest)} (${Math.round(widest.getBoundingClientRect().width)}px wide)`;
  }

  const blocked: ResponsiveScan["blocked"] = [];
  const controls = Array.from(document.querySelectorAll("button, a[href], [role=button], input[type=submit]")).filter(visible);
  for (const el of controls) {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
    const hit = document.elementFromPoint(x, y);
    if (!hit) continue;
    if (hit === el || el.contains(hit) || hit.contains(el)) continue;
    if (!positionedCover(hit)) continue;
    blocked.push({ name: label(el), coveredBy: describe(hit) });
  }

  let menu: ResponsiveScan["menu"];
  const toggles = Array.from(document.querySelectorAll("button, [role=button]")).filter(
    (el) => visible(el) && (/menu|navigation|☰|hamburger/i.test(label(el)) || /menu|nav|hamburger|burger/i.test(el.id + " " + el.className)),
  );
  if (toggles.length > 0) {
    const hiddenLinks = Array.from(document.querySelectorAll("nav a[href], header a[href]")).filter((a) => !visible(a)).length;
    if (hiddenLinks > 0) menu = { name: label(toggles[0]!), hiddenLinks };
  }

  return { overflowPx, viewportWidth, widestElement, blocked: blocked.slice(0, 5), menu };
}

/** A snapshot of what a menu could reveal: visible links anywhere, open menus and dialogs, and expanded toggles. */
function menuSnapshot(): { links: number; panels: number; expanded: number } {
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  return {
    links: Array.from(document.querySelectorAll("a[href]")).filter(visible).length,
    panels: Array.from(document.querySelectorAll("[role=dialog], [role=menu], [role=navigation], nav, aside, dialog[open]")).filter(visible).length,
    expanded: document.querySelectorAll("[aria-expanded=true]").length,
  };
}

/**
 * Responsive checks for one page in the mobile viewport. Clicks the navigation
 * toggle when there is one, so the page's state can change.
 */
export async function detectResponsive(page: Page, pageUrl: string): Promise<Candidate[]> {
  const scan = await page.evaluate(scanPage).catch((): ResponsiveScan => ({ overflowPx: 0, viewportWidth: 0, blocked: [] }));
  const route = routePattern(pageUrl);
  const path = routePath(pageUrl);
  const navigate: BrowserAction = { kind: "navigate", url: pageUrl, description: `${path} @ mobile` };
  const candidates: Candidate[] = [];

  if (scan.overflowPx >= 24) {
    candidates.push({
      viewport: "mobile",
      title: `${path} overflows horizontally on mobile by ${scan.overflowPx}px`,
      category: "responsive",
      severity: "medium",
      url: pageUrl,
      description: `At ${scan.viewportWidth}px wide the page scrolls sideways${scan.widestElement ? ` because ${scan.widestElement} is wider than the viewport` : ""}.`,
      expected: "The page fits the viewport width without horizontal scrolling.",
      actual: `scrollWidth exceeds the viewport by ${scan.overflowPx}px`,
      steps: [navigate],
      evidence: { console: [], network: [], summary: `horizontal overflow ${scan.overflowPx}px${scan.widestElement ? ` from ${scan.widestElement}` : ""}` },
      signature: `responsive:${route}:overflow`,
      assertion: { kind: "layout", value: "overflow" },
    });
  }

  for (const item of scan.blocked.slice(0, 2)) {
    candidates.push({
      viewport: "mobile",
      title: `"${item.name}" on ${path} cannot be tapped on mobile because ${item.coveredBy} covers it`,
      category: "responsive",
      severity: "medium",
      url: pageUrl,
      description: `The center of the control is covered by another element at ${scan.viewportWidth}px wide, so a tap reaches ${item.coveredBy} instead.`,
      expected: "Primary controls are reachable on a phone-sized screen.",
      actual: `${item.coveredBy} receives the tap`,
      steps: [navigate],
      evidence: { console: [], network: [], summary: `"${item.name}" is covered by ${item.coveredBy}` },
      signature: `responsive:${route}:blocked:${item.name.toLowerCase()}`,
      assertion: { kind: "layout", value: `covered:${item.name}` },
    });
  }

  if (scan.menu) {
    const toggle = page.getByRole("button", { name: scan.menu.name, exact: true }).first();
    const before = await page.evaluate(menuSnapshot).catch(() => ({ links: 0, panels: 0, expanded: 0 }));
    let opened = false;
    try {
      await toggle.click({ timeout: 3_000 });
      await page.waitForTimeout(400);
      const after = await page.evaluate(menuSnapshot).catch(() => before);
      opened = after.links > before.links || after.panels > before.panels || after.expanded > before.expanded;
    } catch {
      opened = true;
    }
    if (!opened) {
      candidates.push({
        viewport: "mobile",
        title: `Mobile navigation button "${scan.menu.name}" does not open the menu`,
        category: "responsive",
        severity: "medium",
        url: pageUrl,
        description: `${scan.menu.hiddenLinks} navigation links are hidden at ${scan.viewportWidth}px wide, and tapping "${scan.menu.name}" does not reveal any of them.`,
        expected: "Tapping the menu button shows the navigation links.",
        actual: "No navigation link becomes visible.",
        steps: [navigate, { kind: "click", locator: { role: "button", name: scan.menu.name }, description: `tap "${scan.menu.name}"` }],
        evidence: { console: [], network: [], summary: `${scan.menu.hiddenLinks} hidden links stay hidden after tapping "${scan.menu.name}"` },
        signature: `responsive:menu:${scan.menu.name.toLowerCase()}`,
        assertion: { kind: "layout", value: `menu:${scan.menu.name}` },
      });
    }
  }

  return candidates;
}
