/**
 * Model providers and their sign-in (server 2.4.3 `/api/integration`, live
 * verified): raw server JSON → protocol views. No vscode import.
 *
 * Method mapping: `key` without a form → API key field; `oauth` without a
 * form → browser sign-in; everything with extra questions (form), `external`
 * and `command` → one "terminal" entry (`opencode auth login` asks them);
 * `env` → the variable names as a hint. Credential infos carry no secrets
 * (`Connection.CredentialInfo`: id, label, method, status).
 */
import type { ProviderAuthView, ProviderMethodView, ProviderView } from "../protocol";

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function str(x: unknown): string {
  return typeof x === "string" ? x : "";
}

function hasForm(m: Record<string, unknown>): boolean {
  return Array.isArray(m.form) && m.form.length > 0;
}

function methodsOf(raw: unknown[]): { methods: ProviderMethodView[]; envNames: string[] } {
  const methods: ProviderMethodView[] = [];
  const envNames: string[] = [];
  let terminal: string | undefined;
  for (const m of raw) {
    if (!isRecord(m)) continue;
    const label = str(m.label);
    if (m.type === "env") {
      if (Array.isArray(m.names)) {
        for (const n of m.names) if (typeof n === "string" && n) envNames.push(n);
      }
    } else if (m.type === "key" && !hasForm(m)) {
      methods.push(label ? { kind: "key", label } : { kind: "key" });
    } else if (m.type === "oauth" && !hasForm(m) && str(m.id)) {
      methods.push({ kind: "oauth", id: str(m.id), label: label || str(m.id) });
    } else if (
      m.type === "key" ||
      m.type === "oauth" ||
      m.type === "external" ||
      m.type === "command"
    ) {
      terminal ??= label || str(m.type);
    }
  }
  if (terminal !== undefined) methods.push({ kind: "terminal", label: terminal });
  return { methods, envNames };
}

/**
 * `GET /api/integration` body → providers. `modelProviders` = provider IDs
 * with models in the current catalog (config, env or sign-in). Sorted:
 * signed in / usable first, then by name.
 */
export function toProviderViews(
  body: unknown,
  modelProviders: ReadonlySet<string>
): ProviderView[] {
  const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
  const out: ProviderView[] = [];
  for (const p of list) {
    if (!isRecord(p) || !str(p.id)) continue;
    // MCP server sign-ins (`metadata.source: "mcp"`, live 2.4.3) belong to
    // the MCP tab, not to the model providers.
    if (isRecord(p.metadata) && p.metadata.source === "mcp") continue;
    const id = str(p.id);
    const { methods, envNames } = methodsOf(Array.isArray(p.methods) ? p.methods : []);
    const credentials: ProviderView["credentials"] = [];
    for (const c of Array.isArray(p.connections) ? p.connections : []) {
      if (!isRecord(c) || c.type !== "credential" || !str(c.id)) continue;
      const status = isRecord(c.status) ? c.status : undefined;
      credentials.push({
        id: str(c.id),
        label: str(c.label),
        method: str(c.method),
        ...(status && status.status === "needs_auth"
          ? { needsAuth: str(status.message) || "needs_auth" }
          : {})
      });
    }
    out.push({
      id,
      name: str(p.name) || id,
      credentials,
      envNames,
      hasModels: modelProviders.has(id),
      methods
    });
  }
  const rank = (p: ProviderView): number => (p.credentials.length > 0 ? 0 : p.hasModels ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** `POST …/connect/oauth` body → attempt (status pending). */
export function toOAuthAttempt(body: unknown, providerID: string): ProviderAuthView | undefined {
  const d = isRecord(body) && isRecord(body.data) ? body.data : undefined;
  if (!d || !str(d.attemptID) || !str(d.url)) return undefined;
  return {
    providerID,
    attemptID: str(d.attemptID),
    url: str(d.url),
    instructions: str(d.instructions),
    mode: d.mode === "code" ? "code" : "auto",
    status: "pending"
  };
}

/** `GET …/connect/oauth/{attemptID}` body → status. */
export function toAttemptStatus(body: unknown): {
  status: "pending" | "complete" | "failed";
  message?: string;
} {
  const d = isRecord(body) && isRecord(body.data) ? body.data : undefined;
  if (d?.status === "complete") return { status: "complete" };
  if (d?.status === "failed") {
    return { status: "failed", ...(str(d.message) ? { message: str(d.message) } : {}) };
  }
  return { status: "pending" };
}
