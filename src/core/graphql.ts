import { OperationTypeNode } from "graphql/language/ast.js";
import { Kind } from "graphql/language/kinds.js";
import { parse } from "graphql/language/parser.js";

/** The parts of a request that say what a GraphQL server would run. Playwright's `Request` has them. */
export interface RequestLike {
  method(): string;
  headers(): Record<string, string>;
  postData(): string | null;
}

function parseRequestOperations(request: RequestLike): OperationTypeNode[][] | undefined {
  if (request.method().toUpperCase() !== "POST") return undefined;
  const body = request.postData();
  if (!body) return undefined;
  const type = (request.headers()["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (type === "application/graphql") {
    const ops = parsedOperations(body, undefined);
    return ops ? [ops] : undefined;
  }
  if (type !== "application/json") return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return undefined;
  }
  const requests = Array.isArray(payload) ? payload : [payload];
  if (requests.length === 0) return undefined;
  const all: OperationTypeNode[][] = [];
  for (const item of requests) {
    if (!item || typeof item !== "object") return undefined;
    const { query, operationName } = item as { query?: unknown; operationName?: unknown };
    if (typeof query !== "string") return undefined;
    if (operationName !== undefined && operationName !== null && typeof operationName !== "string") return undefined;
    const ops = parsedOperations(query, operationName ?? undefined);
    if (!ops) return undefined;
    all.push(ops);
  }
  return all;
}

/** Whether a POST carries a parsed GraphQL operation document (query, mutation, or subscription). */
export function isGraphQLRequest(request: RequestLike): boolean {
  return parseRequestOperations(request) !== undefined;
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
  const operations = parseRequestOperations(request);
  return operations !== undefined && operations.every((ops) => ops.every((op) => op === OperationTypeNode.QUERY));
}

/** The operation types of the document that would run: the named operation, or all of them. */
function parsedOperations(document: string, operationName: string | undefined): OperationTypeNode[] | undefined {
  let definitions;
  try {
    definitions = parse(document, { noLocation: true }).definitions;
  } catch {
    return undefined;
  }
  const operations = definitions.flatMap((definition) => (definition.kind === Kind.OPERATION_DEFINITION ? [definition] : []));
  const run = operationName === undefined ? operations : operations.filter((operation) => operation.name?.value === operationName);
  return run.length > 0 ? run.map((operation) => operation.operation) : undefined;
}
