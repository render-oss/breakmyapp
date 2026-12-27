import { describe, expect, it } from "vitest";
import { isConnectRead, type RpcRequestLike } from "../../src/core/rpc.js";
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
