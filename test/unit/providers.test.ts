/**
 * Model providers and sign-in: parser of the `/api/integration` responses.
 * Fixtures are trimmed shapes of a live server 2.4.3 (no secrets – credential
 * infos only carry id, label, method, status).
 */
import { describe, expect, it } from "vitest";
import { toAttemptStatus, toOAuthAttempt, toProviderViews } from "../../src/chat/providers";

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
