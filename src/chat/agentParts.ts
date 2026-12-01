/**
 * Erkennung von Subagent-Starts, Subagent-Ergebnissen und Aufgabenlisten
 * in Tool-Aufrufen bzw. Nachrichten. vscode-frei, rein (unit-testbar).
 *
 * Live verifiziert an der Historie (Server 2.3.x):
 * - Tool `subagent`: `input { agent, description, prompt }`; der Aufruf kehrt
 *   sofort zurück (Subagent läuft im Hintergrund), `metadata.sessionID` bzw.
 *   der Text „(sessionID: ses_…)“ nennt die Kind-Session (`parentID` = Eltern).
 * - Ergebnis: synthetic-Nachricht mit
 *   `metadata { source: "subagent", childID, agent, state }`.
 * - Tool `todowrite`: `input { todos: [{ content, status }] }`.
 */
import type { SubagentInfo, SubagentResult, TodoItem, ToolFileDiff } from "../protocol";

/** Höchstlänge eines Patches pro Datei, der ans Webview geht (Zeichen). */
const MAX_TOOL_PATCH = 20000;

/**
 * Dateiänderungen eines Tool-Aufrufs aus `metadata.files` (edit/patch;
 * `{ file, patch, status, additions, deletions }`). undefined = keine.
 */
export function fileDiffsOf(metadata: unknown): ToolFileDiff[] | undefined {
  if (typeof metadata !== "object" || metadata === null) return undefined;
  const files = (metadata as { files?: unknown }).files;
  if (!Array.isArray(files)) return undefined;
  const out: ToolFileDiff[] = [];
  for (const f of files) {
    if (typeof f !== "object" || f === null) continue;
    const r = f as Record<string, unknown>;
    if (typeof r.file !== "string" || r.file === "" || typeof r.patch !== "string") continue;
    const truncated = r.patch.length > MAX_TOOL_PATCH;
    out.push({
      file: r.file,
      status: r.status === "added" || r.status === "deleted" ? r.status : "modified",
      additions: typeof r.additions === "number" ? r.additions : 0,
      deletions: typeof r.deletions === "number" ? r.deletions : 0,
      patch: truncated ? r.patch.slice(0, MAX_TOOL_PATCH) : r.patch,
      ...(truncated ? { truncated: true } : {})
    });
  }
  return out.length > 0 ? out : undefined;
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function str(x: unknown): string | undefined {
  return typeof x === "string" && x.length > 0 ? x : undefined;
}

const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(["subagent", "task"]);
const TODO_TOOLS: ReadonlySet<string> = new Set(["todowrite", "todo"]);

/** Kind-Session-ID aus Metadaten/strukturiertem Ergebnis oder dem Ergebnistext. */
export function childSessionOf(...sources: unknown[]): string | undefined {
  for (const s of sources) {
    if (isRecord(s)) {
      const id = str(s.sessionID) ?? str(s.childSessionID) ?? str(s.childID);
      if (id && id.startsWith("ses")) return id;
    } else if (typeof s === "string") {
      const m = /sessionID[:=\s"]+(ses_[A-Za-z0-9]+)/.exec(s);
      if (m?.[1]) return m[1];
    }
  }
  return undefined;
}

/** Subagent-Start aus Tool-Name + Eingabe (undefined = kein Subagent-Tool). */
export function subagentOf(tool: string | undefined, input: unknown): SubagentInfo | undefined {
  if (!tool || !SUBAGENT_TOOLS.has(tool)) return undefined;
  const i = isRecord(input) ? input : {};
  return {
    agent: str(i.agent) ?? str(i.subagent_type) ?? "subagent",
    description: str(i.description) ?? ""
  };
}

/** Aufgabenliste aus Tool-Name + Eingabe (undefined = kein Todo-Tool). */
export function todosOf(tool: string | undefined, input: unknown): TodoItem[] | undefined {
  if (!tool || !TODO_TOOLS.has(tool)) return undefined;
  const list = isRecord(input) && Array.isArray(input.todos) ? input.todos : undefined;
  if (!list) return undefined;
  const out: TodoItem[] = [];
  for (const t of list) {
    if (!isRecord(t)) continue;
    const content = str(t.content);
    if (content) out.push({ content, status: str(t.status) ?? "pending" });
  }
  return out;
}

/** Subagent-Ergebnis aus den Metadaten einer synthetic-Nachricht. */
export function subagentResultOf(
  metadata: unknown,
  description?: string
): SubagentResult | undefined {
  if (!isRecord(metadata) || metadata.source !== "subagent") return undefined;
  const childID = str(metadata.childID);
  if (!childID) return undefined;
  const result: SubagentResult = { childID, state: str(metadata.state) ?? "completed" };
  const agent = str(metadata.agent);
  if (agent) result.agent = agent;
  if (description) result.description = description;
  return result;
}

/**
 * Entfernt die `<subagent …>`-Hülle der Ergebnis-Nachricht, damit die Karte
 * nur den eigentlichen Bericht zeigt.
 */
export function stripSubagentEnvelope(text: string): string {
  // Server 2.3.x: `<subagent …>…</subagent>`; 2.4.x: `<background-result
  // kind="subagent" …>…</background-result>` (live verifiziert).
  return text
    .replace(/^\s*<(subagent|background-result)\b[^>]*>\s*/, "")
    .replace(/\s*<\/(subagent|background-result)>\s*$/, "")
    .trim();
}
