import net from "node:net";
import { describe, expect, it } from "vitest";
import { connectionError, isConnectionError, originAnswers } from "../../src/core/outage.js";

describe("connection errors", () => {
  it("tells a server that cannot be reached from a page that fails", () => {
    for (const error of ["net::ERR_CONNECTION_REFUSED", "net::ERR_CONNECTION_RESET", "net::ERR_NAME_NOT_RESOLVED", "net::ERR_EMPTY_RESPONSE"]) expect(isConnectionError(error)).toBe(true);
    for (const error of ["net::ERR_TOO_MANY_REDIRECTS", "net::ERR_ABORTED", "net::ERR_CERT_AUTHORITY_INVALID", "500", undefined]) expect(isConnectionError(error)).toBe(false);
  });

  it("reads the error from the check of a failed load or request", () => {
    expect(connectionError({ assertion: { kind: "http_status", method: "GET", url: "http://app.test/", value: "net::ERR_CONNECTION_REFUSED" } })).toBe("net::ERR_CONNECTION_REFUSED");
    expect(connectionError({ assertion: { kind: "http_status", method: "GET", url: "http://app.test/", value: "500" } })).toBeUndefined();
    expect(connectionError({ assertion: { kind: "visible_text", value: "ERR_CONNECTION_REFUSED" } })).toBeUndefined();
    expect(connectionError({})).toBeUndefined();
  });
});

describe("originAnswers", () => {
  it("is true while a server listens and false after it closes", async () => {
    const server = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    expect(await originAnswers(origin, 1)).toBe(true);
    await new Promise((resolve) => server.close(resolve));
    expect(await originAnswers(origin, 2, 10)).toBe(false);
  });

  it("waits for a server that comes back, as a dev server does when it restarts", async () => {
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as net.AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));
    const server = net.createServer((socket) => socket.end());
    setTimeout(() => server.listen(port, "127.0.0.1"), 150);
    try {
      expect(await originAnswers(`http://127.0.0.1:${port}`, 5, 100)).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
