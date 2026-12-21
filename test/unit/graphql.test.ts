import { describe, expect, it } from "vitest";
import { isGraphQLRead, isGraphQLRequest } from "../../src/core/graphql.js";

const request = (body: unknown, type = "application/json", method = "POST") => ({
  method: () => method,
  headers: (): Record<string, string> => (type ? { "content-type": type } : {}),
  postData: () => (body === null ? null : typeof body === "string" ? body : JSON.stringify(body)),
});

describe("isGraphQLRead", () => {
  it("passes a request whose operations are all queries", () => {
    expect(isGraphQLRead(request({ query: "query Projects { projects { id } }" }))).toBe(true);
    expect(isGraphQLRead(request({ query: "{ me { id } }" }))).toBe(true);
    expect(isGraphQLRead(request({ query: "query A { a } query B { b }" }))).toBe(true);
    expect(isGraphQLRead(request({ query: "query A { a } fragment F on T { b }", operationName: null }))).toBe(true);
    expect(isGraphQLRead(request({ query: "{ a }", variables: {} }, "application/json; charset=utf-8"))).toBe(true);
    expect(isGraphQLRead(request("query A { a }", "application/graphql"))).toBe(true);
  });

  it("runs only the operation the request names", () => {
    const document = "query Owner { owner } mutation Rename { rename }";
    expect(isGraphQLRead(request({ query: document, operationName: "Owner" }))).toBe(true);
    expect(isGraphQLRead(request({ query: document, operationName: "Rename" }))).toBe(false);
    expect(isGraphQLRead(request({ query: document }))).toBe(false);
    expect(isGraphQLRead(request({ query: document, operationName: "Missing" }))).toBe(false);
    expect(isGraphQLRead(request({ query: document, operationName: 1 }))).toBe(false);
  });

  it("blocks a mutation or a subscription", () => {
    expect(isGraphQLRead(request({ query: "mutation { rename }" }))).toBe(false);
    expect(isGraphQLRead(request({ query: "subscription { events }" }))).toBe(false);
    expect(isGraphQLRead(request("mutation { rename }", "application/graphql"))).toBe(false);
  });

  it("passes a batch only when every request in it reads", () => {
    expect(isGraphQLRead(request([{ query: "{ a }" }, { query: "query B { b }" }]))).toBe(true);
    expect(isGraphQLRead(request([{ query: "{ a }" }, { query: "mutation { b }" }]))).toBe(false);
    expect(isGraphQLRead(request([]))).toBe(false);
  });

  it("blocks what it can't read: a persisted query, another body, or another method", () => {
    expect(isGraphQLRead(request({ extensions: { persistedQuery: { version: 1, sha256Hash: "a".repeat(64) } } }))).toBe(false);
    expect(isGraphQLRead(request({ id: "a".repeat(64) }))).toBe(false);
    expect(isGraphQLRead(request("query=%7B%20a%20%7D", "application/x-www-form-urlencoded"))).toBe(false);
    expect(isGraphQLRead(request("--x\r\nContent-Disposition: form-data; name=\"operations\"\r\n\r\n{\"query\":\"{ a }\"}\r\n--x--", "multipart/form-data; boundary=x"))).toBe(false);
    expect(isGraphQLRead(request({ query: "{ a }" }, "text/plain"))).toBe(false);
    expect(isGraphQLRead(request({ query: "{ a }" }, ""))).toBe(false);
    expect(isGraphQLRead(request("{ query: ", "application/json"))).toBe(false);
    expect(isGraphQLRead(request({ query: "{ a " }))).toBe(false);
    expect(isGraphQLRead(request({ query: "fragment F on T { a }" }))).toBe(false);
    expect(isGraphQLRead(request(null))).toBe(false);
    expect(isGraphQLRead(request({ query: "{ a }" }, "application/json", "PUT"))).toBe(false);

    expect(isGraphQLRequest(request({ query: "mutation { rename }" }))).toBe(true);
    expect(isGraphQLRequest(request({ query: "{ a }" }))).toBe(true);
    expect(isGraphQLRequest(request("mutation { rename }", "application/graphql"))).toBe(true);
    expect(isGraphQLRequest(request({ email: "a@b.c" }))).toBe(false);
    expect(isGraphQLRequest(request({ extensions: { persistedQuery: { version: 1, sha256Hash: "a".repeat(64) } } }))).toBe(false);
  });
});
