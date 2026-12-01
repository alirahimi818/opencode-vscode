import { describe, expect, it } from "vitest";
import { ChatServerError, classifyError } from "../../src/server/errors";

const URL = "http://127.0.0.1:4096";

describe("classifyError – SDK RequestResult (HTTP status)", () => {
  const sdkError = (status: number, named?: { _tag?: string; message?: string }) => ({
    error: named ?? {},
    response: { status }
  });

  it("401 with named error → auth, message and _tag kept", () => {
    const err = classifyError(
      sdkError(401, { _tag: "UnauthorizedError", message: "Authentication required" }),
      URL
    ) as ChatServerError;
    expect(err.code).toBe("auth");
    expect(err.status).toBe(401);
    expect(err.named).toBe("UnauthorizedError");
    expect(err.message).toBe("Authentication required");
  });

  it("403 → auth, fallback message when message is missing", () => {
    const err = classifyError(sdkError(403), URL) as ChatServerError;
    expect(err.code).toBe("auth");
    expect(err.message).toContain("Passwort"); // default locale "de"
  });

  it("named error in envelope {data:{_tag,message}} is unwrapped", () => {
    const err = classifyError(
      {
        error: { data: { _tag: "UnauthorizedError", message: "Authentication required" } },
        response: { status: 401 }
      },
      URL
    ) as ChatServerError;
    expect(err.code).toBe("auth");
    expect(err.named).toBe("UnauthorizedError");
    expect(err.message).toBe("Authentication required");
  });

  it("404 → not-found", () => {
    const err = classifyError(sdkError(404), URL) as ChatServerError;
    expect(err.code).toBe("not-found");
    expect(err.status).toBe(404);
  });

  it("400 → bad-request", () => {
    const err = classifyError(sdkError(400), URL) as ChatServerError;
    expect(err.code).toBe("bad-request");
  });

  it("409 → conflict", () => {
    const err = classifyError(
      sdkError(409, { message: "Session is busy" }),
      URL
    ) as ChatServerError;
    expect(err.code).toBe("conflict");
    expect(err.message).toBe("Session is busy");
  });

  it("500 → unknown with server message", () => {
    const err = classifyError(sdkError(500, { message: "internal boom" }), URL) as ChatServerError;
    expect(err.code).toBe("unknown");
    expect(err.message).toBe("internal boom");
  });

  it("RequestResult without response → unknown", () => {
    const err = classifyError({ error: { message: "something" } }, URL) as ChatServerError;
    expect(err.code).toBe("unknown");
    expect(err.message).toBe("something");
  });

  it("RequestResult with empty error and status → fallback message", () => {
    const err = classifyError(sdkError(503), URL) as ChatServerError;
    expect(err.code).toBe("unknown");
    expect(err.message).toContain("503");
  });
});

describe("classifyError – thrown errors", () => {
  it("fetch failed → unreachable with base URL", () => {
    const err = classifyError(new Error("fetch failed"), URL) as ChatServerError;
    expect(err.code).toBe("unreachable");
    expect(err.message).toContain(URL);
  });

  it("ECONNREFUSED → unreachable", () => {
    const err = classifyError(
      new Error("connect ECONNREFUSED 127.0.0.1:4096"),
      URL
    ) as ChatServerError;
    expect(err.code).toBe("unreachable");
  });

  it("ENOTFOUND → unreachable", () => {
    const err = classifyError(
      new Error("getaddrinfo ENOTFOUND opencode.local"),
      URL
    ) as ChatServerError;
    expect(err.code).toBe("unreachable");
  });

  it("AbortError → unreachable (Timeout)", () => {
    const e = new Error("The operation was aborted");
    e.name = "AbortError";
    const err = classifyError(e, URL) as ChatServerError;
    expect(err.code).toBe("unreachable");
    // German UI string (DE catalog)
    expect(err.message).toContain("Zeitüberschreitung");
  });

  it("timeout in message → unreachable", () => {
    const err = classifyError(new Error("request timed out"), URL) as ChatServerError;
    expect(err.code).toBe("unreachable");
  });

  it("text/html response → server-version", () => {
    const err = classifyError(
      new Error("Failed to parse JSON: unexpected token < in text/html"),
      URL
    ) as ChatServerError;
    expect(err.code).toBe("server-version");
    // German UI string (DE catalog)
    expect(err.message).toContain("aktualisieren");
  });

  it("other Error → unknown with original message", () => {
    const err = classifyError(new Error("boom"), URL) as ChatServerError;
    expect(err.code).toBe("unknown");
    expect(err.message).toBe("boom");
  });
});

describe("classifyError – other", () => {
  it("String text/html → server-version", () => {
    const err = classifyError("response was text/html", URL) as ChatServerError;
    expect(err.code).toBe("server-version");
  });

  it("other string → unknown", () => {
    const err = classifyError("whatever", URL) as ChatServerError;
    expect(err.code).toBe("unknown");
    expect(err.message).toBe("whatever");
  });

  it("null/undefined/NaN → unreachable", () => {
    for (const v of [null, undefined, NaN]) {
      const err = classifyError(v, URL) as ChatServerError;
      expect(err.code).toBe("unreachable");
      expect(err.message).toContain(URL);
    }
  });
});
