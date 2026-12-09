/**
 * Detects subagent starts, subagent results and todo lists in tool calls
 * and messages. vscode-free, pure (unit-testable).
 *
 * Live verified against history (server 2.3.x):
 * - Tool `subagent`: `input { agent, description, prompt }`; the call returns
 *   immediately (subagent runs in the background), `metadata.sessionID` or
 *   the text "(sessionID: ses_…)" names the child session (`parentID` = parent).
 * - Result: synthetic message with
 *   `metadata { source: "subagent", childID, agent, state }`.
 * - Tool `todowrite`: `input { todos: [{ content, status }] }`.
 */
import type {
  QuestionItem,
  SubagentInfo,
  SubagentResult,
  TodoItem,
  ToolFileDiff
} from "../protocol";

/** Max length (chars) of a per-file patch sent to the webview. */
const MAX_TOOL_PATCH = 20000;

/**
 * File changes of a tool call from `metadata.files` (edit/patch;
 * `{ file, patch, status, additions, deletions }`). undefined = none.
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

/** Child session ID from metadata/structured result or the result text. */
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

/** Subagent start from tool name + input (undefined = not a subagent tool). */
export function subagentOf(tool: string | undefined, input: unknown): SubagentInfo | undefined {
  if (!tool || !SUBAGENT_TOOLS.has(tool)) return undefined;
  const i = isRecord(input) ? input : {};
  return {
    agent: str(i.agent) ?? str(i.subagent_type) ?? "subagent",
    description: str(i.description) ?? ""
  };
}

/** Todo list from tool name + input (undefined = not a todo tool). */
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

/**
 * Questions of a `question` tool call from its input
 * (`{ questions: [{ question, header, options: [{ label, description }], multiple }] }`).
 * undefined = not a question tool / no usable question.
 */
export function questionsOf(tool: string | undefined, input: unknown): QuestionItem[] | undefined {
  if (tool !== "question") return undefined;
  const list = isRecord(input) && Array.isArray(input.questions) ? input.questions : undefined;
  if (!list) return undefined;
  const out: QuestionItem[] = [];
  for (const q of list) {
    if (!isRecord(q)) continue;
    const question = str(q.question);
    if (!question) continue;
    const options: QuestionItem["options"] = [];
    for (const o of Array.isArray(q.options) ? q.options : []) {
      if (!isRecord(o)) continue;
      const label = str(o.label);
      if (!label) continue;
      const description = str(o.description);
      options.push(description ? { label, description } : { label });
    }
    const item: QuestionItem = { question, options };
    const header = str(q.header);
    if (header) item.header = header;
    if (q.multiple === true) item.multiple = true;
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Answers of a `question` tool call from its metadata
 * (`{ answers: [["label", …], …] }`, one array per question).
 */
export function questionAnswersOf(metadata: unknown): string[][] | undefined {
  if (!isRecord(metadata) || !Array.isArray(metadata.answers)) return undefined;
  return metadata.answers.map((a) =>
    Array.isArray(a) ? a.filter((x): x is string => typeof x === "string" && x.length > 0) : []
  );
}

/** Questions with the answers merged in (by index). */
export function withAnswers(
  questions: QuestionItem[],
  answers: string[][] | undefined
): QuestionItem[] {
  if (!answers) return questions;
  return questions.map((q, i) => {
    const a = answers[i];
    return a ? { ...q, answers: a } : q;
  });
}

/** Subagent result from the metadata of a synthetic message. */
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
 * Strips the `<subagent …>` wrapper from the result message so the card shows
 * only the actual report.
 */
export function stripSubagentEnvelope(text: string): string {
  // Server 2.3.x: `<subagent …>…</subagent>`; 2.4.x: `<background-result
  // kind="subagent" …>…</background-result>` (live verified).
  return text
    .replace(/^\s*<(subagent|background-result)\b[^>]*>\s*/, "")
    .replace(/\s*<\/(subagent|background-result)>\s*$/, "")
    .trim();
}
