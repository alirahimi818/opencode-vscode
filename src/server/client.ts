/**
 * OpenCode-Server-Client auf Basis von `@opencode-ai/sdk/v2`.
 *
 * Verifizierte Fakten (Server 2.3.0, SDK 1.19.6):
 * - Auth: HTTP Basic, Username "opencode", Passwort aus SecretStorage.
 * - REST-Antworten sind teils Envelopes `{ location, data }` (Location-scoped)
 *   oder direkte Payloads; `payloadOf()` löst beide auf.
 * - 401-Antwörte sind Named Errors `{"_tag": "...", "message": "..."}` ohne Envelope.
 */
import { createOpencodeClient, OpencodeClient } from "@opencode-ai/sdk/v2/client";

export interface ServerOptions {
  baseUrl: string;
  /** Server-Passwort; ohne Passwort wird kein Auth-Header gesendet. */
  password?: string;
}

export function buildAuthHeader(password: string): string {
  return "Basic " + Buffer.from("opencode:" + password, "utf8").toString("base64");
}

export function buildClient(options: ServerOptions): OpencodeClient {
  const headers: Record<string, string> = {};
  if (options.password) {
    headers.Authorization = buildAuthHeader(options.password);
  }
  return createOpencodeClient({
    baseUrl: options.baseUrl,
    headers: Object.keys(headers).length > 0 ? headers : undefined
  });
}

/**
 * Löst die eigentliche Payload aus einer Server-Antwort auf:
 * - Location-Envelope `{ location, data: T }` → `T`
 * - direkter Payload → unverändert
 *
 * Beachte: Shapes wie `SessionsResponse` (`{ data: [...], cursor }`) sind
 * *keine* Envelopes und bleiben unverändert – die Entscheidung basiert auf
 * dem Vorhandensein von `location`, nicht von `data`.
 */
export function payloadOf<T>(body: unknown): T {
  const b = body as { location?: unknown; data?: unknown } | null | undefined;
  if (b && typeof b === "object" && b.location !== undefined) {
    return b.data as T;
  }
  return body as T;
}

/** True, wenn der Body eine Location-Envelope ist. */
export function isEnvelope(body: unknown): boolean {
  return (
    !!body && typeof body === "object" && (body as { location?: unknown }).location !== undefined
  );
}
