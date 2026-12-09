/** Converts user input plus attachments into a PromptInput for the server. */
import type { PromptInput } from "@opencode-ai/sdk/v2/types";
import type { AttachmentRef } from "../protocol";

/**
 * Wire form of a prompt file attachment (server 2.3.x, live verified).
 * The SDK type `PromptInputFileAttachment` is inaccurate here: the selection
 * excerpt does **not** go into `source` (the server expects
 * `Prompt.FileSource` = `{type: "inline"} | {type: "uri", uri}` there) but
 * into `mention` (`Prompt.Mention`). A flat `{start, end, text}` in `source`
 * is rejected with `InvalidRequestError "Expected Prompt.FileSource"`.
 */
export interface PromptFileInput {
  uri: string;
  name?: string;
  description?: string;
  mention?: { start: number; end: number; text: string };
}

export interface WirePromptInput extends Omit<PromptInput, "files"> {
  files?: PromptFileInput[];
  /**
   * Delivery while a response is running (`Session.Inbox.Delivery`, server
   * 2.4.3): "steer" (default) before the next model call, "queue" after the
   * current work. SDK 1.19.6 lacks this field.
   */
  delivery?: "steer" | "queue";
  /**
   * Stored on the message, the model does not see it (server 2.4.3, live
   * verified). Scheduled prompts send `{ automation: { id, name, … } }`.
   */
  metadata?: Record<string, unknown>;
  /**
   * Explicitly attached skills (`PromptInput.SkillAttachment`, server 2.3.x,
   * live verified: unknown ID → 400 `field: "skills"`). SDK 1.19.6 lacks
   * this field.
   */
  skills?: { id: string }[];
  /**
   * Explicitly addressed agents (`PromptInput.AgentAttachment`): the main
   * agent should use the subagent.
   */
  agents?: { name: string }[];
}

/**
 * - "file"/"selection" with a URI become prompt file attachments
 *   (a selection with start/end is passed as `mention`).
 * - "image" attachments are passed as data-URI files.
 * - "workspace" attachments become a text preamble before the input.
 * - "skill" attachments become `skills: [{ id }]` (duplicate IDs once).
 */
export function toPromptInput(text: string, attachments: AttachmentRef[]): WirePromptInput {
  const files: NonNullable<WirePromptInput["files"]> = [];
  const workspaces: string[] = [];
  const skills: string[] = [];
  const agents: string[] = [];
  for (const a of attachments) {
    if (a.kind === "agent") {
      if (a.agentName && !agents.includes(a.agentName)) agents.push(a.agentName);
      continue;
    }
    if (a.kind === "skill") {
      if (a.skillID && !skills.includes(a.skillID)) skills.push(a.skillID);
      continue;
    }
    if (a.kind === "workspace") {
      workspaces.push(a.uri ? `${a.label} (${a.uri})` : a.label);
      continue;
    }
    if (a.kind === "image") {
      if (!a.dataUrl) continue;
      files.push({ uri: a.dataUrl, name: a.label });
      continue;
    }
    if (!a.uri) continue;
    const file: PromptFileInput = { uri: a.uri };
    if (a.label) file.name = a.label;
    if (a.description) file.description = a.description;
    if (a.kind === "selection" && typeof a.start === "number" && typeof a.end === "number") {
      file.mention = { start: a.start, end: a.end, text: a.text ?? "" };
    }
    files.push(file);
  }
  const preamble =
    workspaces.length > 0
      ? `Workspace folders:\n${workspaces.map((w) => `- ${w}`).join("\n")}\n\n`
      : "";
  const input: WirePromptInput = {
    text: preamble + text,
    files: files.length > 0 ? files : undefined
  };
  if (skills.length > 0) input.skills = skills.map((id) => ({ id }));
  if (agents.length > 0) input.agents = agents.map((name) => ({ name }));
  return input;
}
