/**
 * Error classification for OpenCode server calls.
 * Produces actionable, localized error types for the UI.
 */
import { t, type Locale } from "../i18n";

export type ChatServerErrorCode =
  "unreachable" | "auth" | "server-version" | "not-found" | "bad-request" | "conflict" | "unknown";

export class ChatServerError extends Error {
  constructor(
    readonly code: ChatServerErrorCode,
    message: string,
    readonly status?: number,
    readonly named?: string
  ) {
    super(message);
    this.name = "ChatServerError";
  }
}

/**
 * Structural type for SDK call results (hey-api `RequestResult`), keeping
 * this file decoupled from VS Code and the SDK.
 */
export interface SdkCallResult {
  data?: unknown;
  error?: unknown;
  response?: { status: number; statusText?: string } | null;
  request?: unknown;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null;
}

/** Extracts `_tag`/`message` from named-error shapes (possibly enveloped). */
function namedErrorFields(x: unknown): { tag?: string; message?: string } {
  if (!isRecord(x)) return {};
  const candidates = [x, (x as { data?: unknown }).data].filter(isRecord);
  for (const c of candidates) {
    const tag = typeof c._tag === "string" ? c._tag : undefined;
    const message = typeof c.message === "string" ? c.message : undefined;
    if (tag || message) return { tag, message };
  }
  return {};
}

/**
 * Classifies any error from an SDK call or fetch as a ChatServerError.
 * @param err error value (SDK RequestResult or thrown error)
 * @param baseUrl for the "unreachable" message
 * @param locale for the localized messages (default German)
 */
export function classifyError(
  err: unknown,
  baseUrl: string,
  locale: Locale = "de"
): ChatServerError {
  // SDK RequestResult with an error field
  if (isRecord(err) && "error" in err && (err as SdkCallResult).error !== undefined) {
    const r = err as SdkCallResult;
    const status = r.response?.status;
    // No HTTP status: no server answered. If the cause is a real Error or
    // string (e.g. TypeError "fetch failed"), classify it by its content
    // (transport error → unreachable).
    if (typeof status !== "number" && (r.error instanceof Error || typeof r.error === "string")) {
      return classifyError(r.error, baseUrl, locale);
    }
    const { tag, message } = namedErrorFields(r.error);
    switch (status) {
      case 401:
      case 403:
        return new ChatServerError("auth", message || t(locale, "errAuth"), status, tag);
      case 404:
        return new ChatServerError("not-found", message || t(locale, "errNotFound"), status, tag);
      case 400:
        return new ChatServerError(
          "bad-request",
          message || t(locale, "errBadRequest"),
          status,
          tag
        );
      case 409:
        return new ChatServerError("conflict", message || t(locale, "errConflict"), status, tag);
      default:
        return new ChatServerError(
          "unknown",
          message || t(locale, "errHttp", { status: status ?? "?" }),
          status,
          tag
        );
    }
  }

  if (err instanceof Error) {
    const msg = err.message;
    if (msg.includes("text/html")) {
      return new ChatServerError("server-version", t(locale, "errServerVersionUpdate"));
    }
    if (err.name === "AbortError" || /timeout|timed out/i.test(msg)) {
      return new ChatServerError("unreachable", t(locale, "errTimeout", { url: baseUrl }));
    }
    if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN/i.test(msg)) {
      return new ChatServerError("unreachable", t(locale, "errUnreachable", { url: baseUrl }));
    }
    return new ChatServerError("unknown", msg);
  }

  if (typeof err === "string" && err.length > 0) {
    if (/text\/html/.test(err)) {
      return new ChatServerError("server-version", t(locale, "errServerVersion"));
    }
    return new ChatServerError("unknown", err);
  }

  return new ChatServerError("unreachable", t(locale, "errUnreachable", { url: baseUrl }));
}
