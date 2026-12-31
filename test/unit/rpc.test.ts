import { describe, expect, it } from "vitest";
import { isConnectRead, isEngineIoControlPost, type EngineIoRequestLike, type RpcRequestLike } from "../../src/core/rpc.js";
import { redactString } from "../../src/findings/redact.js";
import { HELD_AFTER_DISMISS, type Capture } from "../../src/core/types.js";
import { isAppWrite } from "../../src/findings/identity.js";
import { heldWrites } from "../../src/explorer/statechecks.js";

const request = (url: string, headers: Record<string, string>, method = "POST"): RpcRequestLike => ({
  method: () => method,
  url: () => url,
  headers: () => headers,
});

describe("isConnectRead", () => {
  it("recognizes standard ConnectRPC and gRPC-Web read methods", () => {
    expect(isConnectRead(request("http://app.test/memos.api.InstanceService/GetInstanceProfile", { "connect-protocol-version": "1", "content-type": "application/proto" }))).toBe(true);
    expect(isConnectRead(request("http://app.test/memos.api.InstanceService/BatchGetInstanceSettings", { "connect-protocol-version": "1", "content-type": "application/json" }))).toBe(true);
    expect(isConnectRead(request("http://app.test/memos.api.MemoService/ListMemos", { "content-type": "application/proto" }))).toBe(true);
    expect(isConnectRead(request("https://api.example.com/acme.v1.NoteService/List", { "content-type": "application/connect+json; charset=utf-8" }))).toBe(true);
    expect(isConnectRead(request("https://api.example.com/acme.v1.NoteService/GetNote", { "content-type": "application/grpc-web+proto" }))).toBe(true);
    expect(isConnectRead(request("https://api.example.com/rpc/acme.v1.NoteService/BatchGetNotes", { "Connect-Protocol-Version": "1" }))).toBe(true);
    expect(isConnectRead(request("https://api.example.com/acme.v1.OrgService/GetOrganization", { "connect-protocol-version": "1" }))).toBe(true);
    expect(isConnectRead(request("https://api.example.com/acme.v1.DeviceService/GetAndroidConfig", { "connect-protocol-version": "1" }))).toBe(true);
  });

  it("treats mutations, compound create/update names, non-RPC JSON POSTs, and non-POST methods as not Connect reads", () => {
    expect(isConnectRead(request("http://app.test/memos.api.UserService/CreateUser", { "connect-protocol-version": "1", "content-type": "application/proto" }))).toBe(false);
    expect(isConnectRead(request("http://app.test/memos.api.AuthService/RefreshToken", { "connect-protocol-version": "1", "content-type": "application/proto" }))).toBe(false);
    expect(isConnectRead(request("http://app.test/acme.v1.UserService/GetOrCreateUser", { "connect-protocol-version": "1", "content-type": "application/proto" }))).toBe(false);
    expect(isConnectRead(request("http://app.test/acme.v1.UserService/GetAndDeleteToken", { "connect-protocol-version": "1", "content-type": "application/proto" }))).toBe(false);
    expect(isConnectRead(request("http://app.test/acme.v1.CounterService/GetAndIncrementCounter", { "connect-protocol-version": "1", "content-type": "application/proto" }))).toBe(false);
    expect(isConnectRead(request("http://app.test/acme.v1.TravelService/Getaway", { "connect-protocol-version": "1", "content-type": "application/proto" }))).toBe(false);
    expect(isConnectRead(request("http://app.test/api.v1.Items/GetItems", { "content-type": "application/json" }))).toBe(false);
    expect(isConnectRead(request("http://app.test/InstanceService/GetProfile", { "connect-protocol-version": "1", "content-type": "application/proto" }))).toBe(false);
    expect(isConnectRead(request("http://app.test/memos.api.MemoService/ListMemos", { "connect-protocol-version": "1" }, "GET"))).toBe(false);
  });

  it("excludes rpcRead events from isAppWrite and heldWrites while keeping real Connect mutations", () => {
    const origin = "http://app.test";
    const listEvent = { method: "POST", url: `${origin}/memos.api.MemoService/ListMemos`, status: 200, resourceType: "fetch", rpcRead: true as const };
    const createEvent = { method: "POST", url: `${origin}/memos.api.MemoService/CreateMemo`, status: 200, resourceType: "fetch" };
    expect(isAppWrite(listEvent, origin)).toBe(false);
    expect(isAppWrite(createEvent, origin)).toBe(true);

    const capture: Capture = {
      pageErrors: [],
      consoleErrors: [],
      navigations: [],
      network: [
        { method: "POST", url: `${origin}/memos.api.MemoService/ListMemos`, failure: HELD_AFTER_DISMISS, resourceType: "fetch", rpcRead: true },
        { method: "POST", url: `${origin}/memos.api.MemoService/DeleteMemo`, failure: HELD_AFTER_DISMISS, resourceType: "fetch" },
      ],
    };
    expect(heldWrites(capture, origin).map((event) => event.url)).toEqual([`${origin}/memos.api.MemoService/DeleteMemo`]);
  });
});

describe("isEngineIoControlPost", () => {
  const eio = (
    url: string,
    postData: string | null,
    headers: Record<string, string> = { "content-type": "text/plain;charset=UTF-8" },
    method = "POST",
  ): EngineIoRequestLike => ({
    method: () => method,
    url: () => url,
    headers: () => headers,
    postData: () => postData,
  });

  it("recognizes Engine.IO v3 and v4 polling control packets and Socket.IO connect/disconnect frames", () => {
    const v4 = "http://app.test/socket.io/?EIO=4&transport=polling&sid=abc";
    const v3 = "http://app.test/socket.io/?EIO=3&transport=polling&sid=abc";
    expect(isEngineIoControlPost(eio(v4, "2"))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, "3"))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, "2\x1e3"))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, "40"))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, '40{"token":"x"}'))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, "40/admin,"))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, '40/admin,{"token":"x"}'))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, "41"))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, "41/admin,"))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, "41/admin"))).toBe(true);
    expect(isEngineIoControlPost(eio(v3, "1:2"))).toBe(true);
    expect(isEngineIoControlPost(eio(v3, "2:401:2"))).toBe(true);
    expect(isEngineIoControlPost(eio(v4, "2", {}))).toBe(true);
    expect(redactString("GET /socket.io/?EIO=4&transport=polling&sid=lv_secret99 -> 500")).toBe(
      "GET /socket.io/?EIO=4&transport=polling&sid=[redacted] -> 500",
    );
    expect(redactString("İstanbul GET /socket.io/?EIO=4&transport=polling&SID=lv_secret99 -> 500")).toBe(
      "İstanbul GET /socket.io/?EIO=4&transport=polling&SID=[redacted] -> 500",
    );
    expect(redactString("GET /items?sid=42 -> 500")).toBe("GET /items?sid=42 -> 500");
  });

  it("rejects Socket.IO events, unframed v3, missing sid, binary content types, and non-polling requests", () => {
    const v4 = "http://app.test/socket.io/?EIO=4&transport=polling&sid=abc";
    const v3 = "http://app.test/socket.io/?EIO=3&transport=polling&sid=abc";
    expect(isEngineIoControlPost(eio(v4, '42["createMonitor",{"name":"x"}]'))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, '2\x1e42["deleteMonitor",1]'))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, '43["ok"]'))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, '451-["upload",{"_placeholder":true}]'))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, '41/admin,{"extra":1}'))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, ""))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, null))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, "\x00\x01"))).toBe(false);
    expect(isEngineIoControlPost(eio(v3, "2"))).toBe(false);
    expect(isEngineIoControlPost(eio(v3, "9:2"))).toBe(false);
    expect(isEngineIoControlPost(eio("http://app.test/socket.io/?EIO=4&transport=polling", "2"))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, "2", { "content-type": "application/octet-stream" }))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, "2", { "content-type": "application/json" }))).toBe(false);
    expect(isEngineIoControlPost(eio("http://app.test/socket.io/?EIO=4&transport=websocket&sid=abc", "2"))).toBe(false);
    expect(isEngineIoControlPost(eio("http://app.test/api/items", "2"))).toBe(false);
    expect(isEngineIoControlPost(eio(v4, "2", { "content-type": "text/plain" }, "GET"))).toBe(false);
  });
});
