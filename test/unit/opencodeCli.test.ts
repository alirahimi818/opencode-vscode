/**
 * Tests für die CLI-Erkennung der Ersteinrichtung (src/opencodeCli.ts):
 * Suche (Einstellung → PATH → bekannte Orte), Versionsprüfung,
 * Installationsweg pro Plattform, Terminal-Quoting und `service`-Aufrufe –
 * mit injizierter Umgebung und Fake-Runner (kein echtes Dateisystem).
 */
import { describe, expect, it } from "vitest";
import {
  type CliEnv,
  type CliRunner,
  checkCli,
  installPlan,
  isCommandLine,
  knownCliPaths,
  locateCli,
  parseCliVersion,
  parseServiceUrl,
  serviceCommand,
  terminalCommand
} from "../../src/opencodeCli";

function linux(files: string[], PATH = "/usr/local/bin:/usr/bin:/bin"): CliEnv {
  const set = new Set(files);
  return { platform: "linux", env: { PATH }, home: "/home/u", exists: (p) => set.has(p) };
}

function windows(files: string[], PATH = "C:\\Windows\\system32"): CliEnv {
  const set = new Set(files.map((f) => f.toLowerCase()));
  return {
    platform: "win32",
    env: {
      PATH,
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
      USERPROFILE: "C:\\Users\\u",
      LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local",
      APPDATA: "C:\\Users\\u\\AppData\\Roaming"
    },
    home: "C:\\Users\\u",
    exists: (p) => set.has(p.toLowerCase())
  };
}

const runner =
  (out: Record<string, { code?: number; stdout?: string; stderr?: string }>): CliRunner =>
  async (command, args) => {
    const r = out[`${command} ${args.join(" ")}`] ?? { code: 127, stderr: "not found" };
    return { code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  };

describe("locateCli", () => {
  it("findet opencode im PATH", () => {
    expect(locateCli("opencode", linux(["/usr/local/bin/opencode"]))).toEqual({
      command: "/usr/local/bin/opencode",
      source: "path"
    });
  });

  it("findet ~/.opencode/bin, auch wenn es im PATH des Extension Hosts fehlt", () => {
    expect(locateCli("opencode", linux(["/home/u/.opencode/bin/opencode"]))).toEqual({
      command: "/home/u/.opencode/bin/opencode",
      source: "known"
    });
  });

  it("nimmt einen gesetzten, vorhandenen Pfad", () => {
    expect(locateCli("/opt/oc/opencode", linux(["/opt/oc/opencode"]))?.source).toBe("setting");
  });

  it("fällt bei einem hier nicht vorhandenen Pfad (Settings-Sync) auf die Suche zurück", () => {
    const e = windows(["C:\\Users\\u\\AppData\\Local\\Programs\\opencode-cli\\opencode.exe"]);
    expect(locateCli("/home/ali/.opencode/bin/opencode", e)).toEqual({
      command: "C:\\Users\\u\\AppData\\Local\\Programs\\opencode-cli\\opencode.exe",
      source: "known"
    });
  });

  it("findet unter Windows den npm-Shim und den Sidecar der Desktop-App", () => {
    const shim = "C:\\Users\\u\\AppData\\Roaming\\npm\\opencode.cmd";
    expect(locateCli("opencode", windows([shim]))?.command).toBe(shim);
    const sidecar =
      "C:\\Users\\u\\AppData\\Local\\Programs\\ai.opencode.desktop\\resources\\opencode-cli.exe";
    expect(locateCli("opencode", windows([sidecar]))?.command).toBe(sidecar);
  });

  it("findet opencode.exe im Windows-PATH", () => {
    const e = windows(["D:\\tools\\opencode.exe"], "C:\\Windows;D:\\tools");
    expect(locateCli("opencode", e)?.command).toBe("D:\\tools\\opencode.exe");
  });

  it("übernimmt Befehlszeilen (wsl.exe -e …) ungeprüft", () => {
    expect(locateCli("wsl.exe -e opencode", windows([]))).toEqual({
      command: "wsl.exe -e opencode",
      source: "setting"
    });
  });

  it("liefert null, wenn nichts gefunden wird", () => {
    expect(locateCli("opencode", linux([]))).toBeNull();
    expect(locateCli("opencode", windows([]))).toBeNull();
  });

  it("kennt plattformgerechte Kandidaten", () => {
    expect(knownCliPaths(linux([]))[0]).toBe("/home/u/.opencode/bin/opencode");
    expect(knownCliPaths(windows([]))).toContain(
      "C:\\Users\\u\\AppData\\Local\\Programs\\opencode-cli\\opencode.exe"
    );
  });
});

describe("isCommandLine", () => {
  it("erkennt Befehlszeilen, aber keine (vorhandenen) Pfade", () => {
    expect(isCommandLine("wsl.exe -e opencode", () => false)).toBe(true);
    expect(isCommandLine("opencode", () => false)).toBe(false);
    expect(isCommandLine("C:\\Program Files\\oc\\opencode.exe", () => true)).toBe(false);
  });
});

describe("parseCliVersion", () => {
  it("liest gängige Formate", () => {
    expect(parseCliVersion("opencode v2.3.2\n")).toEqual({ text: "2.3.2", major: 2 });
    expect(parseCliVersion("1.19.6")).toEqual({ text: "1.19.6", major: 1 });
    expect(parseCliVersion("2.5.0-beta.1")?.major).toBe(2);
    expect(parseCliVersion("command not found")).toBeNull();
  });
});

describe("checkCli", () => {
  const cli = "/home/u/.opencode/bin/opencode";
  const e = linux([cli]);

  it("ok bei OpenCode 2", async () => {
    const r = await checkCli("opencode", e, runner({ [`${cli} --version`]: { stdout: "v2.3.2" } }));
    expect(r).toEqual({ kind: "ok", command: cli, version: "2.3.2", source: "known" });
  });

  it("outdated bei OpenCode 1", async () => {
    const r = await checkCli("opencode", e, runner({ [`${cli} --version`]: { stdout: "1.19.6" } }));
    expect(r).toEqual({ kind: "outdated", command: cli, version: "1.19.6" });
  });

  it("broken, wenn keine Version erkennbar ist", async () => {
    const r = await checkCli(
      "opencode",
      e,
      runner({ [`${cli} --version`]: { code: 1, stderr: "Segmentation fault\nmore" } })
    );
    expect(r).toEqual({ kind: "broken", command: cli, message: "Segmentation fault" });
  });

  it("missing ohne CLI", async () => {
    expect(await checkCli("opencode", linux([]), runner({}))).toEqual({ kind: "missing" });
  });
});

describe("installPlan", () => {
  it("Linux/WSL: offizieller v2-Installer (curl, sonst wget)", () => {
    expect(installPlan(linux(["/usr/bin/curl"]))).toEqual({
      commandLine: "curl -fsSL https://opencode.ai/v2/install | bash"
    });
    expect(installPlan(linux(["/usr/bin/wget"]))?.commandLine).toBe(
      "wget -qO- https://opencode.ai/v2/install | bash"
    );
    expect(installPlan(linux([]))).toBeNull();
  });

  it("Windows: PowerShell-Skript ohne npm (Tarball aus der npm-Registry)", () => {
    const plan = installPlan({ ...windows([]), env: { ...windows([]).env, TEMP: "C:\\T" } });
    expect(plan?.commandLine).toBe(
      'powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\T\\opencode-chat-install.ps1"'
    );
    expect(plan?.script?.path).toBe("C:\\T\\opencode-chat-install.ps1");
    const ps1 = plan?.script?.content ?? "";
    expect(ps1).toContain("https://opencode.ai/update/api/latest/cli/npm");
    expect(ps1).toContain("https://registry.npmjs.org/$scope/cli-$target/-/$file");
    expect(ps1).toContain('".opencode\\bin"');
    expect(ps1).toContain("System32\\tar.exe");
  });
});

describe("terminalCommand", () => {
  it("quotet für POSIX-Shells und PowerShell", () => {
    expect(terminalCommand("/home/u/my oc/opencode", ["auth", "login"], "linux", () => true)).toBe(
      "'/home/u/my oc/opencode' auth login"
    );
    expect(
      terminalCommand("C:\\Program Files\\oc\\opencode.exe", ["auth", "login"], "win32", () => true)
    ).toBe('& "C:\\Program Files\\oc\\opencode.exe" auth login');
  });

  it("lässt Befehlszeilen unverändert", () => {
    expect(terminalCommand("wsl.exe -e opencode", ["auth", "login"], "win32", () => false)).toBe(
      "wsl.exe -e opencode auth login"
    );
  });
});

describe("service", () => {
  it("parseServiceUrl nimmt die letzte URL-Zeile", () => {
    expect(parseServiceUrl("starting…\nhttp://127.0.0.1:49374/\n")).toBe("http://127.0.0.1:49374");
    expect(parseServiceUrl("stopped")).toBeNull();
  });

  it("serviceCommand meldet Erfolg mit URL bzw. die erste Fehlerzeile", async () => {
    const run = runner({
      "oc service start": { stdout: "http://127.0.0.1:49374\n" },
      "oc service stop": { code: 1, stderr: "\nkein Dienst\nstack" }
    });
    expect(await serviceCommand("oc", "start", run)).toEqual({
      ok: true,
      url: "http://127.0.0.1:49374"
    });
    expect(await serviceCommand("oc", "stop", run)).toEqual({ ok: false, message: "kein Dienst" });
  });
});
