import type { Locator, Page } from "playwright";

/** The smallest crop, so the element keeps some of the page around it. */
const MIN_WIDTH = 480;
const MIN_HEIGHT = 240;
const PAD = 48;
const MARK = "data-breakmyapp-mark";

/**
 * A screenshot cropped to the first element of `locator`, with a red box drawn around it, so a
 * reviewer sees at once what the check is about. The box is an overlay that is removed after the
 * shot. Returns undefined when the element is not on the page or has no size.
 */
export async function markElement(page: Page, locator: Locator, file: string): Promise<string | undefined> {
  try {
    const first = locator.first();
    if ((await first.count()) === 0) return undefined;
    await first.scrollIntoViewIfNeeded({ timeout: 2_000 });
    const box = await first.boundingBox({ timeout: 2_000 });
    const viewport = page.viewportSize();
    if (!box || box.width <= 0 || box.height <= 0 || !viewport) return undefined;
    await page.evaluate(
      ({ x, y, width, height, mark }) => {
        const el = document.createElement("div");
        el.setAttribute(mark, "");
        el.style.cssText = `position:fixed;left:${x - 5}px;top:${y - 5}px;width:${width + 10}px;height:${height + 10}px;border:3px solid #e5484d;border-radius:4px;box-shadow:0 0 0 2px #fff;box-sizing:border-box;z-index:2147483647;pointer-events:none`;
        document.documentElement.appendChild(el);
      },
      { ...box, mark: MARK },
    );
    await page.screenshot({ path: file, clip: cropAround(box, viewport), timeout: 5_000 });
    return file;
  } catch {
    return undefined;
  } finally {
    await page.evaluate((mark) => document.querySelectorAll(`[${mark}]`).forEach((el) => el.remove()), MARK).catch(() => undefined);
  }
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of the viewport to keep: the box with some margin, at least MIN_WIDTH × MIN_HEIGHT, inside the viewport. */
export function cropAround(box: Box, viewport: { width: number; height: number }): Box {
  const span = (start: number, size: number, min: number, limit: number): [number, number] => {
    const length = Math.min(limit, Math.max(min, size + 2 * PAD));
    const center = start + size / 2;
    const from = Math.min(Math.max(0, Math.round(center - length / 2)), Math.max(0, limit - length));
    return [from, Math.round(length)];
  };
  const [x, width] = span(box.x, box.width, MIN_WIDTH, viewport.width);
  const [y, height] = span(box.y, box.height, MIN_HEIGHT, viewport.height);
  return { x, y, width, height };
}
