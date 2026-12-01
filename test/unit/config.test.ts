/**
 * ConfigService tests: effective password (setting opencodeChat.password
 * vs. SecretStorage), setPassword (store/delete), hasPassword and service
 * discovery (discovered service vs. explicit serverUrl) – with a mocked
 * "vscode" module (getConfiguration + ExtensionContext.secrets) and a
 * mocked discovery module.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

/** Shared state for the mock factory and tests (hoisted). */
const { configValues, secrets, discoveryState } = vi.hoisted(() => ({
  configValues: new Map<string, unknown>([["password", ""]]),
  secrets: new Map<string, string>(),
  discoveryState: {
    result: null as { baseUrl: string; password: string; version: string; pid: number } | null,
    error: undefined as unknown
  }
}));

vi.mock("vscode", () => ({
  env: { remoteName: "wsl" },
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) =>
        configValues.has(key) ? configValues.get(key) : fallback,
      inspect: (key: string) => ({
        defaultValue: key === "serverUrl" ? "http://127.0.0.1:4096" : undefined,
        globalValue: configValues.has(key) ? (configValues.get(key) as string) : undefined,
        workspaceValue: undefined,
        workspaceFolderValue: undefined
      })
    }),
    onDidChangeConfiguration: () => ({ dispose: () => undefined })
  }
}));

vi.mock("../../src/serviceDiscovery", () => ({
  discoverService: vi.fn(async () => {
    if (discoveryState.error !== undefined) throw discoveryState.error;
    return discoveryState.result;
  })
}));

import {
  ConfigService,
  explicitServerUrl,
  LEGACY_PASSWORD_SECRET_KEY,
  passwordSecretKey,
  resolvePassword
} from "../../src/config";

/** Key the ConfigService uses in the test (remoteName "wsl"). */
const PASSWORD_SECRET_KEY = passwordSecretKey("wsl");

function makeContext(): vscode.ExtensionContext {
  return {
    secrets: {
      get: (key: string) => Promise.resolve(secrets.get(key)),
      store: (key: string, value: string) => {
        secrets.set(key, value);
        return Promise.resolve();
      },
      delete: (key: string) => {
        secrets.delete(key);
        return Promise.resolve();
      },
      onDidChange: () => ({ dispose: () => undefined })
    }
  } as unknown as vscode.ExtensionContext;
}

function service(): ConfigService {
  return new ConfigService(makeContext());
}

const discoveredService = {
  baseUrl: "http://127.0.0.1:28894",
  password: "service-password",
  version: "2.4.3",
  pid: 40952
};

beforeEach(() => {
  configValues.clear();
  configValues.set("password", "");
  secrets.clear();
  discoveryState.result = null;
  discoveryState.error = undefined;
});

describe("resolvePassword", () => {
  it("uses the secret when the setting is empty", () => {
    expect(resolvePassword("", "secret")).toBe("secret");
    expect(resolvePassword("", undefined)).toBeUndefined();
  });

  it("gives precedence to a non-empty setting", () => {
    expect(resolvePassword("from-setting", "secret")).toBe("from-setting");
    expect(resolvePassword("from-setting", undefined)).toBe("from-setting");
  });
});

describe("explicitServerUrl", () => {
  it("returns null when serverUrl is not set explicitly", () => {
    expect(explicitServerUrl()).toBeNull();
  });

  it("returns the set value (trailing slash stripped)", () => {
    configValues.set("serverUrl", "http://10.0.0.5:9999/");
    expect(explicitServerUrl()).toBe("http://10.0.0.5:9999");
  });

  it("returns null for an empty set value", () => {
    configValues.set("serverUrl", "");
    expect(explicitServerUrl()).toBeNull();
  });
});

describe("ConfigService.get", () => {
  it("returns the secret when the setting is empty", async () => {
    secrets.set(PASSWORD_SECRET_KEY, "secret");
    expect((await service().get()).password).toBe("secret");
  });

  it("returns the setting when non-empty (precedence)", async () => {
    configValues.set("password", "from-setting");
    secrets.set(PASSWORD_SECRET_KEY, "secret");
    expect((await service().get()).password).toBe("from-setting");
  });

  it("returns undefined when neither setting nor secret exists", async () => {
    expect((await service().get()).password).toBeUndefined();
  });

  it("reads the remaining settings normally", async () => {
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe("http://127.0.0.1:4096");
    expect(cfg.discoveredService).toBeUndefined();
    expect(cfg.timeoutMs).toBe(30000);
    expect(cfg.includeWorkspace).toBe(false);
    expect(cfg.autoStartServer).toBe(true);
    expect(cfg.serverCommand).toBe("opencode");
  });

  it("uses a discovered service (URL + password) when serverUrl is not set", async () => {
    discoveryState.result = discoveredService;
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe(discoveredService.baseUrl);
    expect(cfg.password).toBe(discoveredService.password);
    expect(cfg.discoveredService).toBe(true);
  });

  it("always uses a discovered service's own password (old setting → 401 otherwise)", async () => {
    discoveryState.result = discoveredService;
    configValues.set("password", "from-setting");
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe(discoveredService.baseUrl);
    expect(cfg.password).toBe(discoveredService.password);
    expect(cfg.discoveredService).toBe(true);
  });

  it("prefers the discovered service's password over the secret", async () => {
    discoveryState.result = discoveredService;
    secrets.set(PASSWORD_SECRET_KEY, "secret");
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe(discoveredService.baseUrl);
    expect(cfg.password).toBe("service-password");
    expect(cfg.discoveredService).toBe(true);
  });

  it("falls back to the default when discovery finds nothing", async () => {
    discoveryState.result = null;
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe("http://127.0.0.1:4096");
    expect(cfg.discoveredService).toBeUndefined();
  });

  it("falls back to the default when discovery throws", async () => {
    discoveryState.error = new Error("boom");
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe("http://127.0.0.1:4096");
    expect(cfg.discoveredService).toBeUndefined();
  });

  it("respects an explicitly set serverUrl (no discovery)", async () => {
    configValues.set("serverUrl", "http://10.0.0.5:9999");
    discoveryState.result = discoveredService;
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe("http://10.0.0.5:9999");
    expect(cfg.password).toBeUndefined();
    expect(cfg.discoveredService).toBeUndefined();
  });
});

describe("passwordSecretKey (WSL and Windows separate)", () => {
  it("separates WSL remote and local Windows", () => {
    expect(passwordSecretKey("wsl", "linux")).toBe("opencodeChat.serverPassword.wsl-linux");
    expect(passwordSecretKey(undefined, "win32")).toBe("opencodeChat.serverPassword.local-win32");
    expect(passwordSecretKey("wsl", "linux")).not.toBe(passwordSecretKey(undefined, "win32"));
  });

  it("ignores the old shared key (password of the other environment)", async () => {
    secrets.set(LEGACY_PASSWORD_SECRET_KEY, "windows-side-password");
    expect((await service().get()).password).toBeUndefined();
  });

  it("setPassword writes only the environment-specific key", async () => {
    await service().setPassword("secret");
    expect(secrets.get(PASSWORD_SECRET_KEY)).toBe("secret");
    expect(secrets.has(LEGACY_PASSWORD_SECRET_KEY)).toBe(false);
  });
});

describe("ConfigService.setPassword", () => {
  it("stores a non-empty password in SecretStorage", async () => {
    await new ConfigService(makeContext()).setPassword("secret");
    expect(secrets.get(PASSWORD_SECRET_KEY)).toBe("secret");
  });

  it("removes the secret on an empty password", async () => {
    const svc = new ConfigService(makeContext());
    await svc.setPassword("secret");
    await svc.setPassword("");
    expect(secrets.has(PASSWORD_SECRET_KEY)).toBe(false);
  });
});

describe("ConfigService.hasPassword", () => {
  it("detects the effective password (setting or secret)", async () => {
    const svc = new ConfigService(makeContext());
    expect(await svc.hasPassword()).toBe(false);
    secrets.set(PASSWORD_SECRET_KEY, "secret");
    expect(await svc.hasPassword()).toBe(true);
    secrets.delete(PASSWORD_SECRET_KEY);
    configValues.set("password", "from-setting");
    expect(await svc.hasPassword()).toBe(true);
  });
});
