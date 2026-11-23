import { OperationTypeNode } from "graphql/language/ast.js";
import { Kind } from "graphql/language/kinds.js";
import { parse } from "graphql/language/parser.js";

/** The parts of a request that say what a GraphQL server would run. Playwright's `Request` has them. */
export interface RequestLike {
  method(): string;
  headers(): Record<string, string>;
  postData(): string | null;
}

/**
 * Whether a POST is a GraphQL request that only reads: every operation the server will run is a
 * `query`, as the GraphQL spec defines it. A run without --allow-writes lets these through, since a
 * GraphQL application reads its data with them, and they are not writes for the write ledger either.
 *
 * The body is an `application/json` request (`{ query, operationName }`) or a JSON array of them,
 * every one of which must only read, or an `application/graphql` document. When the request names an
 * operation, only that one runs; otherwise every operation in the document must be a query, and the
 * `{ ... }` shorthand is one. Anything else is a write: a mutation or subscription, a persisted query
 * sent by its hash alone (its type can't be known), a multipart or form body, or one that doesn't parse.
 */
export function isGraphQLRead(request: RequestLike): boolean {
  if (request.method().toUpperCase() !== "POST") return false;
  const body = request.postData();
  if (!body) return false;
  const type = (request.headers()["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (type === "application/graphql") return onlyQueries(body, undefined);
  if (type !== "application/json") return false;
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return false;
  }
  const requests = Array.isArray(payload) ? payload : [payload];
  return requests.length > 0 && requests.every((item) => {
    if (!item || typeof item !== "object") return false;
    const { query, operationName } = item as { query?: unknown; operationName?: unknown };
    if (typeof query !== "string") return false;
    if (operationName !== undefined && operationName !== null && typeof operationName !== "string") return false;
    return onlyQueries(query, operationName ?? undefined);
  });
}

/** Whether every operation of the document that would run is a query: the named one, or all of them. */
function onlyQueries(document: string, operationName: string | undefined): boolean {
  let definitions;
  try {
    definitions = parse(document, { noLocation: true }).definitions;
  } catch {
    return false;
  }
  const operations = definitions.flatMap((definition) => (definition.kind === Kind.OPERATION_DEFINITION ? [definition] : []));
  const run = operationName === undefined ? operations : operations.filter((operation) => operation.name?.value === operationName);
  return run.length > 0 && run.every((operation) => operation.operation === OperationTypeNode.QUERY);
}
