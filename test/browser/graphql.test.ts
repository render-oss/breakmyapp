import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { parse } from "graphql/language/parser.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunResult } from "../../src/core/run.js";
import { verifyFinding } from "../../src/findings/verify.js";
import { runAgainst } from "../helpers/run.js";

// A GraphQL application reads its data with POSTs. Without --allow-writes, a POST whose operations
// are all queries goes through, and one that could run a mutation (or whose operations can't be
// known) is blocked. The API is on another origin, as many GraphQL applications' are, and one query
// goes to the application's own origin, where the write ledger would list a write.
const OFFSET = Number(process.env.BMA_PORT_OFFSET ?? 0);
const APP_PORT = 4731 + OFFSET;
const API_PORT = 4732 + OFFSET;
const APP = `http://127.0.0.1:${APP_PORT}`;
const API = `http://127.0.0.1:${API_PORT}/graphql`;

const PROJECTS = "query Projects { projects { name owner { name } } }";
const RENAME = 'mutation Rename { rename(name: "Beta") { name } }';
const SHARE = "mutation Share { share { name } }";
const LEAVE = "mutation Leave { leave }";

const page = `<!doctype html><html lang="en"><title>Projects</title><main><h1>Projects</h1>
<ul id="projects"><li>Loading</li></ul>
<p id="owner"></p><p id="status"></p>
<button type="button" id="show">Show owner</button>
<button type="button" id="rename">Rename</button>
<button type="button" id="contact">Load contact</button>
<button type="button" id="refresh">Refresh all</button>
<button type="button" id="cached">Load cached</button>
<button type="button" id="share">Share</button>
<button type="button" id="leave">Leave</button>
</main>
<script>
const gql = (body, url = "${API}") => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((response) => response.json());
const say = (text) => () => { document.getElementById("status").textContent = text; };
let projects;
gql({ query: ${JSON.stringify(PROJECTS)} }).then(({ data }) => {
  projects = data.projects;
  document.getElementById("projects").innerHTML = projects.map((project) => "<li>" + project.name + "</li>").join("");
});
// A real bug, seen only with the data the load query brings: the owner's name is null.
document.getElementById("show").addEventListener("click", () => {
  document.getElementById("owner").textContent = projects[0].owner.name.toUpperCase();
});
document.getElementById("rename").addEventListener("click", () => gql({ query: ${JSON.stringify(RENAME)} }).then(say("Renamed"), say("Not renamed")));
// One document with a query and a mutation; operationName selects the query, so only it runs.
document.getElementById("contact").addEventListener("click", () =>
  gql({ query: ${JSON.stringify(`query Contact { contact } ${RENAME}`)}, operationName: "Contact" }, "/graphql").then(({ data }) => say("Contact: " + data.contact)()));
document.getElementById("refresh").addEventListener("click", () =>
  gql([{ query: ${JSON.stringify(PROJECTS)} }, { query: ${JSON.stringify(RENAME)} }]).then(say("Refreshed"), say("Not refreshed")));
document.getElementById("cached").addEventListener("click", () =>
  gql({ operationName: "Cached", extensions: { persistedQuery: { version: 1, sha256Hash: "${"a".repeat(64)}" } } }).then(say("Cached"), say("Not cached")));
// Correct: Cancel sends no mutation. The page reloads its list either way, as a client that refetches does.
document.getElementById("share").addEventListener("click", () => {
  if (confirm("Share Alpha with the team?")) gql({ query: ${JSON.stringify(SHARE)} });
  gql({ query: ${JSON.stringify(PROJECTS)} }, "/graphql");
});
// A real bug: Cancel sends the mutation all the same, to the application's own origin.
document.getElementById("leave").addEventListener("click", () => {
  confirm("Leave the team?");
  gql({ query: ${JSON.stringify(LEAVE)} }, "/graphql");
});
</script></html>`;

/** The operations a GraphQL request would run, as "query Name" or "mutation Name", or "persisted" when it names none. */
function operations(body: string): string[] {
  const payload = JSON.parse(body) as unknown;
  return (Array.isArray(payload) ? payload : [payload]).flatMap((item: { query?: string; operationName?: string }) => {
    if (!item.query) return ["persisted"];
    return parse(item.query).definitions.flatMap((definition) =>
      definition.kind === "OperationDefinition" && (!item.operationName || definition.name?.value === item.operationName) ? [`${definition.operation} ${definition.name?.value}`] : [],
    );
  });
}

const read = (request: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => resolve(body));
  });

describe("without --allow-writes, a GraphQL query goes through and a mutation does not", () => {
  const received: string[] = [];
  const servers: Server[] = [];
  let result: RunResult & { log: string };

  beforeAll(async () => {
    const graphql = async (request: IncomingMessage, response: ServerResponse) => {
      const cors = { "access-control-allow-origin": APP, "access-control-allow-headers": "content-type" };
      if (request.method === "OPTIONS") {
        response.writeHead(204, cors);
        return response.end();
      }
      const ran = operations(await read(request));
      received.push(...ran);
      const data = ran.includes("query Contact") ? { contact: "ada@example.com" } : { projects: [{ name: "Alpha", owner: { name: null } }] };
      response.writeHead(200, { ...cors, "content-type": "application/json" });
      response.end(JSON.stringify({ data }));
    };
    servers.push(
      createServer((request, response) => {
        if (request.url === "/graphql") return void graphql(request, response);
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(page);
      }),
      createServer((request, response) => void graphql(request, response)),
    );
    const listen = (server: Server, port: number) => new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    await listen(servers[0]!, APP_PORT);
    await listen(servers[1]!, API_PORT);
    result = await runAgainst(`${APP}/`, { allowWrites: false, verbose: true, maxPages: 1 });
  });

  afterAll(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  });

  it("lets the queries reach the server and no mutation", () => {
    expect(received).toContain("query Projects");
    expect(received).toContain("query Contact");
    expect(received.filter((operation) => !operation.startsWith("query "))).toEqual([]);
  });

  it("tests the page its load query reads", () => {
    expect(result.log).not.toMatch(/not tested: loading the page/);
    expect(result.summary.score.pages).toBe(1);
    expect(result.log).not.toMatch(/not tested: clicking "Load contact"/);
  });

  it("blocks a mutation, a batch with one in it, and a persisted query, and counts each action as not tested", () => {
    const untested = result.log.split("\n").filter((line) => line.includes("not tested:"));
    for (const button of ["Rename", "Refresh all", "Load cached"]) {
      expect(untested.some((line) => line.includes(`"${button}"`) && line.includes(`POST 127.0.0.1:${API_PORT}/graphql`))).toBe(true);
    }
    expect(result.summary.notTested?.count).toBe(3);
  });

  it("finds and confirms the bug that needs the query's data, and verify replays it without writes", async () => {
    const bug = result.findings.find((finding) => finding.title.includes("Show owner"));
    expect(bug?.status).toBe("confirmed");
    const verified = await verifyFinding(bug!, result.dir, { blockWrites: true });
    expect(verified.status).toBe("broken");
    expect(received.filter((operation) => !operation.startsWith("query "))).toEqual([]);
  });

  it("reports a dismissed confirm that still sends a mutation, and not one whose page then only reads", () => {
    const dismissed = result.findings.filter((finding) => finding.title.startsWith("Dismissing"));
    expect(dismissed.map((finding) => `${finding.status} ${finding.title}`)).toEqual([`confirmed Dismissing "Leave the team?" still sends POST /graphql`]);
  });

  it("keeps the query to the application's own origin out of the write ledger", () => {
    expect(received).toContain("query Contact");
    expect(result.ledger.writes).toEqual([]);
  });
});
