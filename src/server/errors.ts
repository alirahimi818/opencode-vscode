/**
 * Fehlerklassifikation für OpenCode-Server-Aufrufe.
 * Liefert anwendbare, lokalisierte Fehlertypen für die UI.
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
 * Strukturtyp für SDK-Aufruf-Ergebnisse (hey-api `RequestResult`),
 * damit diese Datei von VS Code und dem SDK entkoppelt bleibt.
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

/** Extrahiert `_tag`/`message` aus Named-Error-Formen (ggf. in Envelope). */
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
 * Klassifiziert jeden Fehler aus einem SDK-Aufruf oder Fetch in einen
 * anwendbaren ChatServerError.
 *
 * @param err Fehlerwert (SDK-RequestResult oder geworfener Fehler)
 * @param baseUrl für die „nicht erreichbar"-Meldung
 * @param locale für die lokalisierten Meldungen (Default Deutsch)
 */
export function classifyError(
  err: unknown,
  baseUrl: string,
  locale: Locale = "de"
): ChatServerError {
  // SDK-RequestResult mit error-Feld
  if (isRecord(err) && "error" in err && (err as SdkCallResult).error !== undefined) {
    const r = err as SdkCallResult;
    const status = r.response?.status;
    // Kein HTTP-Status: kein Server hat geantwortet. Ist die Ursache ein
    // echter Error oder String (z. B. TypeError "fetch failed"), wird sie
    // nach ihrem Inhalt klassifiziert (Transportfehler → unreachable).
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
