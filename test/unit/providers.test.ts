/**
 * Model providers and sign-in: parser of the `/api/integration` responses.
 * Fixtures are trimmed shapes of a live server 2.4.3 (no secrets – credential
 * infos only carry id, label, method, status).
 */
import { describe, expect, it } from "vitest";
import {
  activeCredentials,
  toAttemptStatus,
  toOAuthAttempt,
  toPlanLimits,
  toProviderViews
} from "../../src/chat/providers";

const LIST = {
  location: { directory: "/w" },
  data: [
    {
      id: "openai",
      name: "OpenAI",
      methods: [
        { type: "key" },
        { type: "env", names: ["OPENAI_API_KEY"] },
        { id: "chatgpt-token-sharing", type: "oauth", label: "Sign in with ChatGPT" }
      ],
      connections: []
    },
    {
      id: "github-copilot",
      name: "GitHub Copilot",
      methods: [
        { type: "env", names: ["COPILOT_GITHUB_TOKEN"] },
        {
          id: "device",
          type: "oauth",
          label: "Login with GitHub Copilot",
          form: [{ key: "deploymentType", type: "string", required: true }]
        }
      ],
      connections: []
    },
    {
      id: "anthropic",
      name: "Anthropic",
      methods: [{ type: "key" }, { type: "env", names: ["ANTHROPIC_API_KEY"] }],
      connections: [
        { type: "credential", id: "cred_1", label: "work", method: "key" },
        {
          type: "credential",
          id: "cred_2",
          label: "",
          method: "oauth",
          status: { status: "needs_auth", message: "token expired" }
        },
        { type: "env", name: "ANTHROPIC_API_KEY" }
      ]
    },
    {
      id: "twos",
      name: "TwoS KI",
      methods: [{ type: "key", label: "Manually enter API Key" }],
      connections: []
    },
    {
      id: "mcp_54d03abee7d4e11b",
      name: "context7",
      metadata: { source: "mcp" },
      methods: [{ id: "oauth", type: "oauth", label: "OAuth" }],
      connections: []
    },
    { id: "", name: "broken", methods: [], connections: [] },
    "garbage"
  ]
};

describe("toProviderViews", () => {
  const views = toProviderViews(LIST, new Set(["twos"]));

  it("sorts signed in, then usable (models), then by name; MCP sign-ins left out", () => {
    expect(views.map((v) => v.id)).toEqual(["anthropic", "twos", "github-copilot", "openai"]);
  });

  it("maps methods: key, oauth without form; forms → one terminal entry; env as names", () => {
    const openai = views.find((v) => v.id === "openai")!;
    expect(openai.methods).toEqual([
      { kind: "key" },
      { kind: "oauth", id: "chatgpt-token-sharing", label: "Sign in with ChatGPT" }
    ]);
    expect(openai.envNames).toEqual(["OPENAI_API_KEY"]);
    const copilot = views.find((v) => v.id === "github-copilot")!;
    expect(copilot.methods).toEqual([{ kind: "terminal", label: "Login with GitHub Copilot" }]);
    expect(views.find((v) => v.id === "twos")!.methods).toEqual([
      { kind: "key", label: "Manually enter API Key" }
    ]);
  });

  it("only credentials count as removable sign-ins; needs_auth is passed on", () => {
    const a = views.find((v) => v.id === "anthropic")!;
    expect(a.credentials).toEqual([
      { id: "cred_1", label: "work", method: "key" },
      { id: "cred_2", label: "", method: "oauth", needsAuth: "token expired" }
    ]);
    expect(a.hasModels).toBe(false);
    expect(views.find((v) => v.id === "twos")!.hasModels).toBe(true);
  });

  it("tolerates broken bodies", () => {
    expect(toProviderViews(null, new Set())).toEqual([]);
    expect(toProviderViews({ data: {} }, new Set())).toEqual([]);
  });
});

describe("OAuth attempt", () => {
  it("toOAuthAttempt maps the attempt (mode auto/code)", () => {
    const body = {
      data: {
        attemptID: "att_1",
        url: "https://auth.example/x",
        instructions: "Enter code ABCD",
        mode: "code",
        paste: true,
        time: { created: 1, expires: 2 }
      }
    };
    expect(toOAuthAttempt(body, "openai")).toEqual({
      providerID: "openai",
      attemptID: "att_1",
      url: "https://auth.example/x",
      instructions: "Enter code ABCD",
      mode: "code",
      status: "pending"
    });
    expect(toOAuthAttempt({ data: { attemptID: "a" } }, "x")).toBeUndefined();
  });

  it("toAttemptStatus: pending / complete / failed with message", () => {
    expect(toAttemptStatus({ data: { status: "pending", time: {} } })).toEqual({
      status: "pending"
    });
    expect(toAttemptStatus({ data: { status: "complete" } })).toEqual({ status: "complete" });
    expect(toAttemptStatus({ data: { status: "failed", message: "denied" } })).toEqual({
      status: "failed",
      message: "denied"
    });
    expect(toAttemptStatus(null)).toEqual({ status: "pending" });
  });
});

describe("several sign-ins per provider", () => {
  it("activeCredentials keeps only id → active (secret values dropped)", () => {
    const body = {
      data: [
        {
          id: "cred_1",
          integrationID: "anthropic",
          label: "work",
          active: true,
          value: { type: "key", key: "sk-SECRET" }
        },
        {
          id: "cred_2",
          integrationID: "anthropic",
          label: "",
          active: false,
          value: { type: "key", key: "sk-OTHER" }
        },
        { id: "cred_3", label: "no flag" }
      ]
    };
    const m = activeCredentials(body);
    expect([...m]).toEqual([
      ["cred_1", true],
      ["cred_2", false]
    ]);
    expect(JSON.stringify([...m])).not.toContain("SECRET");
    expect(activeCredentials(null).size).toBe(0);
  });

  it("toProviderViews marks the active credential", () => {
    const views = toProviderViews(
      LIST,
      new Set(),
      new Map([
        ["cred_1", true],
        ["cred_2", false]
      ])
    );
    const a = views.find((v) => v.id === "anthropic")!;
    expect(a.credentials.map((c) => [c.id, c.active])).toEqual([
      ["cred_1", true],
      ["cred_2", false]
    ]);
  });
});

describe("toPlanLimits", () => {
  it("null data (own provider keys, live 2.4.3) → undefined", () => {
    expect(toPlanLimits({ location: { directory: "/w" }, data: null })).toBeUndefined();
    expect(toPlanLimits(null)).toBeUndefined();
  });

  it("maps meters and budgets; labels from models, vendors or empty (all)", () => {
    const v = toPlanLimits({
      data: {
        workspace: {
          id: "wrk_1",
          name: "Ali",
          usageURL: "https://opencode.ai/workspace/wrk_1/usage"
        },
        go: {
          rolling: { percent: 42.5, limited: false, resetsAt: 1000 },
          weekly: { percent: 120, limited: true, resetsAt: 2000 },
          monthly: { percent: -3, limited: false, resetsAt: 3000 }
        },
        budgets: [
          {
            id: "b1",
            limit: 50,
            spent: 12.5,
            scope: "combined",
            per: "set",
            coverage: "all",
            models: [],
            vendors: [],
            picked: true,
            shared: false,
            resetsAt: 4000
          },
          {
            id: "b2",
            limit: 10,
            spent: 10,
            scope: "each",
            per: "model",
            coverage: "models",
            models: [{ providerID: "x", modelID: "m1", name: "Model One" }],
            vendors: ["anthropic"],
            picked: false,
            shared: false,
            resetsAt: 5000
          },
          {
            id: "b3",
            limit: 5,
            spent: 1,
            scope: "each",
            per: "model",
            coverage: "models",
            models: [],
            vendors: ["openai", "google"],
            picked: false,
            shared: true,
            resetsAt: 6000
          }
        ]
      }
    })!;
    expect(v.workspace).toBe("Ali");
    expect(v.usageURL).toBe("https://opencode.ai/workspace/wrk_1/usage");
    expect(v.meters).toEqual([
      { period: "rolling", percent: 42.5, limited: false, resetsAt: 1000 },
      { period: "weekly", percent: 100, limited: true, resetsAt: 2000 },
      { period: "monthly", percent: 0, limited: false, resetsAt: 3000 }
    ]);
    expect(v.budgets.map((b) => [b.id, b.label, b.spent, b.limit])).toEqual([
      ["b1", "", 12.5, 50],
      ["b2", "Model One", 10, 10],
      ["b3", "openai, google", 1, 5]
    ]);
  });

  it("without the go plan only budgets", () => {
    const v = toPlanLimits({ data: { workspace: { id: "w", usageURL: "" }, budgets: [] } })!;
    expect(v).toEqual({ workspace: "w", usageURL: "", meters: [], budgets: [] });
  });
});
