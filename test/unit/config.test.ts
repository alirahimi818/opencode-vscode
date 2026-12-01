/**
 * ConfigService-Tests: effektives Passwort (Einstellung opencodeChat.password
 * vs. SecretStorage), setPassword (store/delete), hasPassword und die
 * Service-Discovery (erkannter Dienst vs. explizite serverUrl) – mit
 * mocktem "vscode"-Modul (getConfiguration + ExtensionContext.secrets) und
 * mocktem Discovery-Modul.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

/** Gemeinsamer Zustand für Mock-Factory und Tests (hoisted). */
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

/** Schlüssel, den der ConfigService im Test (remoteName "wsl") nutzt. */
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
  password: "service-passwort",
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
  it("nutzt das Secret, wenn die Einstellung leer ist", () => {
    expect(resolvePassword("", "geheim")).toBe("geheim");
    expect(resolvePassword("", undefined)).toBeUndefined();
  });

  it("gibt der nicht-leeren Einstellung den Vorrang", () => {
    expect(resolvePassword("aus-einstellung", "geheim")).toBe("aus-einstellung");
    expect(resolvePassword("aus-einstellung", undefined)).toBe("aus-einstellung");
  });
});

describe("explicitServerUrl", () => {
  it("liefert null, wenn serverUrl nicht explizit gesetzt ist", () => {
    expect(explicitServerUrl()).toBeNull();
  });

  it("liefert den gesetzten Wert (abschließender Slash wird gestrippt)", () => {
    configValues.set("serverUrl", "http://10.0.0.5:9999/");
    expect(explicitServerUrl()).toBe("http://10.0.0.5:9999");
  });

  it("liefert null bei leerem gesetztem Wert", () => {
    configValues.set("serverUrl", "");
    expect(explicitServerUrl()).toBeNull();
  });
});

describe("ConfigService.get", () => {
  it("gibt das Secret zurueck, wenn die Einstellung leer ist", async () => {
    secrets.set(PASSWORD_SECRET_KEY, "geheim");
    expect((await service().get()).password).toBe("geheim");
  });

  it("gibt das Setting zurueck, wenn es nicht leer ist (Vorrang)", async () => {
    configValues.set("password", "aus-einstellung");
    secrets.set(PASSWORD_SECRET_KEY, "geheim");
    expect((await service().get()).password).toBe("aus-einstellung");
  });

  it("gibt undefined zurueck, wenn weder Setting noch Secret vorhanden ist", async () => {
    expect((await service().get()).password).toBeUndefined();
  });

  it("liest die uebrigen Einstellungen normal", async () => {
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe("http://127.0.0.1:4096");
    expect(cfg.discoveredService).toBeUndefined();
    expect(cfg.timeoutMs).toBe(30000);
    expect(cfg.includeWorkspace).toBe(false);
    expect(cfg.autoStartServer).toBe(true);
    expect(cfg.serverCommand).toBe("opencode");
  });

  it("nutzt einen erkannten Dienst (URL + Passwort), wenn serverUrl nicht gesetzt ist", async () => {
    discoveryState.result = discoveredService;
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe(discoveredService.baseUrl);
    expect(cfg.password).toBe(discoveredService.password);
    expect(cfg.discoveredService).toBe(true);
  });

  it("nutzt für einen erkannten Dienst immer dessen Passwort (alte Einstellung → sonst 401)", async () => {
    discoveryState.result = discoveredService;
    configValues.set("password", "aus-einstellung");
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe(discoveredService.baseUrl);
    expect(cfg.password).toBe(discoveredService.password);
    expect(cfg.discoveredService).toBe(true);
  });

  it("gibt dem Passwort des erkannten Dienstes Vorrang vor dem Secret", async () => {
    discoveryState.result = discoveredService;
    secrets.set(PASSWORD_SECRET_KEY, "geheim");
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe(discoveredService.baseUrl);
    expect(cfg.password).toBe("service-passwort");
    expect(cfg.discoveredService).toBe(true);
  });

  it("springt auf den Default zurueck, wenn die Discovery nichts findet", async () => {
    discoveryState.result = null;
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe("http://127.0.0.1:4096");
    expect(cfg.discoveredService).toBeUndefined();
  });

  it("springt auf den Default zurueck, wenn die Discovery wirft", async () => {
    discoveryState.error = new Error("boom");
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe("http://127.0.0.1:4096");
    expect(cfg.discoveredService).toBeUndefined();
  });

  it("respektiert eine explizit gesetzte serverUrl (keine Discovery)", async () => {
    configValues.set("serverUrl", "http://10.0.0.5:9999");
    discoveryState.result = discoveredService;
    const cfg = await service().get();
    expect(cfg.baseUrl).toBe("http://10.0.0.5:9999");
    expect(cfg.password).toBeUndefined();
    expect(cfg.discoveredService).toBeUndefined();
  });
});

describe("passwordSecretKey (WSL und Windows getrennt)", () => {
  it("trennt WSL-Remote und lokales Windows", () => {
    expect(passwordSecretKey("wsl", "linux")).toBe("opencodeChat.serverPassword.wsl-linux");
    expect(passwordSecretKey(undefined, "win32")).toBe("opencodeChat.serverPassword.local-win32");
    expect(passwordSecretKey("wsl", "linux")).not.toBe(passwordSecretKey(undefined, "win32"));
  });

  it("ignoriert den alten gemeinsamen Schlüssel (Passwort der anderen Umgebung)", async () => {
    secrets.set(LEGACY_PASSWORD_SECRET_KEY, "passwort-der-windows-seite");
    expect((await service().get()).password).toBeUndefined();
  });

  it("setPassword schreibt nur den umgebungsspezifischen Schlüssel", async () => {
    await service().setPassword("geheim");
    expect(secrets.get(PASSWORD_SECRET_KEY)).toBe("geheim");
    expect(secrets.has(LEGACY_PASSWORD_SECRET_KEY)).toBe(false);
  });
});

describe("ConfigService.setPassword", () => {
  it("speichert ein nicht-leeres Passwort im SecretStorage", async () => {
    await new ConfigService(makeContext()).setPassword("geheim");
    expect(secrets.get(PASSWORD_SECRET_KEY)).toBe("geheim");
  });

  it("entfernt das Secret bei leerem Passwort", async () => {
    const svc = new ConfigService(makeContext());
    await svc.setPassword("geheim");
    await svc.setPassword("");
    expect(secrets.has(PASSWORD_SECRET_KEY)).toBe(false);
  });
});

describe("ConfigService.hasPassword", () => {
  it("erkennt das effektive Passwort (Setting oder Secret)", async () => {
    const svc = new ConfigService(makeContext());
    expect(await svc.hasPassword()).toBe(false);
    secrets.set(PASSWORD_SECRET_KEY, "geheim");
    expect(await svc.hasPassword()).toBe(true);
    secrets.delete(PASSWORD_SECRET_KEY);
    configValues.set("password", "aus-einstellung");
    expect(await svc.hasPassword()).toBe(true);
  });
});
