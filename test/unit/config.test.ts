/**
 * ConfigService-Tests: effektives Passwort (Einstellung opencodeChat.password
 * vs. SecretStorage), setPassword (store/delete) und hasPassword – mit
 * mocktem "vscode"-Modul (getConfiguration + ExtensionContext.secrets).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

/** Gemeinsamer Zustand für Mock-Factory und Tests (hoisted). */
const { configValues, secrets } = vi.hoisted(() => ({
  configValues: new Map<string, unknown>([["password", ""]]),
  secrets: new Map<string, string>()
}));

vi.mock("vscode", () => ({
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) =>
        configValues.has(key) ? configValues.get(key) : fallback
    }),
    onDidChangeConfiguration: () => ({ dispose: () => undefined })
  }
}));

import { ConfigService, PASSWORD_SECRET_KEY, resolvePassword } from "../../src/config";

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

beforeEach(() => {
  configValues.clear();
  configValues.set("password", "");
  secrets.clear();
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

describe("ConfigService.get", () => {
  function service(): ConfigService {
    return new ConfigService(makeContext());
  }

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
    expect(cfg.timeoutMs).toBe(30000);
    expect(cfg.includeWorkspace).toBe(false);
    expect(cfg.autoStartServer).toBe(true);
    expect(cfg.serverCommand).toBe("opencode");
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
