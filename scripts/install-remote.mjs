// Automatically installs the freshly packed .vsix into the local VS Code
// environment – Remote/WSL (~/.vscode-server/extensions) and/or the native
// installation (~/.vscode/extensions), depending on what exists.
// Invoked at the end of `npm run package`; also runs standalone:
//   node scripts/install-remote.mjs
//
// Important: the extension host is NOT reloaded by this – afterwards
// run "Developer: Reload Window" once.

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
  console.error(`[install] ${vsix} not found – did "vsce package" fail?`);
  process.exit(1);
}

// Take the code-server binary from the currently running server commit (if
// VS Code is connected right now), otherwise the newest directory under
// ~/.vscode-server/bin/. The extensions directory is identical for all
// server versions, so the choice of binary is not critical.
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
    /* ps not available – the fallback below is enough */
  }
  const dir = active ?? [...entries].sort((a, b) => b.mtime - a.mtime)[0]?.name;
  const bin = dir ? join(binRoot, dir, "bin", "code-server") : null;
  return bin && existsSync(bin) ? bin : null;
}

/**
 * `code` is a .cmd shim on Windows: execFileSync without a shell fails
 * there (ENOENT or EINVAL since Node 18.20/20.12). The arguments are fixed
 * here (IDs/paths from the repo), so using the shell is harmless.
 */
function runCode(command, args, options = {}) {
  if (process.platform !== "win32") return execFileSync(command, args, options);
  const line = [command, ...args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ");
  return execFileSync(line, { ...options, shell: true });
}

/** Former IDs of this extension (before the rename to vscode-opencode-chat). */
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
    "[install] No VS Code (~/.vscode-server or ~/.vscode) found – installation skipped."
  );
  process.exit(0);
}

// Install and then remove orphan folders of older versions:
// extensions.json is the source of truth, VS Code only loads
// registered folders – everything else is junk.
function installInto(target) {
  if (!target.code) {
    console.warn(`[install] No installation binary for ${target.extDir} found – skipped.`);
    return;
  }
  runCode(target.code, ["--install-extension", vsix, "--force"], { stdio: "inherit" });

  // Former extension IDs (renames 1.0.x) register the same view
  // and the same commands – if they stay installed, the old
  // version wins and the new one is invisible. Hence uninstall.
  let installed = "";
  try {
    installed = runCode(target.code, ["--list-extensions"], { encoding: "utf8" });
  } catch {
    // List not available – skip cleanup of the old IDs.
  }
  for (const legacy of LEGACY_IDS) {
    if (!installed.split(/\r?\n/).some((l) => l.trim().toLowerCase() === legacy)) continue;
    try {
      runCode(target.code, ["--uninstall-extension", legacy], { stdio: "inherit" });
      console.log(`[install] Old extension ID uninstalled: ${legacy}`);
    } catch (error) {
      console.warn(`[install] ${legacy} could not be uninstalled: ${error.message}`);
    }
  }

  let current = null;
  try {
    const registry = JSON.parse(readFileSync(join(target.extDir, "extensions.json"), "utf8"));
    current =
      registry.find((entry) => entry.identifier?.id === extensionId)?.location?.fsPath ?? null;
  } catch {
    console.warn(
      `[install] ${join(target.extDir, "extensions.json")} not readable – cleanup skipped.`
    );
  }
  if (current) {
    for (const name of readdirSync(target.extDir)) {
      const path = join(target.extDir, name);
      if (folderPattern.test(name) && path !== current) {
        rmSync(path, { recursive: true, force: true });
        console.log(`[install] Old version removed: ${name}`);
      }
    }
  }
  console.log(`[install] ${pkg.name} ${pkg.version} installed: ${target.extDir}`);
}

let failed = false;
for (const target of targets) {
  try {
    installInto(target);
  } catch (error) {
    failed = true;
    console.error(`[install] Installation failed (${target.extDir}): ${error.message}`);
  }
}

if (failed) {
  process.exit(1);
}
console.log('[install] Done – reload the window: Ctrl+Shift+P → "Developer: Reload Window".');
