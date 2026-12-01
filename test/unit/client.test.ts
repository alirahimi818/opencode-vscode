import { describe, expect, it } from "vitest";
import { buildAuthHeader, buildClient, isEnvelope, payloadOf } from "../../src/server/client";

describe("buildAuthHeader", () => {
  it("builds HTTP Basic with username 'opencode'", () => {
    // base64("opencode:secret")
    expect(buildAuthHeader("secret")).toBe("Basic b3BlbmNvZGU6c2VjcmV0");
  });

  it("encodes special characters (slashes, underscores) correctly", () => {
    // base64("opencode:ab/_-+=")
    expect(buildAuthHeader("ab/_-+=")).toBe("Basic b3BlbmNvZGU6YWIvXy0rPQ==");
  });
});

describe("buildClient", () => {
  it("returns a client with the v2 API", () => {
    const client = buildClient({ baseUrl: "http://127.0.0.1:4096", password: "pw" });
    expect(client).toBeTruthy();
    expect(client.v2).toBeTruthy();
    expect(client.v2.session).toBeTruthy();
    expect(typeof client.v2.event.subscribe).toBe("function");
  });

  it("returns a client without password", () => {
    const client = buildClient({ baseUrl: "http://127.0.0.1:4096" });
    expect(client.v2.model.list).toBeTypeOf("function");
  });
});

describe("payloadOf", () => {
  it("unwraps the location envelope {location, data}", () => {
    const body = {
      location: { directory: "/home/ali/dev", workspaceID: "ws_1" },
      data: { id: "ses_1", title: "Chat" }
    };
    expect(payloadOf(body)).toEqual({ id: "ses_1", title: "Chat" });
  });

  it("leaves SessionsResponse {data: [...], cursor} unchanged", () => {
    const body = { data: [{ id: "ses_1" }, { id: "ses_2" }], cursor: "abc" };
    expect(payloadOf(body)).toBe(body);
  });

  it("leaves direct payloads unchanged", () => {
    const obj = { id: "ses_1" };
    expect(payloadOf(obj)).toBe(obj);
    expect(payloadOf("string")).toBe("string");
    expect(payloadOf(42)).toBe(42);
    expect(payloadOf(null)).toBe(null);
    expect(payloadOf(undefined)).toBe(undefined);
  });
});

describe("isEnvelope", () => {
  it("true only when a 'location' field is present", () => {
    expect(isEnvelope({ location: {}, data: 1 })).toBe(true);
    expect(isEnvelope({ location: null, data: 1 })).toBe(true); // location !== undefined
    expect(isEnvelope({ data: [1, 2], cursor: "x" })).toBe(false);
    expect(isEnvelope({})).toBe(false);
    expect(isEnvelope(null)).toBe(false);
    expect(isEnvelope("x")).toBe(false);
  });
});
