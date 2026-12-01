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
  it("reads the generated password from the server line", () => {
    expect(
      parseGeneratedPassword("server password 9xR00E18BD3zmfMm5kxlAgxXEICrAo5dZFrOeD_MQnk")
    ).toBe("9xR00E18BD3zmfMm5kxlAgxXEICrAo5dZFrOeD_MQnk");
  });

  it("tolerates surrounding whitespace", () => {
    expect(parseGeneratedPassword("  server password abc123  ")).toBe("abc123");
  });

  it("tolerates ANSI color codes in the line", () => {
    expect(parseGeneratedPassword("\u001b[1mserver password \u001b[0mabc123")).toBe("abc123");
    expect(parseGeneratedPassword("\u001b[32mserver password abc123\u001b[0m")).toBe("abc123");
  });

  it("ignores other server lines", () => {
    expect(parseGeneratedPassword("server listening on http://127.0.0.1:4096")).toBeUndefined();
    expect(parseGeneratedPassword("info: server password configured")).toBeUndefined();
    expect(parseGeneratedPassword("server password")).toBeUndefined();
    expect(parseGeneratedPassword("server password a b")).toBeUndefined();
    expect(parseGeneratedPassword("")).toBeUndefined();
  });
});

describe("parseServerTarget", () => {
  it("reads host and port from the base URL", () => {
    expect(parseServerTarget("http://127.0.0.1:4096")).toEqual({ host: "127.0.0.1", port: 4096 });
  });

  it("uses port 4096 without an explicit port", () => {
    expect(parseServerTarget("http://localhost")).toEqual({ host: "localhost", port: 4096 });
  });

  it("strips IPv6 brackets", () => {
    expect(parseServerTarget("http://[::1]:8080")).toEqual({ host: "::1", port: 8080 });
  });

  it("returns null for invalid URLs and ports", () => {
    expect(parseServerTarget("keine-url")).toBeNull();
    expect(parseServerTarget("http://127.0.0.1:99999")).toBeNull();
    expect(parseServerTarget("http://127.0.0.1:abc")).toBeNull();
  });

  it("recognizes only local hosts", () => {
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

  it("starts with correct arguments and password env variable", () => {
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

  it("does not set OPENCODE_SERVER_PASSWORD without a password", () => {
    // Environment-independent: the variable must not leak from the test
    // run's environment into the spawn environment.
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

  it("rejects a second parallel start", () => {
    const fake = makeFakeChild();
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child });
    expect(proc.start({ port: 4096, spawn: () => fake.child })).toEqual({
      started: false,
      reason: "already-running"
    });
  });

  it("reports spawn-error when the command is missing", () => {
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

  it("ends on 'exit' and calls onExit with the code", () => {
    const fake = makeFakeChild();
    const exits: Array<[number | null, string | null]> = [];
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child, onExit: (c, s) => exits.push([c, s]) });
    fake.child.emit("exit", 3, "SIGTERM");
    expect(proc.isRunning()).toBe(false);
    expect(exits).toEqual([[3, "SIGTERM"]]);
    // After exit a restart is possible again.
    const fake2 = makeFakeChild();
    expect(proc.start({ port: 4096, spawn: () => fake2.child })).toEqual({ started: true });
  });

  it("calls onError instead of onExit on 'error' (e.g. missing binary)", () => {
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

  it("uses the configured serverCommand", () => {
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

  it("forwards stdout/stderr lines to onOutput", () => {
    const fake = makeFakeChild();
    const outputs: string[] = [];
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child, onOutput: (l) => outputs.push(l) });
    fake.stdout.emit("data", Buffer.from("first line\r\nsecond line\n\n"));
    expect(outputs).toEqual(["first line", "second line"]);
    fake.stderr.emit("data", Buffer.from("warning\n"));
    expect(outputs).toContain("warning");
  });

  it("stop() sends SIGTERM and SIGKILL as a fallback", () => {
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

  it("stop() after exit does not call kill again", () => {
    vi.useFakeTimers();
    const fake = makeFakeChild();
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child });
    proc.stop();
    fake.child.emit("exit", 0, null);
    vi.advanceTimersByTime(5000); // pending SIGKILL timeout must not fire
    expect(fake.kill).toHaveBeenCalledTimes(1);
  });

  it("stop() without a running server is a no-op", () => {
    const proc = new ServerProcess();
    expect(() => proc.stop()).not.toThrow();
    expect(proc.isRunning()).toBe(false);
  });

  it("dispose() stops the process", () => {
    const fake = makeFakeChild();
    const proc = new ServerProcess();
    proc.start({ port: 4096, spawn: () => fake.child });
    proc.dispose();
    expect(fake.kill).toHaveBeenCalledWith("SIGTERM");
    expect(proc.isRunning()).toBe(false);
  });
});

describe("isInsecureRemoteUrl", () => {
  it("local hosts are safe even over http", () => {
    expect(isInsecureRemoteUrl("http://127.0.0.1:4096")).toBe(false);
    expect(isInsecureRemoteUrl("http://localhost:4096")).toBe(false);
    expect(isInsecureRemoteUrl("http://[::1]:4096")).toBe(false);
  });

  it("remote hosts are insecure over http, not over https", () => {
    expect(isInsecureRemoteUrl("http://192.168.1.5:4096")).toBe(true);
    expect(isInsecureRemoteUrl("http://devbox.example:4096")).toBe(true);
    expect(isInsecureRemoteUrl("https://devbox.example")).toBe(false);
  });

  it("invalid URLs do not count as insecure", () => {
    expect(isInsecureRemoteUrl("not a url")).toBe(false);
  });
});
