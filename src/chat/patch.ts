/**
 * Rekonstruiert Datei-Inhalte vor/nach einer Änderung aus einem Unified
 * Diff, wie ihn der Server liefert (`FileDiff.Info.patch`).
 *
 * Ohne `context`-Parameter enthält der Patch die **ganze Datei** als
 * Kontext (live verifiziert, Server 2.4.3: ein Hunk `@@ -1,241 +1,245 @@`).
 * Dann lassen sich beide Stände exakt herstellen und im Diff-Editor von
 * VS Code anzeigen. Deckt der Patch die Datei nicht lückenlos ab (kurzer
 * Kontext, abgeschnitten), liefert `reconstructFromPatch` null – der
 * Aufrufer zeigt dann den Patch-Text.
 *
 * Bewusst vscode-frei.
 */

export interface ReconstructedFile {
  before: string;
  after: string;
}

interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function parseHunks(patch: string): Hunk[] | null {
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  for (const line of patch.split("\n")) {
    const m = HUNK_HEADER.exec(line);
    if (m) {
      current = {
        oldStart: Number(m[1]),
        oldLines: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] === undefined ? 1 : Number(m[4]),
        lines: []
      };
      hunks.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  return hunks.length > 0 ? hunks : null;
}

/**
 * Vorher/Nachher aus einem Patch mit vollständigem Kontext; null, wenn der
 * Patch Lücken hat (nicht die ganze Datei abdeckt) oder unlesbar ist.
 */
export function reconstructFromPatch(patch: string): ReconstructedFile | null {
  const hunks = parseHunks(patch.replace(/\r\n/g, "\n"));
  if (!hunks) return null;
  const before: string[] = [];
  const after: string[] = [];
  // Zeilennummern, an denen der nächste Hunk beginnen muss (lückenlos).
  let nextOld = 1;
  let nextNew = 1;
  // "\ No newline at end of file" bezieht sich auf die vorherige Zeile.
  let beforeEndsWithNewline = true;
  let afterEndsWithNewline = true;
  let lastSide: "both" | "old" | "new" = "both";
  for (const h of hunks) {
    // Leere Seite (neu angelegt/gelöscht): Start 0, Länge 0.
    const oldStart = h.oldLines === 0 ? h.oldStart + 1 : h.oldStart;
    const newStart = h.newLines === 0 ? h.newStart + 1 : h.newStart;
    if (oldStart !== nextOld || newStart !== nextNew) return null;
    let oldCount = 0;
    let newCount = 0;
    for (const line of h.lines) {
      if (line.startsWith("\\")) {
        if (lastSide !== "new") beforeEndsWithNewline = false;
        if (lastSide !== "old") afterEndsWithNewline = false;
        continue;
      }
      if (oldCount >= h.oldLines && newCount >= h.newLines) break;
      const marker = line[0];
      const text = line.slice(1);
      if (marker === " " || (line === "" && oldCount < h.oldLines && newCount < h.newLines)) {
        before.push(text);
        after.push(text);
        oldCount++;
        newCount++;
        lastSide = "both";
      } else if (marker === "-") {
        before.push(text);
        oldCount++;
        lastSide = "old";
      } else if (marker === "+") {
        after.push(text);
        newCount++;
        lastSide = "new";
      } else {
        return null;
      }
    }
    if (oldCount !== h.oldLines || newCount !== h.newLines) return null;
    nextOld = oldStart + h.oldLines;
    nextNew = newStart + h.newLines;
  }
  const join = (lines: string[], newline: boolean): string =>
    lines.length === 0 ? "" : lines.join("\n") + (newline ? "\n" : "");
  return {
    before: join(before, beforeEndsWithNewline),
    after: join(after, afterEndsWithNewline)
  };
}

/**
 * Ausschnitt-Ansicht für Patches mit kurzem Kontext (z. B. `edit`-Tool,
 * 3 Zeilen Kontext): nur die geänderten Bereiche, links/rechts gleich
 * aufgebaut, Hunks durch eine Markierungszeile mit der Zeilennummer
 * getrennt. null = kein Hunk lesbar.
 */
export function excerptFromPatch(patch: string): ReconstructedFile | null {
  const hunks = parseHunks(patch.replace(/\r\n/g, "\n"));
  if (!hunks) return null;
  const before: string[] = [];
  const after: string[] = [];
  for (const h of hunks) {
    const marker = `⋯ @@ ${h.oldStart} → ${h.newStart} @@ ⋯`;
    before.push(marker);
    after.push(marker);
    for (const line of h.lines) {
      if (line.startsWith("\\")) continue;
      const m = line[0];
      const text = line.slice(1);
      if (m === " ") {
        before.push(text);
        after.push(text);
      } else if (m === "-") before.push(text);
      else if (m === "+") after.push(text);
    }
  }
  return { before: before.join("\n") + "\n", after: after.join("\n") + "\n" };
}
