// Run a bug's probe from bugs.json against a running bugbench server and evaluate its assertion.
// The self-check runs every probe on the all-bugs build (the assertion must hold) and on the
// clean build (it must not), so the manifest stays true to the app.
import { randomBytes } from "node:crypto";

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const TEXT_WAIT_MS = 2_000;

/** Sign up a fresh account, so each probe starts from the sample projects. */
async function freshAccount(baseUrl) {
  const unique = randomBytes(4).toString("hex");
  const response = await fetch(new URL("/api/signup", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Probe User", email: `probe-${unique}@example.com`, password: "Passw0rd!Probe" }),
  });
  if (response.status !== 201) throw new Error(`Probe signup failed with ${response.status}`);
  const token = /bb_session=([^;]+)/.exec(response.headers.get("set-cookie") ?? "")?.[1];
  const projects = await (await fetch(new URL("/api/projects", baseUrl), { headers: { cookie: `bb_session=${token}` } })).json();
  const project = projects.find((item) => item.name === "Website redesign");
  return { token, unique, projectId: project.id };
}

const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (_, key) => String(vars[key] ?? ""));

/** Returns { holds, detail } for one bug on the server at baseUrl. */
export async function runProbe(browser, baseUrl, bug) {
  const account = await freshAccount(baseUrl);
  const vars = { project: account.projectId, unique: account.unique };
  const mobile = bug.probe.some((step) => step.viewport === "mobile");
  const context = await browser.newContext({ viewport: mobile ? MOBILE : DESKTOP, isMobile: false });
  await context.addCookies([{ name: "bb_session", value: account.token, url: baseUrl }]);
  const page = await context.newPage();
  const pageErrors = [];
  const responses = [];
  const navigationErrors = [];
  let dialogMode = "dismiss";
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => responses.push({ method: response.request().method(), path: new URL(response.url()).pathname, status: response.status() }));
  page.on("dialog", (dialog) => (dialogMode === "accept" ? dialog.accept() : dialog.dismiss()).catch(() => undefined));

  try {
    for (const step of bug.probe) {
      if (step.viewport) continue;
      if (step.goto !== undefined) {
        await page.goto(new URL(fill(step.goto, vars), baseUrl).toString(), { waitUntil: "load" }).catch((error) => navigationErrors.push(String(error.message)));
      } else if (step.click) await page.locator(fill(step.click, vars)).first().click({ timeout: 5_000 });
      else if (step.fill) await page.locator(step.fill).first().fill(fill(step.value, vars), { timeout: 5_000 });
      else if (step.select) await page.locator(step.select).first().selectOption({ label: step.value }, { timeout: 5_000 });
      else if (step.hover) await page.locator(step.hover).first().hover({ timeout: 5_000 });
      else if (step.press) await (step.target ? page.locator(step.target).first().press(step.press) : page.keyboard.press(step.press));
      // Matches DRAG_STEPS in src/browser/actions.ts.
      else if (step.drag) await page.locator(step.drag).first().dragTo(page.locator(step.to).first(), { steps: 10, timeout: 5_000 });
      else if (step.upload) await page.locator(step.upload).first().setInputFiles({ name: step.name, mimeType: step.mimeType, buffer: Buffer.from("89504e470d0a1a0a", "hex") });
      else if (step.dialog) dialogMode = step.dialog;
      else if (step.reload) await page.reload({ waitUntil: "load" });
      else if (step.wait) await page.waitForTimeout(step.wait);
      else throw new Error(`Unknown probe step ${JSON.stringify(step)}`);
    }
    await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
    return await evaluate(page, bug.assertion, { pageErrors, responses, navigationErrors });
  } finally {
    await context.close();
  }
}

async function textOf(page, selector) {
  if (!selector) return page.evaluate(() => document.body.innerText);
  const locator = page.locator(selector);
  return (await locator.count()) > 0 ? (await locator.allInnerTexts()).join("\n") : "";
}

/** Poll a condition for a short time: a message may appear after an asynchronous call. */
async function eventually(check, waitMs = TEXT_WAIT_MS) {
  const until = Date.now() + waitMs;
  for (;;) {
    const result = await check();
    if (result.holds || Date.now() >= until) return result;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function evaluate(page, assertion, seen) {
  switch (assertion.kind) {
    case "visible_text":
      return eventually(async () => {
        const text = await textOf(page, assertion.selector);
        return { holds: text.includes(assertion.value), detail: text.slice(0, 200) };
      });
    case "text_absent": {
      const text = await textOf(page, assertion.selector);
      return { holds: !text.includes(assertion.value), detail: text.slice(0, 200) };
    }
    case "url_contains":
      return { holds: page.url().includes(assertion.value), detail: page.url() };
    case "page_error":
      return eventually(async () => ({ holds: seen.pageErrors.some((message) => message.includes(assertion.value)), detail: seen.pageErrors.join(" | ") }));
    case "navigation_error":
      return { holds: seen.navigationErrors.some((message) => message.includes(assertion.value)), detail: seen.navigationErrors.join(" | ") };
    case "http_status": {
      const pattern = new RegExp(`^${assertion.path}$`);
      const match = (item) => item.method === assertion.method && pattern.test(item.path) && item.status === assertion.status;
      return eventually(async () => ({ holds: seen.responses.some(match), detail: seen.responses.map((r) => `${r.method} ${r.path} ${r.status}`).join(", ") }));
    }
    case "field_value": {
      const value = await page.locator(assertion.selector).first().inputValue();
      return { holds: value === assertion.value, detail: value };
    }
    case "count":
      return eventually(async () => {
        const count = await page.locator(assertion.selector).count();
        return { holds: count === assertion.value, detail: `${count}` };
      });
    case "overflow": {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      return { holds: overflow >= 24, detail: `${overflow}px` };
    }
    case "element_state": {
      if (assertion.state === "hidden") {
        const visible = await page.locator(assertion.selector).first().isVisible();
        return { holds: !visible, detail: visible ? "visible" : "hidden" };
      }
      if (assertion.state === "covered") {
        const coveredBy = await page.locator(assertion.selector).first().evaluate((el) => {
          const rect = el.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
          return hit && hit !== el && !el.contains(hit) ? hit.id || hit.tagName : "";
        });
        return { holds: coveredBy !== "", detail: coveredBy || "not covered" };
      }
      throw new Error(`Unknown element state ${assertion.state}`);
    }
    default:
      throw new Error(`Unknown assertion kind ${assertion.kind}`);
  }
}
