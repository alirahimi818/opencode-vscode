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
import type { SubagentInfo, SubagentResult, TodoItem } from "../protocol";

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
  return text
    .replace(/^\s*<subagent\b[^>]*>\s*/, "")
    .replace(/\s*<\/subagent>\s*$/, "")
    .trim();
}
