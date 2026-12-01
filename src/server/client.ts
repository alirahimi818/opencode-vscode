/**
 * OpenCode server client based on `@opencode-ai/sdk/v2`.
 *
 * Verified facts (server 2.3.0, SDK 1.19.6):
 * - Auth: HTTP Basic, username "opencode", password from SecretStorage.
 * - REST responses are either envelopes `{ location, data }` (location-scoped)
 *   or direct payloads; `payloadOf()` resolves both.
 * - 401 responses are named errors `{"_tag": "...", "message": "..."}` without an envelope.
 */
import { createOpencodeClient, OpencodeClient } from "@opencode-ai/sdk/v2/client";

export interface ServerOptions {
  baseUrl: string;
  /** Server password; without one, no auth header is sent. */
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
 * Extracts the actual payload from a server response:
 * - location envelope `{ location, data: T }` → `T`
 * - direct payload → unchanged
 *
 * Note: shapes like `SessionsResponse` (`{ data: [...], cursor }`) are *not*
 * envelopes and stay unchanged – the decision is based on the presence of
 * `location`, not `data`.
 */
export function payloadOf<T>(body: unknown): T {
  const b = body as { location?: unknown; data?: unknown } | null | undefined;
  if (b && typeof b === "object" && b.location !== undefined) {
    return b.data as T;
  }
  return body as T;
}

export function isEnvelope(body: unknown): boolean {
  return (
    !!body && typeof body === "object" && (body as { location?: unknown }).location !== undefined
  );
}
