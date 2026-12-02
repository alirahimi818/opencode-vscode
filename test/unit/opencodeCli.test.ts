/**
 * Tests for first-time-setup CLI detection (src/opencodeCli.ts):
 * search (setting → PATH → known locations), version check,
 * install path per platform, terminal quoting, and `service` calls –
 * with injected environment and fake runner (no real filesystem).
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
  serviceSetPort,
  parsePortInUse,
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
  it("finds opencode on the PATH", () => {
    expect(locateCli("opencode", linux(["/usr/local/bin/opencode"]))).toEqual({
      command: "/usr/local/bin/opencode",
      source: "path"
    });
  });

  it("finds ~/.opencode/bin, even when missing from the extension host PATH", () => {
    expect(locateCli("opencode", linux(["/home/u/.opencode/bin/opencode"]))).toEqual({
      command: "/home/u/.opencode/bin/opencode",
      source: "known"
    });
  });

  it("accepts a configured, existing path", () => {
    expect(locateCli("/opt/oc/opencode", linux(["/opt/oc/opencode"]))?.source).toBe("setting");
  });

  it("falls back to the search for a path that does not exist here (settings sync)", () => {
    const e = windows(["C:\\Users\\u\\AppData\\Local\\Programs\\opencode-cli\\opencode.exe"]);
    expect(locateCli("/home/ali/.opencode/bin/opencode", e)).toEqual({
      command: "C:\\Users\\u\\AppData\\Local\\Programs\\opencode-cli\\opencode.exe",
      source: "known"
    });
  });

  it("finds the npm shim and the desktop app sidecar on Windows", () => {
    const shim = "C:\\Users\\u\\AppData\\Roaming\\npm\\opencode.cmd";
    expect(locateCli("opencode", windows([shim]))?.command).toBe(shim);
    const sidecar =
      "C:\\Users\\u\\AppData\\Local\\Programs\\ai.opencode.desktop\\resources\\opencode-cli.exe";
    expect(locateCli("opencode", windows([sidecar]))?.command).toBe(sidecar);
  });

  it("finds opencode.exe on the Windows PATH", () => {
    const e = windows(["D:\\tools\\opencode.exe"], "C:\\Windows;D:\\tools");
    expect(locateCli("opencode", e)?.command).toBe("D:\\tools\\opencode.exe");
  });

  it("accepts command lines (wsl.exe -e …) unchecked", () => {
    expect(locateCli("wsl.exe -e opencode", windows([]))).toEqual({
      command: "wsl.exe -e opencode",
      source: "setting"
    });
  });

  it("returns null when nothing is found", () => {
    expect(locateCli("opencode", linux([]))).toBeNull();
    expect(locateCli("opencode", windows([]))).toBeNull();
  });

  it("knows platform-appropriate candidates", () => {
    expect(knownCliPaths(linux([]))[0]).toBe("/home/u/.opencode/bin/opencode");
    expect(knownCliPaths(windows([]))).toContain(
      "C:\\Users\\u\\AppData\\Local\\Programs\\opencode-cli\\opencode.exe"
    );
  });
});

describe("isCommandLine", () => {
  it("recognizes command lines, but not (existing) paths", () => {
    expect(isCommandLine("wsl.exe -e opencode", () => false)).toBe(true);
    expect(isCommandLine("opencode", () => false)).toBe(false);
    expect(isCommandLine("C:\\Program Files\\oc\\opencode.exe", () => true)).toBe(false);
  });
});

describe("parseCliVersion", () => {
  it("parses common formats", () => {
    expect(parseCliVersion("opencode v2.3.2\n")).toEqual({ text: "2.3.2", major: 2 });
    expect(parseCliVersion("1.19.6")).toEqual({ text: "1.19.6", major: 1 });
    expect(parseCliVersion("2.5.0-beta.1")?.major).toBe(2);
    expect(parseCliVersion("command not found")).toBeNull();
  });
});

describe("checkCli", () => {
  const cli = "/home/u/.opencode/bin/opencode";
  const e = linux([cli]);

  it("ok with OpenCode 2", async () => {
    const r = await checkCli("opencode", e, runner({ [`${cli} --version`]: { stdout: "v2.3.2" } }));
    expect(r).toEqual({ kind: "ok", command: cli, version: "2.3.2", source: "known" });
  });

  it("outdated with OpenCode 1", async () => {
    const r = await checkCli("opencode", e, runner({ [`${cli} --version`]: { stdout: "1.19.6" } }));
    expect(r).toEqual({ kind: "outdated", command: cli, version: "1.19.6" });
  });

  it("broken when no version is recognizable", async () => {
    const r = await checkCli(
      "opencode",
      e,
      runner({ [`${cli} --version`]: { code: 1, stderr: "Segmentation fault\nmore" } })
    );
    expect(r).toEqual({ kind: "broken", command: cli, message: "Segmentation fault" });
  });

  it("missing without CLI", async () => {
    expect(await checkCli("opencode", linux([]), runner({}))).toEqual({ kind: "missing" });
  });

  it("after `upgrade --major`: v2 in ~/.opencode/bin wins over an old 1.x first on the PATH", async () => {
    const old = "/home/u/.local/bin/opencode";
    const env = linux([old, cli], "/usr/bin:/home/u/.local/bin");
    const r = await checkCli(
      "opencode",
      env,
      runner({
        [`${old} --version`]: { stdout: "1.19.6" },
        [`${cli} --version`]: { stdout: "2.4.3" }
      })
    );
    expect(r).toEqual({
      kind: "ok",
      command: cli,
      version: "2.4.3",
      source: "known",
      shadowed: { command: old, version: "1.19.6" }
    });
  });

  it("only outdated CLIs → outdated (the first one found)", async () => {
    const old = "/home/u/.local/bin/opencode";
    const r = await checkCli(
      "opencode",
      linux([old, cli]),
      runner({
        [`${old} --version`]: { stdout: "1.19.6" },
        [`${cli} --version`]: { stdout: "1.2.0" }
      })
    );
    expect(r).toEqual({ kind: "outdated", command: cli, version: "1.2.0" });
  });

  it("an explicitly configured CLI is not replaced", async () => {
    const old = "/opt/oc1/opencode";
    const r = await checkCli(
      old,
      linux([old, cli]),
      runner({
        [`${old} --version`]: { stdout: "1.19.6" },
        [`${cli} --version`]: { stdout: "2.4.3" }
      })
    );
    expect(r).toEqual({ kind: "outdated", command: old, version: "1.19.6" });
  });
});

describe("installPlan", () => {
  it("Linux/WSL: official v2 installer (curl, else wget)", () => {
    expect(installPlan(linux(["/usr/bin/curl"]))).toEqual({
      commandLine: "curl -fsSL https://opencode.ai/v2/install | bash"
    });
    expect(installPlan(linux(["/usr/bin/wget"]))?.commandLine).toBe(
      "wget -qO- https://opencode.ai/v2/install | bash"
    );
    expect(installPlan(linux([]))).toBeNull();
  });

  it("Windows: PowerShell script without npm (tarball from the npm registry)", () => {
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
  it("quotes for POSIX shells and PowerShell", () => {
    expect(terminalCommand("/home/u/my oc/opencode", ["auth", "login"], "linux", () => true)).toBe(
      "'/home/u/my oc/opencode' auth login"
    );
    expect(
      terminalCommand("C:\\Program Files\\oc\\opencode.exe", ["auth", "login"], "win32", () => true)
    ).toBe('& "C:\\Program Files\\oc\\opencode.exe" auth login');
  });

  it("leaves command lines unchanged", () => {
    expect(terminalCommand("wsl.exe -e opencode", ["auth", "login"], "win32", () => false)).toBe(
      "wsl.exe -e opencode auth login"
    );
  });
});

describe("service", () => {
  it("parseServiceUrl takes the last URL line", () => {
    expect(parseServiceUrl("starting…\nhttp://127.0.0.1:49374/\n")).toBe("http://127.0.0.1:49374");
    expect(parseServiceUrl("stopped")).toBeNull();
  });

  it("parsePortInUse recognizes the taken service port", () => {
    expect(
      parsePortInUse(
        "Error: Managed service port 49374 on 127.0.0.1 is already in use by another process."
      )
    ).toBe(49374);
    expect(parsePortInUse("Error: Failed to start server. Is port 50001 in use?")).toBe(50001);
    expect(parsePortInUse("Error: Server process exited with code 1")).toBeNull();
  });

  it("serviceSetPort runs `service set port` and reports errors", async () => {
    const calls: string[] = [];
    const ok = await serviceSetPort("oc", 50123, async (file, args) => {
      calls.push([file, ...args].join(" "));
      return { code: 0, stdout: "", stderr: "" };
    });
    expect(ok).toEqual({ ok: true });
    expect(calls).toEqual(["oc service set port 50123"]);
    const bad = await serviceSetPort(
      "oc",
      1,
      runner({ "oc service set port 1": { code: 1, stderr: "Error: invalid port" } })
    );
    expect(bad).toEqual({ ok: false, message: "Error: invalid port" });
  });

  it("serviceCommand reports success with URL, or the error with the server's stderr", async () => {
    const run = runner({
      "oc service start": { stdout: "http://127.0.0.1:49374\n" },
      "oc service stop": { code: 1, stderr: "\nno service\n" },
      "oc service restart": {
        code: 1,
        stderr:
          "Error: Server process exited with code 1\nloading config\nError: Configuration is invalid at /home/u/.config/opencode/opencode.json\n    at load (x.js:1)"
      }
    });
    expect(await serviceCommand("oc", "start", run)).toEqual({
      ok: true,
      url: "http://127.0.0.1:49374"
    });
    expect(await serviceCommand("oc", "stop", run)).toEqual({
      ok: false,
      message: "no service",
      detail: "no service"
    });
    const r = await serviceCommand("oc", "restart", run);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    // Banner: first line + the actual cause (stack frames skipped).
    expect(r.message).toBe(
      "Error: Server process exited with code 1 – Error: Configuration is invalid at /home/u/.config/opencode/opencode.json"
    );
    // Real output (port taken): the cause sits right below, stack and braces after it.
    const busy = await serviceCommand(
      "oc",
      "start",
      runner({
        "oc service start": {
          code: 1,
          stderr: [
            "Error: Server process exited with code 1",
            "Error: Managed service port 49374 on 127.0.0.1 is already in use by another process.",
            "    at <anonymous> (/$bunfs/root/chunk-54m27tdd.js:3:7669) {",
            "  [cause]: ServeError: ",
            "      at j (/$bunfs/root/chunk-bs1v75rv.js:52:10242)",
            "  }",
            "}",
            "    at map (native:1:11)"
          ].join("\n")
        }
      })
    );
    expect(busy.ok ? undefined : busy.portInUse).toBe(49374);
    expect(busy.ok ? "" : busy.message).toBe(
      "Error: Server process exited with code 1 – Error: Managed service port 49374 on 127.0.0.1 is already in use by another process."
    );
    // Log: everything.
    expect(r.detail).toContain("loading config");
    expect(r.detail).toContain("at load (x.js:1)");
  });
});
