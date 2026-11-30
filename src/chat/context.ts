/** Wandelt Nutzereingabe plus Anhaengte in ein PromptInput fuer den Server um. */
import type { PromptInput } from "@opencode-ai/sdk/v2/types";
import type { AttachmentRef } from "../protocol";

/**
 * - "file"/"selection" mit URI werden zu Prompt-Dateianhaengungen
 *   (Auswahl mit Start/Ende uebergeht `source`).
 * - "image"-Anhaengte werden als data-URI-Dateien uebergeben.
 * - "workspace"-Anhaengte werden als Text-Praeambul vor die Eingabe gesetzt.
 */
export function toPromptInput(text: string, attachments: AttachmentRef[]): PromptInput {
  const files: NonNullable<PromptInput["files"]> = [];
  const workspaces: string[] = [];
  for (const a of attachments) {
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
    const file: NonNullable<NonNullable<PromptInput["files"]>[number]> = { uri: a.uri };
    if (a.label) file.name = a.label;
    if (a.description) file.description = a.description;
    if (a.kind === "selection" && typeof a.start === "number" && typeof a.end === "number") {
      file.source = { start: a.start, end: a.end, text: a.text ?? "" };
    }
    files.push(file);
  }
  const preamble =
    workspaces.length > 0
      ? `Workspace folders:\n${workspaces.map((w) => `- ${w}`).join("\n")}\n\n`
      : "";
  return { text: preamble + text, files: files.length > 0 ? files : undefined };
}
