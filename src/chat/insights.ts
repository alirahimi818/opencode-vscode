/**
 * Saved permissions, usage statistics and chat export (server 2.4.3, live
 * verified): raw server JSON → protocol views, and a chat transcript →
 * Markdown. No vscode import.
 */
import type { SessionMessage } from "@opencode-ai/sdk/v2/types";
import type { ChatMessageView, SavedPermissionView, StatsRange, StatsView } from "../protocol";
import { formatModelRef } from "../modelref";
import { intlTag, t, type Locale } from "../i18n";
import { messagesToViews } from "./history";

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function num(x: unknown): number {
  return typeof x === "number" && Number.isFinite(x) ? x : 0;
}

function str(x: unknown): string {
  return typeof x === "string" ? x : "";
}

/** `GET /api/permission/saved` body → views, sorted by action, then resource. */
export function toSavedPermissions(body: unknown): SavedPermissionView[] {
  const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
  const out: SavedPermissionView[] = [];
  for (const p of list) {
    if (!isRecord(p) || typeof p.id !== "string" || p.id.length === 0) continue;
    const time = isRecord(p.time) ? p.time : {};
    out.push({
      id: p.id,
      action: str(p.action),
      resource: str(p.resource),
      updatedAt: num(time.updated) || num(time.created)
    });
  }
  return out.sort(
    (a, b) => a.action.localeCompare(b.action) || a.resource.localeCompare(b.resource)
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Start of the range in Unix ms (undefined = since the first message). */
export function statsFrom(range: StatsRange, now = Date.now()): number | undefined {
  if (range === "7d") return now - 7 * DAY_MS;
  if (range === "30d") return now - 30 * DAY_MS;
  return undefined;
}

function tokenSum(tk: unknown): number {
  if (!isRecord(tk)) return 0;
  const cache = isRecord(tk.cache) ? tk.cache : {};
  return num(tk.input) + num(tk.output) + num(tk.reasoning) + num(cache.read) + num(cache.write);
}

/** `GET /api/experimental/session/stats?tools=detail` body → view. */
export function toStatsView(body: unknown, range: StatsRange): StatsView | undefined {
  const d = isRecord(body) && isRecord(body.data) ? body.data : undefined;
  if (!d) return undefined;
  const r = isRecord(d.range) ? d.range : {};
  const tk = isRecord(d.tokens) ? d.tokens : {};
  const cache = isRecord(tk.cache) ? tk.cache : {};
  const tools = isRecord(d.tools) ? d.tools : {};
  const totals = isRecord(tools.totals) ? tools.totals : {};
  const usage = Array.isArray(tools.usage) ? tools.usage : [];
  const models = Array.isArray(d.models) ? d.models : [];
  const activity = Array.isArray(d.activity) ? d.activity : [];
  return {
    range,
    from: num(r.from),
    to: num(r.to),
    sessions: num(d.sessions),
    subagents: num(d.subagents),
    prompts: num(d.prompts),
    steps: num(d.steps),
    activeDays: num(d.activeDays),
    streak: num(d.streak),
    cost: num(d.cost),
    tokens: {
      input: num(tk.input),
      output: num(tk.output),
      reasoning: num(tk.reasoning),
      cacheRead: num(cache.read)
    },
    activity: activity
      .filter(isRecord)
      .map((a) => ({ date: str(a.date), steps: num(a.steps) }))
      .filter((a) => a.date.length > 0)
      .sort((a, b) => a.date.localeCompare(b.date)),
    tools: {
      calls: num(totals.calls),
      failed: num(totals.failed),
      usage: usage
        .filter(isRecord)
        .map((u) => ({ name: str(u.name), calls: num(u.calls), failed: num(u.failed) }))
        .filter((u) => u.name.length > 0)
        .sort((a, b) => b.calls - a.calls)
    },
    // Variants of one model (e.g. "medium"/"default") are merged.
    models: mergeModels(models)
  };
}

function mergeModels(models: unknown[]): StatsView["models"] {
  const byKey = new Map<string, StatsView["models"][number]>();
  for (const m of models) {
    if (!isRecord(m) || !isRecord(m.model)) continue;
    const id = str(m.model.id);
    const providerID = str(m.model.providerID);
    if (!id) continue;
    const key = formatModelRef({ id, providerID });
    const prev = byKey.get(key) ?? { model: key, steps: 0, cost: 0, tokens: 0 };
    prev.steps += num(m.steps);
    prev.cost += num(m.cost);
    prev.tokens += tokenSum(m.tokens);
    byKey.set(key, prev);
  }
  return [...byKey.values()].sort((a, b) => b.steps - a.steps);
}

/** Session title + messages of an export (`GET …/export` body). */
export interface ExportedSession {
  title: string;
  messages: SessionMessage[];
}

/** `GET /api/experimental/session/{id}/export` body → title and messages. */
export function toExportedSession(body: unknown): ExportedSession | undefined {
  const d = isRecord(body) && isRecord(body.data) ? body.data : undefined;
  if (!d || !isRecord(d.info) || !Array.isArray(d.messages)) return undefined;
  return { title: str(d.info.title), messages: d.messages as SessionMessage[] };
}

function formatTime(ts: number, locale: Locale): string {
  if (!ts) return "";
  return new Date(ts).toLocaleString(intlTag(locale), {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

/** Quote block: every line prefixed with "> " (empty lines keep the quote). */
function quote(text: string): string {
  return text
    .split("\n")
    .map((l) => (l.length > 0 ? "> " + l : ">"))
    .join("\n");
}

function messageMarkdown(m: ChatMessageView, locale: Locale, withHead = true): string | undefined {
  const time = formatTime(m.timestamp, locale);
  if (m.compaction) {
    const c = m.compaction;
    if (c.status === "failed") {
      return `---\n\n_${t(locale, "compactionFailed", { reason: c.error ?? "" })}_`;
    }
    if (c.status === "running") return undefined;
    return `---\n\n_${t(locale, "compactionDone")}_\n\n${quote(c.summary)}\n\n---`;
  }
  if (m.role === "user") {
    const head = `## ${t(locale, "roleYou")}` + (time ? ` · ${time}` : "");
    const files = (m.attachments ?? []).map((a) => `- 📎 ${a.relativePath ?? a.label}`);
    return [head, (m.text ?? "").trim(), files.join("\n")].filter((s) => s.length > 0).join("\n\n");
  }
  if (m.role === "system") {
    const text = (m.subagentResult ? m.subagentResult.description : m.text) ?? "";
    return text.trim().length > 0 ? quote(text.trim()) : undefined;
  }
  // Assistant: text in order, tool and shell calls as one-liners.
  const blocks: string[] = [];
  for (const p of m.parts ?? []) {
    if (p.kind === "text" && (p.text ?? "").trim().length > 0) {
      blocks.push((p.text ?? "").trim());
    } else if (p.kind === "tool") {
      // One line: name plus the first line of the summary (it can carry
      // tool output – long and multi-line), without backticks.
      const first = (p.toolSummary ?? "").split("\n")[0]?.trim() ?? "";
      const short = first.length > 100 ? first.slice(0, 99) + "…" : first;
      const label = [p.toolName, short].filter((s) => s && s.length > 0).join(": ");
      if (label) blocks.push("- 🔧 " + label.replace(/`/g, "'"));
    } else if (p.kind === "shell" && p.command) {
      blocks.push("```sh\n$ " + p.command + "\n```");
    }
  }
  if (m.error) blocks.push(`> ⚠️ ${m.error.message}`);
  if (blocks.length === 0) return undefined;
  // Consecutive tool lines form one list.
  const body = blocks.join("\n\n").replace(/(^- 🔧 .*)\n\n(?=- 🔧 )/gm, "$1\n");
  if (!withHead) return body;
  const head = "## OpenCode" + (m.model ? ` · ${m.model}` : "") + (time ? ` · ${time}` : "");
  return head + "\n\n" + body;
}

/**
 * Chat transcript as Markdown: title, then one section per message. Thinking
 * is left out; tools appear as one-liners, shell commands as code blocks.
 */
export function sessionToMarkdown(
  sessionID: string,
  exported: ExportedSession,
  locale: Locale = "en"
): string {
  const views = messagesToViews(sessionID, exported.messages, locale);
  const title = exported.title.trim() || t(locale, "exportUntitled");
  // One heading per answer: the model's steps (one message each) follow
  // under the heading of the first one.
  const sections: string[] = [];
  let prevAssistant = false;
  for (const m of views) {
    const isAssistant = m.role === "assistant" && !m.compaction;
    const s = messageMarkdown(m, locale, !(isAssistant && prevAssistant));
    if (s === undefined) continue;
    sections.push(s);
    prevAssistant = isAssistant;
  }
  return `# ${title}\n\n` + sections.join("\n\n") + "\n";
}

/** File name for the save dialog: title without path/forbidden characters. */
export function exportFileName(title: string, ext: "md" | "json"): string {
  const base =
    title
      .replace(/[\\/:*?"<>|]+/g, " ")
      .replace(/\p{Cc}+/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "chat";
  return `${base}.${ext}`;
}
