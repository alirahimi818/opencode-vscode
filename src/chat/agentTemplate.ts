/**
 * Eigene Agenten anlegen (Markdown mit Frontmatter). vscode-frei.
 *
 * Live verifiziert (Server 2.3.2): Projekt-Agenten liest der Server aus
 * `.opencode/agents/` und `.opencode/agent/`, globale aus
 * `~/.config/opencode/agents/`; `.claude/agents/` wird NICHT gelesen.
 * Frontmatter `description` + `mode` (primary | subagent | all), der Rumpf
 * ist der System-Prompt.
 */
import * as path from "node:path";
import { globalConfigDir } from "./mcpConfig";

/** Zielpfad einer neuen Agenten-Datei. */
export function agentFilePath(
  scope: "project" | "global",
  name: string,
  workspaceDir?: string
): string | undefined {
  if (scope === "global") return path.join(globalConfigDir(), "agents", `${name}.md`);
  if (!workspaceDir) return undefined;
  return path.join(workspaceDir, ".opencode", "agents", `${name}.md`);
}

/** Mögliche Dateien eines Agenten (Projekt vor global) – für "Datei öffnen". */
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

/** Agenten-Datei: Frontmatter + System-Prompt (leer → Gerüst). */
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

/** Prompt, mit dem der Agent die Agenten-Datei selbst schreibt (nur vorbereitet). */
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
