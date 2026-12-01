/**
 * Reconstructs file contents before/after a change from a unified diff as
 * delivered by the server (`FileDiff.Info.patch`).
 *
 * Without a `context` parameter the patch contains the **whole file** as
 * context (live verified, server 2.4.3: one hunk `@@ -1,241 +1,245 @@`).
 * Both versions can then be rebuilt exactly and shown in VS Code's diff
 * editor. If the patch does not cover the file without gaps (short context,
 * truncated), `reconstructFromPatch` returns null – the caller then shows
 * the patch text.
 *
 * Deliberately vscode-free.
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
 * Before/after from a patch with full context; null if the patch has gaps
 * (does not cover the whole file) or is unreadable.
 */
export function reconstructFromPatch(patch: string): ReconstructedFile | null {
  const hunks = parseHunks(patch.replace(/\r\n/g, "\n"));
  if (!hunks) return null;
  const before: string[] = [];
  const after: string[] = [];
  // Line numbers where the next hunk must start (gapless).
  let nextOld = 1;
  let nextNew = 1;
  // "\ No newline at end of file" refers to the previous line.
  let beforeEndsWithNewline = true;
  let afterEndsWithNewline = true;
  let lastSide: "both" | "old" | "new" = "both";
  for (const h of hunks) {
    // Empty side (created/deleted): start 0, length 0.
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
 * Excerpt view for patches with short context (e.g. `edit` tool, 3 lines of
 * context): only the changed regions, left/right aligned, hunks separated by
 * a marker line with the line number. null = no readable hunk.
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
