import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import {
  LOCAL_HOSTS,
  ServerProcess,
  isInsecureRemoteUrl,
  parseGeneratedPassword,
  parseServerTarget
} from "../../src/serverProcess";

interface FakeChild {
  child: ChildProcess;
  kill: ReturnType<typeof vi.fn>;
  unref: ReturnType<typeof vi.fn>;
  stdout: EventEmitter;
  stderr: EventEmitter;
}

function makeFakeChild(): FakeChild {
  const events = new EventEmitter();
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const kill = vi.fn(() => true);
  const unref = vi.fn();
  const child = Object.assign(events, { kill, unref, stdout, stderr }) as unknown as ChildProcess;
  return { child, kill, unref, stdout, stderr };
}

describe("parseGeneratedPassword", () => {
  it("liest das generierte Passwort aus der Server-Zeile", () => {
    expect(
      parseGeneratedPassword("server password 9xR00E18BD3zmfMm5kxlAgxXEICrAo5dZFrOeD_MQnk")
    ).toBe("9xR00E18BD3zmfMm5kxlAgxXEICrAo5dZFrOeD_MQnk");
  });

  it("toleriert umgebende Leerzeichen", () => {
    expect(parseGeneratedPassword("  server password abc123  ")).toBe("abc123");
  });

  it("toleriert ANSI-Farbcodes in der Zeile", () => {
    expect(parseGeneratedPassword("\u001b[1mserver password \u001b[0mabc123")).toBe("abc123");
    expect(parseGeneratedPassword("\u001b[32mserver password abc123\u001b[0m")).toBe("abc123");
  });

  it("ignoriert andere Server-Zeilen", () => {
    expect(parseGeneratedPassword("server listening on http://127.0.0.1:4096")).toBeUndefined();
    expect(parseGeneratedPassword("info: server password configured")).toBeUndefined();
    expect(parseGeneratedPassword("server password")).toBeUndefined();
    expect(parseGeneratedPassword("server password a b")).toBeUndefined();
    expect(parseGeneratedPassword("")).toBeUndefined();
  });
});

describe("parseServerTarget", () => {
  it("liest Host und Port aus der Base-URL", () => {
    expect(parseServerTarget("http://127.0.0.1:4096")).toEqual({ host: "127.0.0.1", port: 4096 });
  });

  it("verwendet Port 4096 ohne expliziten Port", () => {
    expect(parseServerTarget("http://localhost")).toEqual({ host: "localhost", port: 4096 });
  });

  it("entfernt IPv6-Klammern", () => {
    expect(parseServerTarget("http://[::1]:8080")).toEqual({ host: "::1", port: 8080 });
  });

  it("liefert null fuer ungueltige URLs und Ports", () => {
    expect(parseServerTarget("keine-url")).toBeNull();
    expect(parseServerTarget("http://127.0.0.1:99999")).toBeNull();
    expect(parseServerTarget("http://127.0.0.1:abc")).toBeNull();
  });

  it("erkennt nur lokale Hosts", () => {
    expect(LOCAL_HOSTS.has("127.0.0.1")).toBe(true);
    expect(LOCAL_HOSTS.has("localhost")).toBe(true);
    expect(LOCAL_HOSTS.has("::1")).toBe(true);
    expect(LOCAL_HOSTS.has("example.com")).toBe(false);
  });
});

describe("ServerProcess", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("startet mit korrekten Argumenten und Passwort-Umgebungsvariable", () => {
    const fake = makeFakeChild();
    const calls: Array<{ cmd: string; args: string[]; env: Record<string, string | undefined> }> =
      [];
    const proc = new ServerProcess();
    const res = proc.start({
      port: 4096,
      password: "geheim",
      spawn: (cmd, args, opts) => {
        calls.push({ cmd, args, env: opts.env });
        return fake.child;
      }
    });
    expect(res).toEqual({ started: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cmd).toBe("opencode");
    expect(calls[0]?.args).toEqual(["serve", "--port", "4096", "--hostname", "127.0.0.1"]);
    expect(calls[0]?.env.OPENCODE_SERVER_PASSWORD).toBe("geheim");
    expect(calls[0]?.env.PATH).toBe(process.env.PATH);
    expect(proc.isRunning()).toBe(true);
  });

  it("setzt ohne Passwort keine OPENCODE_SERVER_PASSWORD", () => {
    // Umgebungsunabhängig: die Variable darf nicht aus der Umgebung
    // des Testlaufs in die spawn-Umgebung durchrutschen.
    const saved = process.env.OPENCODE_SERVER_PASSWORD;
    delete process.env.OPENCODE_SERVER_PASSWORD;
    try {
      const fake = makeFakeChild();
      const envs: Record<string, string | undefined>[] = [];
      const proc = new ServerProcess();
      proc.start({
        port: 4097,
        spawn: (_cmd, _args, opts) => {
          envs.push(opts.env);
          return fake.child;
        }
      });
      expect(envs[0] && "OPENCODE_SERVER_PASSWORD" in envs[0]).toBe(false);
      fake.child.emit("exit", 0, null);
    } finally {
      if (saved !== undefined) process.env.OPENCODE_SERVER_PASSWORD = saved;
    }
  });

  it("lehnt einen zweiten parallelen Start ab", () => {
    const fake = makeFakeChild();
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child });
    expect(proc.start({ port: 4096, spawn: () => fake.child })).toEqual({
      started: false,
      reason: "already-running"
    });
  });

  it("meldet spawn-error, wenn das Kommando fehlt", () => {
    const proc = new ServerProcess();
    const res = proc.start({
      port: 4096,
      spawn: () => {
        throw new Error("opencode: not found");
      }
    });
    expect(res).toMatchObject({ started: false, reason: "spawn-error" });
    expect(proc.isRunning()).toBe(false);
  });

  it("endet bei 'exit' und ruft onExit mit Code auf", () => {
    const fake = makeFakeChild();
    const exits: Array<[number | null, string | null]> = [];
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child, onExit: (c, s) => exits.push([c, s]) });
    fake.child.emit("exit", 3, "SIGTERM");
    expect(proc.isRunning()).toBe(false);
    expect(exits).toEqual([[3, "SIGTERM"]]);
    // Nach dem Exit ist ein Neustart wieder moeglich.
    const fake2 = makeFakeChild();
    expect(proc.start({ port: 4096, spawn: () => fake2.child })).toEqual({ started: true });
  });

  it("ruft bei 'error' (z. B. fehlendes Binary) onError statt onExit auf", () => {
    const fake = makeFakeChild();
    const exits: Array<[number | null, string | null]> = [];
    const errors: string[] = [];
    const outputs: string[] = [];
    const proc = new ServerProcess();
    proc.start({
      port: 4096,
      spawn: () => fake.child,
      onExit: (c, s) => exits.push([c, s]),
      onError: (message) => errors.push(message),
      onOutput: (line) => outputs.push(line)
    });
    fake.child.emit("error", new Error("spawn opencode ENOENT"));
    expect(proc.isRunning()).toBe(false);
    expect(exits).toEqual([]);
    expect(errors).toEqual(["spawn opencode ENOENT"]);
    expect(outputs.some((l) => l.includes("ENOENT"))).toBe(true);
  });

  it("verwendet das konfigurierte serverCommand", () => {
    const fake = makeFakeChild();
    const cmds: string[] = [];
    const proc = new ServerProcess();
    proc.start({
      port: 4096,
      command: "/home/ali/.opencode/bin/opencode",
      spawn: (cmd) => {
        cmds.push(cmd);
        return fake.child;
      }
    });
    expect(cmds).toEqual(["/home/ali/.opencode/bin/opencode"]);
  });

  it("leitet stdout/stderr-Zeilen an onOutput weiter", () => {
    const fake = makeFakeChild();
    const outputs: string[] = [];
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child, onOutput: (l) => outputs.push(l) });
    fake.stdout.emit("data", Buffer.from("erste Zeile\r\nzweite Zeile\n\n"));
    expect(outputs).toEqual(["erste Zeile", "zweite Zeile"]);
    fake.stderr.emit("data", Buffer.from("warnung\n"));
    expect(outputs).toContain("warnung");
  });

  it("stop() sendet SIGTERM und SIGKILL als Faehlfalle", () => {
    vi.useFakeTimers();
    const fake = makeFakeChild();
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child });
    proc.stop();
    expect(fake.kill).toHaveBeenCalledWith("SIGTERM");
    vi.advanceTimersByTime(3000);
    expect(fake.kill).toHaveBeenCalledWith("SIGKILL");
    vi.advanceTimersByTime(3000);
    expect(fake.kill).toHaveBeenCalledTimes(2);
  });

  it("stop() nach Beendigung ruft kill nicht erneut auf", () => {
    vi.useFakeTimers();
    const fake = makeFakeChild();
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child });
    proc.stop();
    fake.child.emit("exit", 0, null);
    vi.advanceTimersByTime(5000); // faelliger SIGKILL-Timeout darf nicht greifen
    expect(fake.kill).toHaveBeenCalledTimes(1);
  });

  it("stop() ohne laufenden Server ist eine No-Op", () => {
    const proc = new ServerProcess();
    expect(() => proc.stop()).not.toThrow();
    expect(proc.isRunning()).toBe(false);
  });

  it("dispose() beendet den Prozess", () => {
    const fake = makeFakeChild();
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child });
    proc.dispose();
    expect(fake.kill).toHaveBeenCalledWith("SIGTERM");
    expect(proc.isRunning()).toBe(false);
  });
});

describe("isInsecureRemoteUrl", () => {
  it("lokale Hosts sind auch per http sicher", () => {
    expect(isInsecureRemoteUrl("http://127.0.0.1:4096")).toBe(false);
    expect(isInsecureRemoteUrl("http://localhost:4096")).toBe(false);
    expect(isInsecureRemoteUrl("http://[::1]:4096")).toBe(false);
  });

  it("entfernte Hosts per http sind unsicher, per https nicht", () => {
    expect(isInsecureRemoteUrl("http://192.168.1.5:4096")).toBe(true);
    expect(isInsecureRemoteUrl("http://devbox.example:4096")).toBe(true);
    expect(isInsecureRemoteUrl("https://devbox.example")).toBe(false);
  });

  it("ungueltige URLs gelten nicht als unsicher", () => {
    expect(isInsecureRemoteUrl("kein url")).toBe(false);
  });
});
