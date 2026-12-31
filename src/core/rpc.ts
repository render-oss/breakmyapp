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

/** The request methods that say whether a POST is an Engine.IO HTTP long-polling control packet. */
export type EngineIoRequestLike = {
  method(): string;
  url(): string;
  headers(): Record<string, string>;
  postData(): string | null;
};

const ENGINE_IO_TRANSPORT_PACKETS = new Set(["0", "1", "2", "3", "5", "6", "2probe", "3probe"]);

function isEngineIoTextContentType(headers: Record<string, string>): boolean {
  const raw = headerValue(headers, "content-type");
  if (!raw) return true;
  const mediaType = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "" || mediaType === "text/plain";
}

function isValidJsonObject(raw: string): boolean {
  if (!raw.startsWith("{") || !raw.endsWith("}")) return false;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function isEngineIoControlPacket(packet: string): boolean {
  if (ENGINE_IO_TRANSPORT_PACKETS.has(packet)) return true;
  if (packet.startsWith("40") || packet.startsWith("41")) {
    const isConnect = packet.startsWith("40");
    let rest = packet.slice(2);
    if (rest.length === 0) return true;
    if (rest.startsWith("/")) {
      const comma = rest.indexOf(",");
      if (comma < 0) return !rest.includes("{") && !rest.includes("[") && !rest.includes(" ");
      const namespace = rest.slice(0, comma);
      if (namespace.includes("{") || namespace.includes("[") || namespace.includes(" ")) return false;
      rest = rest.slice(comma + 1);
      if (rest.length === 0) return true;
      if (!isConnect) return false;
    }
    return isConnect && isValidJsonObject(rest);
  }
  return false;
}

function parseEngineIoV3Packets(body: string): string[] | undefined {
  const packets: string[] = [];
  let pos = 0;
  while (pos < body.length) {
    const nextColon = body.indexOf(":", pos);
    if (nextColon <= pos) return undefined;
    for (let index = pos; index < nextColon; index += 1) {
      if (!isAsciiDigit(body.charCodeAt(index))) return undefined;
    }
    const len = Number(body.slice(pos, nextColon));
    if (!Number.isSafeInteger(len) || len <= 0) return undefined;
    const start = nextColon + 1;
    const end = start + len;
    if (end > body.length) return undefined;
    packets.push(body.slice(start, end));
    pos = end;
  }
  return packets.length > 0 ? packets : undefined;
}

/**
 * True when a POST is a validly framed Engine.IO v3/v4 HTTP long-polling transport control frame
 * (open/close/ping/pong/upgrade/noop or Socket.IO namespace connect/disconnect `40`/`41`) carrying
 * an active session ID (`sid`) and text/plain content type, with no application `EVENT` (`42`),
 * `ACK` (`43`), or binary (`45`/`46`) frames.
 *
 * Used to exclude transport heartbeats and handshakes from `writes.json`, submit-write attribution,
 * and dismissed-confirm noise while keeping write-guard blocking without `--allow-writes` aligned
 * with SPEC.md.
 */
export function isEngineIoControlPost(request: EngineIoRequestLike): boolean {
  if (request.method().toUpperCase() !== "POST") return false;
  if (!isEngineIoTextContentType(request.headers())) return false;
  let parsed: URL;
  try {
    parsed = new URL(request.url());
  } catch {
    return false;
  }
  if (parsed.searchParams.get("transport") !== "polling") return false;
  const eio = parsed.searchParams.get("EIO");
  if (eio !== "3" && eio !== "4") return false;
  const sid = parsed.searchParams.get("sid");
  if (!sid || sid.trim().length === 0) return false;
  const body = request.postData();
  if (!body || body.length === 0) return false;
  for (let index = 0; index < body.length; index += 1) {
    const code = body.charCodeAt(index);
    if (code < 32 && code !== 30 && code !== 9 && code !== 10 && code !== 13) return false;
  }
  const packets = eio === "4" ? body.split("\x1e") : parseEngineIoV3Packets(body);
  if (!packets || packets.length === 0) return false;
  return packets.every((packet) => packet.length > 0 && isEngineIoControlPacket(packet));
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
