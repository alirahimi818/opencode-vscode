import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { ServerProcess, resolveServerCommand, splitCommandLine } from "../../src/serverProcess";
import { isPathInside, normalizeWorkspacePath } from "../../src/chat/paths";
import { toSkillItems } from "../../src/chat/sessions";

const ARGS = ["serve", "--port", "4096", "--hostname", "127.0.0.1"];
const fsWith =
  (...files: string[]) =>
  (p: string) =>
    files.includes(p);

describe("resolveServerCommand", () => {
  it("Linux/WSL: unverändert, ohne Shell", () => {
    expect(resolveServerCommand("opencode", ARGS, "linux", {}, () => false)).toEqual({
      file: "opencode",
      args: ARGS,
      shell: false
    });
  });

  it("Windows: .exe im PATH direkt starten", () => {
    const env = { PATH: "C:\\Tools;C:\\bin", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
    expect(
      resolveServerCommand("opencode", ARGS, "win32", env, fsWith("C:\\bin\\opencode.exe"))
    ).toEqual({ file: "C:\\bin\\opencode.exe", args: ARGS, shell: false });
  });

  it("Windows: npm-Shim opencode.cmd über die Shell, Pfad mit Leerzeichen gequotet", () => {
    const env = { Path: "C:\\Users\\A B\\AppData\\Roaming\\npm" };
    const r = resolveServerCommand(
      "opencode",
      ARGS,
      "win32",
      env,
      fsWith("C:\\Users\\A B\\AppData\\Roaming\\npm\\opencode.cmd")
    );
    expect(r).toEqual({
      file: '"C:\\Users\\A B\\AppData\\Roaming\\npm\\opencode.cmd" serve --port 4096 --hostname 127.0.0.1',
      args: [],
      shell: true
    });
  });

  it("vorhandener Pfad mit Leerzeichen bleibt ganz; sonst Befehl + Argumente", () => {
    const exe = "C:\\Program Files\\OpenCode\\opencode.exe";
    expect(resolveServerCommand(exe, ARGS, "win32", {}, fsWith(exe))).toEqual({
      file: exe,
      args: ARGS,
      shell: false
    });
    expect(
      resolveServerCommand(
        "wsl.exe -e opencode",
        ARGS,
        "win32",
        { PATH: "C:\\Windows\\System32" },
        fsWith("C:\\Windows\\System32\\wsl.exe")
      )
    ).toEqual({
      file: "C:\\Windows\\System32\\wsl.exe",
      args: ["-e", "opencode", ...ARGS],
      shell: false
    });
  });

  it("splitCommandLine gruppiert Anführungszeichen", () => {
    expect(splitCommandLine("\"C:\\a b\\x.exe\" -e 'y z' w")).toEqual([
      "C:\\a b\\x.exe",
      "-e",
      "y z",
      "w"
    ]);
  });
});

describe("ServerProcess unter Windows", () => {
  it("startet .cmd über die Shell und beendet den ganzen Prozessbaum (taskkill)", () => {
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: vi.fn(),
      unref: vi.fn()
    }) as unknown as ChildProcess;
    const spawn = vi.fn(() => child);
    const killTree = vi.fn();
    const sp = new ServerProcess();
    const prevPath = process.env.PATH;
    expect(
      sp.start({ port: 4096, command: "C:\\npm\\opencode.cmd", platform: "win32", spawn, killTree })
    ).toEqual({ started: true });
    process.env.PATH = prevPath;
    const [file, args, opts] = spawn.mock.calls[0] as unknown as [
      string,
      string[],
      { shell?: boolean }
    ];
    expect(file).toBe("C:\\npm\\opencode.cmd serve --port 4096 --hostname 127.0.0.1");
    expect(args).toEqual([]);
    expect(opts.shell).toBe(true);
    sp.stop();
    expect(killTree).toHaveBeenCalledWith(4242);
    expect((child as unknown as { kill: ReturnType<typeof vi.fn> }).kill).not.toHaveBeenCalled();
  });
});

describe("Pfade (Windows)", () => {
  it("Laufwerksbuchstabe groß wie bei OpenCode", () => {
    expect(normalizeWorkspacePath("c:\\work\\proj")).toBe("C:\\work\\proj");
    expect(normalizeWorkspacePath("/home/u/proj")).toBe("/home/u/proj");
  });

  it("isPathInside: Trenner und Groß/Klein unter Windows egal, kein Präfix-Fehlgriff", () => {
    expect(isPathInside("C:\\Work\\Proj\\.opencode\\skills\\a\\SKILL.md", "c:\\work\\proj")).toBe(
      true
    );
    expect(isPathInside("/w/proj/.claude/skills/a/SKILL.md", "/w/proj/")).toBe(true);
    expect(isPathInside("/w/project2/x", "/w/proj")).toBe(false);
    expect(isPathInside("/W/proj/x", "/w/proj")).toBe(false);
  });

  it("Skill-Herkunft mit Windows-Pfaden", () => {
    const items = toSkillItems(
      [{ id: "a", name: "a", path: "C:\\Work\\Proj\\.opencode\\skills\\a\\SKILL.md" }],
      "C:\\Work\\Proj"
    );
    expect(items[0]?.scope).toBe("project");
  });
});
