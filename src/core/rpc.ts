import type { RequestLike } from "./graphql.js";

/** The request methods that say whether a POST is a Connect or gRPC-Web read RPC. */
export type RpcRequestLike = Pick<RequestLike, "method" | "headers"> & {
  url(): string;
};

const READ_PREFIXES = ["BatchGet", "Get", "List"] as const;

/**
 * True when a PascalCase method suffix contains a compound conjunction ("Or" or "And") followed by
 * another PascalCase verb or noun (for example GetOrCreateUser, GetAndIncrementCounter), while
 * allowing ordinary nouns like GetOrganization or GetAndroidConfig.
 */
function hasCompoundVerb(suffix: string): boolean {
  for (const token of ["Or", "And"]) {
    let from = 0;
    for (;;) {
      const idx = suffix.indexOf(token, from);
      if (idx < 0) break;
      const after = idx + token.length;
      if (after < suffix.length && isAsciiUpper(suffix.charCodeAt(after))) return true;
      from = after;
    }
  }
  return false;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiUpper(code: number): boolean {
  return code >= 65 && code <= 90;
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isIdentifier(segment: string): boolean {
  if (segment.length === 0) return false;
  const first = segment.charCodeAt(0);
  if (!isAsciiLetter(first) && first !== 95) return false;
  for (let index = 1; index < segment.length; index += 1) {
    const code = segment.charCodeAt(index);
    if (!isAsciiLetter(code) && !isAsciiDigit(code) && code !== 95) return false;
  }
  return true;
}

function isPascalIdentifier(segment: string): boolean {
  if (segment.length === 0 || !isAsciiUpper(segment.charCodeAt(0))) return false;
  for (let index = 1; index < segment.length; index += 1) {
    const code = segment.charCodeAt(index);
    if (!isAsciiLetter(code) && !isAsciiDigit(code)) return false;
  }
  return true;
}

function headerValue(headers: Record<string, string>, wanted: string): string {
  const direct = headers[wanted];
  if (direct !== undefined) return direct;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return "";
}

function isConnectOrGrpcWeb(headers: Record<string, string>): boolean {
  if (headerValue(headers, "connect-protocol-version").trim().length > 0) return true;
  const mediaType = headerValue(headers, "content-type").split(";")[0]!.trim().toLowerCase();
  return (
    mediaType === "application/proto" ||
    mediaType === "application/protobuf" ||
    mediaType.startsWith("application/connect+") ||
    mediaType.startsWith("application/grpc-web")
  );
}

/**
 * True when a POST is a Connect or gRPC-Web RPC whose Protobuf service/method path names a standard
 * read method (Get*, List*, or BatchGet* per Google AIP-131/132/231).
 *
 * Used to keep read-only RPC polling out of the write ledger and submit-write attribution. Write
 * guards without --allow-writes still block these POSTs because Protobuf payloads carry no
 * wire-level side-effect-free guarantee (Connect uses HTTP GET for NO_SIDE_EFFECTS methods).
 */
export function isConnectRead(request: RpcRequestLike): boolean {
  if (request.method().toUpperCase() !== "POST") return false;
  if (!isConnectOrGrpcWeb(request.headers())) return false;
  let pathname: string;
  try {
    pathname = new URL(request.url()).pathname;
  } catch {
    return false;
  }
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length < 2) return false;
  const service = parts[parts.length - 2]!;
  const method = parts[parts.length - 1]!;
  if (!service.includes(".") || !service.split(".").every(isIdentifier)) return false;
  if (!isPascalIdentifier(method)) return false;
  const prefix = READ_PREFIXES.find((candidate) => method.startsWith(candidate));
  if (!prefix) return false;
  if (method.length > prefix.length && !isAsciiUpper(method.charCodeAt(prefix.length))) return false;
  return !hasCompoundVerb(method.slice(prefix.length));
}
