/**
 * Pfad-Hilfen für Windows-Kompatibilität (vscode-frei, rein).
 *
 * VS Code liefert `uri.fsPath` unter Windows mit kleinem Laufwerksbuchstaben
 * (`c:\…`), OpenCode (TUI, `process.cwd()`) mit großem (`C:\…`). Der
 * Projektfilter der Chat-Liste (`GET /api/session?directory=`) vergleicht
 * exakt – ohne Angleichung fehlten dort die Sitzungen anderer Clients.
 */

/** Laufwerksbuchstaben groß schreiben (`c:\x` → `C:\x`); sonst unverändert. */
export function normalizeWorkspacePath(p: string): string {
  return /^[a-z]:[\\/]/.test(p) ? p.charAt(0).toUpperCase() + p.slice(1) : p;
}

function comparable(p: string): string {
  let s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  // Windows-Pfade sind nicht case-sensitiv.
  if (/^[a-zA-Z]:\//.test(s)) s = s.toLowerCase();
  return s;
}

/** Liegt `child` in `dir` (oder ist es)? Trenner- und unter Windows case-unabhängig. */
export function isPathInside(child: string, dir: string): boolean {
  const c = comparable(child);
  const d = comparable(dir);
  return d.length > 0 && (c === d || c.startsWith(d + "/"));
}
