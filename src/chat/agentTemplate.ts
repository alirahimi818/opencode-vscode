/**
 * Creating custom agents (Markdown with frontmatter). vscode-free.
 *
 * Live verified (server 2.3.2): the server reads project agents from
 * `.opencode/agents/` and `.opencode/agent/`, global ones from
 * `~/.config/opencode/agents/`; `.claude/agents/` is NOT read.
 * Frontmatter `description` + `mode` (primary | subagent | all), the body is
 * the system prompt.
 */
import * as path from "node:path";
import { globalConfigDir } from "./mcpConfig";

export function agentFilePath(
  scope: "project" | "global",
  name: string,
  workspaceDir?: string
): string | undefined {
  if (scope === "global") return path.join(globalConfigDir(), "agents", `${name}.md`);
  if (!workspaceDir) return undefined;
  return path.join(workspaceDir, ".opencode", "agents", `${name}.md`);
}

/** Possible files of an agent (project before global) – for "Open file". */
export function agentFileCandidates(
  id: string,
  workspaceDir?: string
): { scope: "project" | "global"; file: string }[] {
  const out: { scope: "project" | "global"; file: string }[] = [];
  if (workspaceDir) {
    for (const dir of ["agents", "agent"]) {
      out.push({ scope: "project", file: path.join(workspaceDir, ".opencode", dir, `${id}.md`) });
    }
  }
  for (const dir of ["agents", "agent"]) {
    out.push({ scope: "global", file: path.join(globalConfigDir(), dir, `${id}.md`) });
  }
  return out;
}

function yamlString(value: string): string {
  const v = value.replace(/\s+/g, " ").trim();
  return /^[\w ,.()/-]+$/.test(v) && !/^[\s-]/.test(v) ? v : JSON.stringify(v);
}

/** Agent file: frontmatter + system prompt (empty → scaffold). */
export function agentTemplate(
  description: string,
  mode: "primary" | "subagent",
  prompt: string
): string {
  const body =
    prompt.trim().length > 0
      ? prompt.trim()
      : "You are … (describe the role, the steps to follow and what to report back).";
  return [
    "---",
    `description: ${yamlString(description)}`,
    `mode: ${mode}`,
    "---",
    "",
    body,
    ""
  ].join("\n");
}

/** Prompt for the agent to write the agent file itself (only prepared, not sent). */
export function agentAuthoringPrompt(
  name: string,
  description: string,
  mode: "primary" | "subagent",
  file: string,
  notes: string
): string {
  const lines = [
    `Create a new OpenCode ${mode} agent named "${name}" in the file ${file}.`,
    `Purpose: ${description}`
  ];
  if (notes.trim().length > 0) lines.push(`Notes: ${notes.trim()}`);
  lines.push(
    "",
    `Format: Markdown with YAML frontmatter (\`description\` – when to use it, \`mode: ${mode}\`), ` +
      "followed by the system prompt: role, concrete working steps and what to report back. " +
      "Keep it concise."
  );
  return lines.join("\n");
}
