// Installt die frisch gepackte .vsix automatisch in die lokale VS Code
// Umgebung – Remote/WSL (~/.vscode-server/extensions) und/oder die native
// Installation (~/.vscode/extensions), je nachdem, was existiert.
// Wird am Ende von `npm run package` aufgerufen; läuft auch allein:
//   node scripts/install-remote.mjs
//
// Wichtig: Der Extension-Host wird dadurch NICHT neu geladen – danach
// einmal "Developer: Reload Window" ausführen.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const vsix = join(root, `${pkg.name}-${pkg.version}.vsix`);
const extensionId = `${pkg.publisher}.${pkg.name}`;
const folderPattern = new RegExp(`^${extensionId.replace(/\./g, "\\.")}-\\d`);

if (!existsSync(vsix)) {
  console.error(`[install] ${vsix} nicht gefunden – hat "vsce package" fehlgeschlagen?`);
  process.exit(1);
}

// code-server-Binary aus dem aktuell laufenden Server-Commit nehmen (falls
// VS Code gerade verbunden ist), sonst das jüngste Verzeichnis unter
// ~/.vscode-server/bin/. Das Extensions-Verzeichnis ist für alle
// Server-Versionen identisch, die Wahl des Binärs ist unkritisch.
function findCodeServer() {
  const binRoot = join(homedir(), ".vscode-server", "bin");
  let entries;
  try {
    entries = readdirSync(binRoot).map((name) => ({
      name,
      mtime: statSync(join(binRoot, name)).mtimeMs
    }));
  } catch {
    return null;
  }
  let active = null;
  try {
    const ps = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" });
    const match = ps.match(/vscode-server\/bin\/([^/\s]+)\//);
    if (match && entries.some((entry) => entry.name === match[1])) {
      active = match[1];
    }
  } catch {
    /* ps nicht verfügbar – der Fallback unten reicht */
  }
  const dir = active ?? [...entries].sort((a, b) => b.mtime - a.mtime)[0]?.name;
  const bin = dir ? join(binRoot, dir, "bin", "code-server") : null;
  return bin && existsSync(bin) ? bin : null;
}

/**
 * `code` ist unter Windows ein .cmd-Shim: execFileSync ohne Shell scheitert
 * dort (ENOENT bzw. EINVAL seit Node 18.20/20.12). Argumente sind hier fest
 * (IDs/Pfade aus dem Repo), daher ist die Shell unbedenklich.
 */
function runCode(command, args, options = {}) {
  if (process.platform !== "win32") return execFileSync(command, args, options);
  const line = [command, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
  return execFileSync(line, { ...options, shell: true });
}

/** Frühere IDs dieser Extension (vor der Umbenennung in vscode-opencode-chat). */
const LEGACY_IDS = ["twos.opencode-chat", "twos.opencode-vscode"];

const targets = [];
const remoteExtDir = join(homedir(), ".vscode-server", "extensions");
const localExtDir = join(homedir(), ".vscode", "extensions");
if (existsSync(remoteExtDir)) {
  targets.push({ extDir: remoteExtDir, code: findCodeServer() });
}
if (existsSync(localExtDir)) {
  targets.push({ extDir: localExtDir, code: "code" });
}

if (targets.length === 0) {
  console.warn(
    "[install] Kein VS Code (~/.vscode-server oder ~/.vscode) gefunden – Installation übersprungen."
  );
  process.exit(0);
}

// Installieren und danach Orphan-Ordner älterer Versionen entfernen:
// extensions.json ist die Quelle der Wahrheit, VS Code lädt nur
// registrierte Ordner – alles andere ist Müll.
function installInto(target) {
  if (!target.code) {
    console.warn(
      `[install] Kein Installations-Binary für ${target.extDir} gefunden – übersprungen.`
    );
    return;
  }
  runCode(target.code, ["--install-extension", vsix, "--force"], { stdio: "inherit" });

  // Frühere Extension-IDs (Umbenennungen 1.0.x) registrieren dieselbe View
  // und dieselben Befehle – bleiben sie installiert, gewinnt die alte
  // Version und die neue ist unsichtbar. Daher deinstallieren.
  let installed = "";
  try {
    installed = runCode(target.code, ["--list-extensions"], { encoding: "utf8" });
  } catch {
    // Liste nicht verfügbar – Aufräumen der Alt-IDs überspringen.
  }
  for (const legacy of LEGACY_IDS) {
    if (!installed.split(/\r?\n/).some((l) => l.trim().toLowerCase() === legacy)) continue;
    try {
      runCode(target.code, ["--uninstall-extension", legacy], { stdio: "inherit" });
      console.log(`[install] Alte Extension-ID deinstalliert: ${legacy}`);
    } catch (error) {
      console.warn(`[install] ${legacy} konnte nicht deinstalliert werden: ${error.message}`);
    }
  }

  let current = null;
  try {
    const registry = JSON.parse(readFileSync(join(target.extDir, "extensions.json"), "utf8"));
    current =
      registry.find((entry) => entry.identifier?.id === extensionId)?.location?.fsPath ?? null;
  } catch {
    console.warn(
      `[install] ${join(target.extDir, "extensions.json")} nicht lesbar – Aufräumen übersprungen.`
    );
  }
  if (current) {
    for (const name of readdirSync(target.extDir)) {
      const path = join(target.extDir, name);
      if (folderPattern.test(name) && path !== current) {
        rmSync(path, { recursive: true, force: true });
        console.log(`[install] Altversion entfernt: ${name}`);
      }
    }
  }
  console.log(`[install] ${pkg.name} ${pkg.version} installiert: ${target.extDir}`);
}

let failed = false;
for (const target of targets) {
  try {
    installInto(target);
  } catch (error) {
    failed = true;
    console.error(`[install] Installation fehlgeschlagen (${target.extDir}): ${error.message}`);
  }
}

if (failed) {
  process.exit(1);
}
console.log('[install] Fertig – Fenster neu laden: Strg+Shift+P → "Developer: Reload Window".');
