/**
 * Eigene Skills anlegen (SKILL.md mit Frontmatter). vscode-frei.
 *
 * Live verifiziert (Server 2.3.2): Projekt-Skills liest der Server aus
 * `.opencode/skills/`, `.opencode/skill/`, `.claude/skills/` und
 * `.agents/skills/`, globale u. a. aus `~/.config/opencode/skills/` und
 * `~/.claude/skills/`. Neue Skills erscheinen ohne Neustart.
 */
import * as path from "node:path";
import { globalConfigDir } from "./mcpConfig";

/** Kleinbuchstaben, Ziffern, Bindestriche (wie Claude-Code-/OpenCode-Skills). */
export function isValidSkillName(name: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64;
}

/** Zielpfad der SKILL.md für Projekt- bzw. globale Skills. */
export function skillFilePath(
  scope: "project" | "global",
  name: string,
  workspaceDir?: string
): string | undefined {
  if (scope === "global") return path.join(globalConfigDir(), "skills", name, "SKILL.md");
  if (!workspaceDir) return undefined;
  return path.join(workspaceDir, ".opencode", "skills", name, "SKILL.md");
}

/** YAML-sicherer Einzeiler (Anführungszeichen, wenn nötig). */
function yamlString(value: string): string {
  const v = value.replace(/\s+/g, " ").trim();
  return /^[\w ,.()/-]+$/.test(v) && !/^[\s-]/.test(v) ? v : JSON.stringify(v);
}

/** Gerüst einer SKILL.md – der Nutzer (oder der Agent) füllt den Rumpf. */
export function skillTemplate(name: string, description: string): string {
  return [
    "---",
    `name: ${name}`,
    `description: ${yamlString(description)}`,
    "---",
    "",
    `# ${name}`,
    "",
    "## When to use",
    "",
    "- …",
    "",
    "## Instructions",
    "",
    "1. …",
    ""
  ].join("\n");
}

/**
 * Prompt, mit dem der Agent den Skill selbst schreibt (wird nur ins
 * Eingabefeld gesetzt – der Nutzer prüft und sendet selbst).
 */
export function skillAuthoringPrompt(name: string, description: string, file: string): string {
  return [
    `Create a new skill named "${name}" in the file ${file}.`,
    `Purpose: ${description}`,
    "",
    "Format: a SKILL.md with YAML frontmatter (`name`, `description` – the description says " +
      "when the skill should be used), followed by concise, actionable Markdown instructions. " +
      "Keep it focused; put larger reference material into separate files next to SKILL.md " +
      "and link them."
  ].join("\n");
}
