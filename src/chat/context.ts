/** Wandelt Nutzereingabe plus Anhaengte in ein PromptInput fuer den Server um. */
import type { PromptInput } from "@opencode-ai/sdk/v2/types";
import type { AttachmentRef } from "../protocol";

/**
 * Wire-Form eines Prompt-Dateianhangs (Server 2.3.x, live verifiziert).
 * Der SDK-Typ `PromptInputFileAttachment` ist hier ungenau: der
 * Auswahl-Ausschnitt kommt **nicht** in `source` (das erwartet der Server
 * als `Prompt.FileSource` = `{type: "inline"} | {type: "uri", uri}`),
 * sondern in `mention` (`Prompt.Mention`). Ein flaches
 * `{start, end, text}` in `source` wird mit
 * `InvalidRequestError "Expected Prompt.FileSource"` abgewiesen.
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
   * Zustellung bei laufender Antwort (`Session.Inbox.Delivery`, Server 2.4.3):
   * "steer" (Standard) vor dem nächsten Modellaufruf, "queue" nach der
   * laufenden Arbeit. Das SDK 1.19.6 kennt das Feld nicht.
   */
  delivery?: "steer" | "queue";
  /**
   * Explizit angehängte Skills (`PromptInput.SkillAttachment`, Server 2.3.x,
   * live verifiziert: unbekannte ID → 400 `field: "skills"`). Das SDK
   * 1.19.6 kennt das Feld nicht.
   */
  skills?: { id: string }[];
  /**
   * Explizit angesprochene Agenten (`PromptInput.AgentAttachment`): der
   * Haupt-Agent soll den Subagenten nutzen.
   */
  agents?: { name: string }[];
}

/**
 * - "file"/"selection" mit URI werden zu Prompt-Dateianhaengungen
 *   (Auswahl mit Start/Ende uebergeht `mention`).
 * - "image"-Anhaengte werden als data-URI-Dateien uebergeben.
 * - "workspace"-Anhaengte werden als Text-Praeambul vor die Eingabe gesetzt.
 * - "skill"-Anhaengte werden zu `skills: [{ id }]` (doppelte IDs einmal).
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
