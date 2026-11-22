import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResult } from "../../src/core/run.js";
import { runAgainst } from "../helpers/run.js";

// Forms the crawler found but did not try, past its per-page caps, must not read as "found no form
// with a file field". One page has four forms as it loads, the last with a file field; another has
// three buttons that each add a form, the last with a file field.
const forms = `<!doctype html><title>Forms</title><a href="/opens">Opens</a>
<form><label>Title <input name="title"></label><button>Save title</button></form>
<form><label>Tag <input name="tag"></label><button>Save tag</button></form>
<form><label>Note <input name="note"></label><button>Save note</button></form>
<form><label>Avatar <input type="file" name="avatar"></label><button>Upload</button></form>`;
const opens = `<!doctype html><title>Opens</title><a href="/">Forms</a>
<button type="button" data-field="text">Show title</button>
<button type="button" data-field="text">Show tag</button>
<button type="button" data-field="file">Show avatar</button>
<div id="slot"></div>
<script>
for (const button of document.querySelectorAll("button[data-field]")) {
  button.addEventListener("click", () => {
    const name = button.textContent.replace("Show ", "");
    document.getElementById("slot").innerHTML = '<form><label>' + name + ' <input type="' + button.dataset.field + '" name="' + name + '"></label><button>Save ' + name + '</button></form>';
  });
}
</script>`;

describe("coverage past the crawler's form caps", () => {
  let server: Server;
  let url: string;
  let result: RunResult & { log: string };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const page = req.url === "/opens" ? opens : req.url === "/" ? forms : undefined;
      res.writeHead(page ? 200 : 404, { "content-type": page ? "text/html" : "text/plain" });
      res.end(page ?? "");
    });
    const port = 4429 + Number(process.env.BMA_PORT_OFFSET ?? 0);
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${port}/`;
    result = await runAgainst(url, { allowWrites: false });
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("says the forms past a page's cap and past the cap on forms a click opens were not tried", () => {
    const upload = result.summary.checks?.find((check) => check.id === "upload-type");
    expect(upload?.ran).toEqual([]);
    expect(upload?.skipped).toContainEqual({ route: "/", reason: "the page's forms past the first 3 were not tried" });
    expect(upload?.skipped).toContainEqual({ route: "/opens", reason: "the forms past the first 2 that a click opens were not tried" });
    expect(upload?.skipped.map((skip) => skip.reason)).not.toContain("found no form with a file field");
  });
});
