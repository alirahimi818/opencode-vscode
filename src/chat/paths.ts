/**
 * Path helpers for Windows compatibility (vscode-free, pure).
 *
 * On Windows VS Code returns `uri.fsPath` with a lowercase drive letter
 * (`c:\…`), OpenCode (TUI, `process.cwd()`) with an uppercase one (`C:\…`).
 * The chat list's project filter (`GET /api/session?directory=`) compares
 * exactly – without normalizing, other clients' sessions would be missing.
 */

/** Uppercases the drive letter (`c:\x` → `C:\x`); otherwise unchanged. */
export function normalizeWorkspacePath(p: string): string {
  return /^[a-z]:[\\/]/.test(p) ? p.charAt(0).toUpperCase() + p.slice(1) : p;
}

function comparable(p: string): string {
  let s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  // Windows paths are case-insensitive.
  if (/^[a-zA-Z]:\//.test(s)) s = s.toLowerCase();
  return s;
}

/** Is `child` inside (or equal to) `dir`? Separator-agnostic, case-insensitive on Windows. */
export function isPathInside(child: string, dir: string): boolean {
  const c = comparable(child);
  const d = comparable(dir);
  return d.length > 0 && (c === d || c.startsWith(d + "/"));
}
