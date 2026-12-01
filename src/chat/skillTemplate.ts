/**
 * Creating custom skills (SKILL.md with frontmatter). vscode-free.
 *
 * Live verified (server 2.3.2): the server reads project skills from
 * `.opencode/skills/`, `.opencode/skill/`, `.claude/skills/` and
 * `.agents/skills/`, global ones from e.g. `~/.config/opencode/skills/` and
 * `~/.claude/skills/`. New skills appear without a restart.
 */
import * as path from "node:path";
import { globalConfigDir } from "./mcpConfig";

/** Lowercase letters, digits, hyphens (like Claude Code/OpenCode skills). */
export function isValidSkillName(name: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) && name.length <= 64;
}

export function skillFilePath(
  scope: "project" | "global",
  name: string,
  workspaceDir?: string
): string | undefined {
  if (scope === "global") return path.join(globalConfigDir(), "skills", name, "SKILL.md");
  if (!workspaceDir) return undefined;
  return path.join(workspaceDir, ".opencode", "skills", name, "SKILL.md");
}

function yamlString(value: string): string {
  const v = value.replace(/\s+/g, " ").trim();
  return /^[\w ,.()/-]+$/.test(v) && !/^[\s-]/.test(v) ? v : JSON.stringify(v);
}

/** SKILL.md scaffold – the user (or the agent) fills in the body. */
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
 * Prompt for the agent to write the skill itself (only put into the input
 * field – the user reviews and sends it).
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
