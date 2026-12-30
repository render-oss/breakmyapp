import type { Page } from "playwright";
import { routePath, routePattern } from "../core/scope.js";
import type { BrowserAction, Candidate } from "../core/types.js";

/**
 * Finds visible controls whose center is covered by a fixed, sticky, or absolute element, and stays
 * covered after scrolling the control to the center of the viewport. Restores window and scrollable
 * ancestor positions synchronously so the scan leaves scroll state unchanged.
 *
 * JavaScript source shared by live detection, `breakmyapp verify`, and exported Playwright tests.
 */
export const COVERED_CONTROLS_SOURCE = String.raw`function coveredControls(onlyName) {
  function label(el) {
    return (el.getAttribute("aria-label") || el.value || el.textContent || el.getAttribute("title") || el.tagName.toLowerCase())
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
  }
  function describe(el) {
    const id = el.id ? "#" + el.id : "";
    const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
    return el.tagName.toLowerCase() + id + cls;
  }
  // Rendered means: has a box and is not hidden by CSS display, visibility, or opacity.
  function rendered(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (typeof el.checkVisibility === "function" && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    return true;
  }
  // Visible means: rendered and not clipped away by an ancestor with overflow hidden or scroll
  // clipping (a collapsed "more options" section or below-the-fold scroll area keeps children in layout).
  function visible(el) {
    if (!rendered(el)) return false;
    const rect = el.getBoundingClientRect();
    let node = el.parentElement;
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
  }
  // A cover is only a real obstruction when it is taken out of normal flow: a sticky header,
  // a fixed banner, an absolutely positioned overlay. A sibling block in normal flow that
  // happens to overlap is a layout quirk, not something a user cannot tap through.
  function positionedCover(hit) {
    let node = hit;
    while (node && node !== document.body) {
      const position = getComputedStyle(node).position;
      if (position === "fixed" || position === "sticky" || position === "absolute") return true;
      node = node.parentElement;
    }
    return false;
  }
  function coverAt(el) {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return null;
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit === el || el.contains(hit) || hit.contains(el)) return null;
    return positionedCover(hit) ? hit : null;
  }
  function isLocked(value) {
    return value === "hidden" || value === "clip";
  }
  function axisLocks(node) {
    const style = getComputedStyle(node);
    return { x: isLocked(style.overflowX), y: isLocked(style.overflowY) };
  }
  function saveScroll(el) {
    const saved = [];
    let node = el.parentElement;
    while (node && node !== document.documentElement) {
      if (node.scrollTop !== 0 || node.scrollLeft !== 0 || node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) {
        const lock = axisLocks(node);
        saved.push({ node: node, top: node.scrollTop, left: node.scrollLeft, lockedX: lock.x, lockedY: lock.y });
      }
      node = node.parentElement;
    }
    const docLock = axisLocks(document.documentElement);
    const bodyLock = document.body ? axisLocks(document.body) : { x: false, y: false };
    return {
      x: window.scrollX,
      y: window.scrollY,
      rootLockedX: docLock.x || bodyLock.x,
      rootLockedY: docLock.y || bodyLock.y,
      saved: saved,
    };
  }
  function usedLockedScroll(state) {
    if (state.rootLockedX && window.scrollX !== state.x) return true;
    if (state.rootLockedY && window.scrollY !== state.y) return true;
    for (const item of state.saved) {
      if (item.lockedX && item.node.scrollLeft !== item.left) return true;
      if (item.lockedY && item.node.scrollTop !== item.top) return true;
    }
    return false;
  }
  function restoreScroll(state) {
    window.scrollTo({ left: state.x, top: state.y, behavior: "instant" });
    for (const item of state.saved) {
      if (typeof item.node.scrollTo === "function") item.node.scrollTo({ left: item.left, top: item.top, behavior: "instant" });
      else {
        item.node.scrollTop = item.top;
        item.node.scrollLeft = item.left;
      }
    }
  }

  const CONTROL_SELECTOR = "button, a[href], [role=button], input[type=submit], input[type=button]";
  const controls = Array.from(document.querySelectorAll(CONTROL_SELECTOR)).filter(visible);
  function dialogShown(dlg) {
    let node = dlg;
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") <= 0) return false;
      node = node.parentElement;
    }
    return true;
  }
  function isEnabledControl(el) {
    if (el.disabled === true || el.getAttribute("aria-disabled") === "true") return false;
    try {
      if (el.matches(":disabled")) return false;
    } catch {}
    if (el.closest("[inert]")) return false;
    if (getComputedStyle(el).pointerEvents === "none") return false;
    return true;
  }
  function tappableHere(el) {
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    return Boolean(hit && (hit === el || el.contains(hit)));
  }
  function dialogHasReachableControl(dlg) {
    for (const ctrl of Array.from(dlg.querySelectorAll(CONTROL_SELECTOR))) {
      if (!rendered(ctrl) || !isEnabledControl(ctrl)) continue;
      if (visible(ctrl) && tappableHere(ctrl)) return true;
      const state = saveScroll(ctrl);
      let reachable = false;
      try {
        ctrl.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
        reachable = !usedLockedScroll(state) && visible(ctrl) && tappableHere(ctrl);
      } finally {
        restoreScroll(state);
      }
      if (reachable) return true;
    }
    return false;
  }
  function coversViewport(node) {
    const r = node.getBoundingClientRect();
    const width = document.documentElement.clientWidth || window.innerWidth;
    const height = document.documentElement.clientHeight || window.innerHeight;
    return r.left <= 2 && r.top <= 2 && r.right >= width - 2 && r.bottom >= height - 2;
  }
  function isBackdropLayer(node) {
    return visible(node) && positionedCover(node) && coversViewport(node) && getComputedStyle(node).pointerEvents !== "none";
  }
  function interceptsOutsideControl(layer, dlg) {
    for (const el of controls) {
      if (dlg.contains(el) || layer.contains(el)) continue;
      const rect = el.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
      const hit = document.elementFromPoint(x, y);
      if (hit && (hit === layer || layer.contains(hit))) return true;
    }
    return false;
  }
  function hasOutsideControl(container, dlg) {
    for (const ctrl of Array.from(container.querySelectorAll(CONTROL_SELECTOR))) {
      if (!dlg.contains(ctrl) && rendered(ctrl)) return true;
    }
    return false;
  }
  function outsideControlsAreTappable(container, dlg) {
    for (const ctrl of Array.from(container.querySelectorAll(CONTROL_SELECTOR))) {
      if (dlg.contains(ctrl) || !rendered(ctrl)) continue;
      if (!isEnabledControl(ctrl) || !visible(ctrl) || !tappableHere(ctrl)) return false;
    }
    return true;
  }
  function isTopModal(dlg) {
    try {
      return dlg.tagName === "DIALOG" && dlg.matches(":modal");
    } catch {
      return false;
    }
  }
  function modalBackdrops(dlg, explicitModal) {
    const backdrops = [];
    let branch = dlg;
    while (branch && branch !== document.body && branch !== document.documentElement) {
      const parent = branch.parentElement;
      if (!parent) break;
      for (const sibling of Array.from(parent.children)) {
        if (
          sibling !== branch &&
          isBackdropLayer(sibling) &&
          sibling.querySelector(CONTROL_SELECTOR) === null &&
          interceptsOutsideControl(sibling, dlg)
        ) {
          backdrops.push(sibling);
        }
      }
      if (parent === document.body || parent === document.documentElement) break;
      if (explicitModal ? !outsideControlsAreTappable(parent, dlg) : hasOutsideControl(parent, dlg)) break;
      if (isBackdropLayer(parent) && interceptsOutsideControl(parent, dlg)) backdrops.push(parent);
      branch = parent;
    }
    return backdrops;
  }
  // An active modal dialog with at least one reachable, enabled control intentionally blocks
  // background controls outside the dialog until dismissed. Controls inside the dialog are still
  // checked, and a broken modal with no reachable controls is still reported.
  const activeModals = [];
  for (const dlg of Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')).filter(dialogShown)) {
    const topModal = isTopModal(dlg);
    if (!topModal && dlg.getAttribute("aria-modal") === "false") continue;
    const explicitModal = topModal || dlg.getAttribute("aria-modal") === "true";
    const backdrops = modalBackdrops(dlg, explicitModal);
    const modal = explicitModal || backdrops.length > 0;
    if (!modal) continue;
    if (dialogHasReachableControl(dlg)) activeModals.push({ dlg: dlg, topModal: topModal, backdrops: backdrops });
  }
  function coveredByActiveModal(el, hit) {
    for (const m of activeModals) {
      if (m.dlg.contains(el)) continue;
      if (m.topModal) return true;
      if (m.dlg === hit || m.dlg.contains(hit)) return true;
      for (const b of m.backdrops) {
        if (b === hit || b.contains(hit)) return true;
      }
    }
    return false;
  }

  const wanted = typeof onlyName === "string" ? onlyName.toLowerCase() : undefined;
  const blocked = [];
  for (const el of controls) {
    const name = label(el);
    if (wanted !== undefined && name.toLowerCase() !== wanted) continue;
    const hit = coverAt(el);
    if (!hit || coveredByActiveModal(el, hit)) continue;
    const state = saveScroll(el);
    let afterScroll = hit;
    try {
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      afterScroll = usedLockedScroll(state) ? hit : coverAt(el);
    } finally {
      restoreScroll(state);
    }
    if (!afterScroll || coveredByActiveModal(el, afterScroll)) continue;
    blocked.push({ name: name, coveredBy: describe(afterScroll) });
  }
  return blocked;
}`;

interface ResponsiveScan {
  overflowPx: number;
  viewportWidth: number;
  widestElement?: string;
  blocked: Array<{ name: string; coveredBy: string }>;
  menu?: { name: string; hiddenLinks: number };
}

function scanPage(): Omit<ResponsiveScan, "blocked"> {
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

  let menu: ResponsiveScan["menu"];
  const toggles = Array.from(document.querySelectorAll("button, [role=button]")).filter(
    (el) => visible(el) && (/menu|navigation|☰|hamburger/i.test(label(el)) || /menu|nav|hamburger|burger/i.test(el.id + " " + el.className)),
  );
  if (toggles.length > 0) {
    const hiddenLinks = Array.from(document.querySelectorAll("nav a[href], header a[href]")).filter((a) => !visible(a)).length;
    if (hiddenLinks > 0) menu = { name: label(toggles[0]!), hiddenLinks };
  }

  return { overflowPx, viewportWidth, widestElement, menu };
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
  const layout = await page.evaluate(scanPage).catch((): Omit<ResponsiveScan, "blocked"> => ({ overflowPx: 0, viewportWidth: 0 }));
  const blocked = (await page.evaluate(`(${COVERED_CONTROLS_SOURCE})()`).catch((): ResponsiveScan["blocked"] => [])) as ResponsiveScan["blocked"];
  const scan: ResponsiveScan = { ...layout, blocked: blocked.slice(0, 5) };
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
