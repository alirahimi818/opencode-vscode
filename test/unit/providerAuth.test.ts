/**
 * Providers tab, extension side (src/catalogUi.ts): API key, OAuth in the
 * browser with status polling, code entry, cancel – against a fake
 * controller (vscode is not touched on these paths).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));

import {
  OAUTH_POLL_MS,
  resetProviderAuth,
  runCatalogAction,
  type CatalogDeps
} from "../../src/catalogUi";
import type { ChatController } from "../../src/chatController";
import type { CatalogData, ProviderAuthView } from "../../src/protocol";

const ATTEMPT: ProviderAuthView = {
  providerID: "openai",
  attemptID: "att_1",
  url: "https://auth.example/login",
  instructions: "",
  mode: "auto",
  status: "pending"
};

function setup(attempt: ProviderAuthView = ATTEMPT) {
  const posted: CatalogData[] = [];
  const controller = {
    catalogLocation: () => ({ directory: "/w" }),
    listProviders: vi.fn(async () => []),
    connectProviderKey: vi.fn(async () => undefined),
    startProviderOAuth: vi.fn(async () => attempt),
    providerOAuthStatus: vi.fn(async () => ({ status: "pending" as const })),
    completeProviderOAuth: vi.fn(async () => undefined),
    cancelProviderOAuth: vi.fn(async () => undefined),
    disconnectProvider: vi.fn(async () => undefined),
    activateProviderCredential: vi.fn(async () => undefined),
    postCatalog: (data: CatalogData) => posted.push(data)
  };
  const deps: CatalogDeps = {
    controller: controller as unknown as ChatController,
    locale: "en",
    serverCommand: async () => "opencode",
    login: vi.fn(),
    openUrl: vi.fn()
  };
  return { controller, deps, posted, last: () => posted[posted.length - 1]! };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetProviderAuth();
});
afterEach(() => {
  resetProviderAuth();
  vi.useRealTimers();
});

describe("providers tab: sign-in actions", () => {
  it("API key: busy hint, store, then 'signed in' notice", async () => {
    const h = setup();
    await runCatalogAction(h.deps, { kind: "providerKey", providerID: "anthropic", key: " sk-1 " });
    expect(h.controller.connectProviderKey).toHaveBeenCalledWith("anthropic", "sk-1", undefined);
    expect(h.posted[0]!.busy).toBeTruthy();
    expect(h.last().what).toBe("providers");
    expect(h.last().notice).toMatchObject({ kind: "info" });
  });

  it("a failing key store shows the error on the providers tab", async () => {
    const h = setup();
    h.controller.connectProviderKey.mockRejectedValueOnce(new Error("invalid key"));
    await runCatalogAction(h.deps, { kind: "providerKey", providerID: "x", key: "k" });
    expect(h.last().what).toBe("providers");
    expect(h.last().notice?.kind).toBe("error");
    expect(h.last().notice?.text).toContain("invalid key");
  });

  it("OAuth auto: opens the browser, shows the attempt, polls until complete", async () => {
    const h = setup();
    await runCatalogAction(h.deps, {
      kind: "providerOAuth",
      providerID: "openai",
      methodID: "chatgpt"
    });
    expect(h.controller.startProviderOAuth).toHaveBeenCalledWith("openai", "chatgpt");
    expect(h.deps.openUrl).toHaveBeenCalledWith(ATTEMPT.url);
    expect(h.last().providerAuth).toEqual(ATTEMPT);

    await vi.advanceTimersByTimeAsync(OAUTH_POLL_MS);
    expect(h.controller.providerOAuthStatus).toHaveBeenCalledWith("openai", "att_1");
    expect(h.last().providerAuth).toEqual(ATTEMPT);

    h.controller.providerOAuthStatus.mockResolvedValueOnce({ status: "complete" } as never);
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_MS);
    expect(h.last().providerAuth).toBeUndefined();
    expect(h.last().notice).toMatchObject({ kind: "info" });
    // Polling stopped.
    const calls = h.controller.providerOAuthStatus.mock.calls.length;
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_MS * 3);
    expect(h.controller.providerOAuthStatus.mock.calls.length).toBe(calls);
  });

  it("OAuth failed: the attempt stays with status failed and the message", async () => {
    const h = setup();
    await runCatalogAction(h.deps, { kind: "providerOAuth", providerID: "openai", methodID: "m" });
    h.controller.providerOAuthStatus.mockResolvedValueOnce({
      status: "failed",
      message: "denied"
    } as never);
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_MS);
    expect(h.last().providerAuth).toMatchObject({ status: "failed", message: "denied" });
  });

  it("OAuth code: no polling; the pasted code completes the sign-in", async () => {
    const h = setup({ ...ATTEMPT, mode: "code", instructions: "Paste the code" });
    await runCatalogAction(h.deps, { kind: "providerOAuth", providerID: "openai", methodID: "m" });
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_MS * 2);
    expect(h.controller.providerOAuthStatus).not.toHaveBeenCalled();
    await runCatalogAction(h.deps, {
      kind: "providerOAuthCode",
      providerID: "openai",
      attemptID: "att_1",
      code: " XY-12 "
    });
    expect(h.controller.completeProviderOAuth).toHaveBeenCalledWith("openai", "att_1", "XY-12");
    expect(h.last().providerAuth).toBeUndefined();
  });

  it("cancel: server attempt deleted, polling stops; a new start cancels the old one", async () => {
    const h = setup();
    await runCatalogAction(h.deps, { kind: "providerOAuth", providerID: "openai", methodID: "m" });
    await runCatalogAction(h.deps, { kind: "providerOAuth", providerID: "openai", methodID: "m" });
    expect(h.controller.cancelProviderOAuth).toHaveBeenCalledTimes(1);
    await runCatalogAction(h.deps, {
      kind: "providerOAuthCancel",
      providerID: "openai",
      attemptID: "att_1"
    });
    expect(h.controller.cancelProviderOAuth).toHaveBeenCalledTimes(2);
    expect(h.last().providerAuth).toBeUndefined();
    await vi.advanceTimersByTimeAsync(OAUTH_POLL_MS * 3);
    expect(h.controller.providerOAuthStatus).not.toHaveBeenCalled();
  });

  it("API key with a name; switching the active sign-in", async () => {
    const h = setup();
    await runCatalogAction(h.deps, {
      kind: "providerKey",
      providerID: "anthropic",
      key: "sk-2",
      label: " private "
    });
    expect(h.controller.connectProviderKey).toHaveBeenCalledWith("anthropic", "sk-2", "private");
    await runCatalogAction(h.deps, { kind: "providerActivate", credentialID: "cred_2" });
    expect(h.controller.activateProviderCredential).toHaveBeenCalledWith("cred_2");
    expect(h.last().what).toBe("providers");
  });

  it("disconnect and terminal fallback", async () => {
    const h = setup();
    await runCatalogAction(h.deps, { kind: "providerDisconnect", credentialID: "cred_1" });
    expect(h.controller.disconnectProvider).toHaveBeenCalledWith("cred_1");
    await runCatalogAction(h.deps, { kind: "providerTerminal" });
    expect(h.deps.login).toHaveBeenCalled();
  });
});
