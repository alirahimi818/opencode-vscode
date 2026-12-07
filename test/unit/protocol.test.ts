import { describe, expect, it } from "vitest";
import {
  isExtensionMessage,
  isWebviewMessage,
  type ExtensionToWebview,
  type WebviewToExtension
} from "../../src/protocol";

const validMessages: WebviewToExtension[] = [
  { type: "ready" },
  { type: "webviewError", message: "Uncaught TypeError: x is not a function" },
  { type: "webviewError", message: "" },
  { type: "newSession" },
  { type: "newChatTab" },
  { type: "selectChatTab", id: "tab-1" },
  { type: "closeChatTab", id: "tab-2" },
  { type: "switchSession", sessionID: "ses_abc" },
  { type: "renameSession", sessionID: "ses_abc", title: "New title" },
  { type: "searchSessions", query: "foo" },
  { type: "searchSessions", query: "" },
  { type: "setSessionScope", scope: "project" },
  { type: "setSessionScope", scope: "all" },
  { type: "setSessionScope", scope: "archived" },
  { type: "archiveSession", sessionID: "ses_abc", archived: true },
  { type: "archiveSession", sessionID: "ses_abc", archived: false },
  { type: "forkSession" },
  { type: "exportSession", sessionID: "ses_abc" },
  { type: "backgroundTools" },
  { type: "cancelQueued", messageID: "msg_abc" },
  { type: "openCatalog", what: "permissions" },
  { type: "openCatalog", what: "stats" },
  { type: "catalogAction", action: { kind: "deletePermission", id: "psv_1" } },
  { type: "catalogAction", action: { kind: "statsRange", range: "7d" } },
  { type: "catalogAction", action: { kind: "rulePut", key: "tests-only", text: "Only tests" } },
  { type: "catalogAction", action: { kind: "rulePut", key: "cfg.v2", text: "{}", json: true } },
  { type: "catalogAction", action: { kind: "ruleDelete", key: "tests-only" } },
  { type: "newWorktreeChat", name: "feature-x" },
  { type: "newWorktreeChat", name: "fix_1.2", branch: "main" },
  { type: "removeWorktree", directory: "/data/opencode/worktree/p/feature-x" },
  { type: "removeWorktree", directory: "/data/opencode/worktree/p/feature-x", force: true },
  { type: "openWorktree", directory: "/data/opencode/worktree/p/feature-x" },
  { type: "listBranches" },
  { type: "openCatalog", what: "providers" },
  { type: "catalogAction", action: { kind: "providerKey", providerID: "openai", key: "sk" } },
  { type: "catalogAction", action: { kind: "providerOAuth", providerID: "openai", methodID: "m" } },
  {
    type: "catalogAction",
    action: { kind: "providerOAuthCode", providerID: "openai", attemptID: "a", code: "c" }
  },
  {
    type: "catalogAction",
    action: { kind: "providerOAuthCancel", providerID: "openai", attemptID: "a" }
  },
  { type: "catalogAction", action: { kind: "providerDisconnect", credentialID: "cred_1" } },
  { type: "catalogAction", action: { kind: "providerTerminal" } },
  { type: "catalogAction", action: { kind: "providerActivate", credentialID: "cred_2" } },
  {
    type: "catalogAction",
    action: { kind: "providerKey", providerID: "openai", key: "sk", label: "work" }
  },
  { type: "forkSession", beforeMessageID: "msg_1" },
  { type: "forkSession", beforeMessageID: "msg_1", prefill: "Hi" },
  {
    type: "send",
    text: "Hello",
    attachments: [
      {
        id: "att_1",
        kind: "file",
        label: "src/main.ts",
        uri: "file:///w/src/main.ts",
        relativePath: "src/main.ts"
      },
      {
        id: "att_2",
        kind: "selection",
        label: "Selection lines 1-3",
        start: 0,
        end: 12,
        text: "const a = 1"
      },
      { id: "att_3", kind: "workspace", label: "Workspace: dev", description: "/home/ali/dev" }
    ]
  },
  { type: "send", text: "", attachments: [] },
  { type: "runCommand", name: "init" },
  { type: "runCommand", name: "review", text: "focus on tests" },
  { type: "stop" },
  { type: "compactSession" },
  { type: "retry" },
  { type: "editResend", text: "Edited question" },
  { type: "selectModel", model: null },
  { type: "selectModel", model: { id: "qwen3.8-27b", providerID: "twos", variant: "high" } },
  { type: "setPermissionMode", mode: "ask" },
  { type: "setPermissionMode", mode: "auto" },
  { type: "setPermissionMode", mode: "bypass" },
  { type: "attachActiveFile" },
  { type: "attachSelection" },
  {
    type: "attachLocalFiles",
    files: [{ name: "image.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" }]
  },
  {
    type: "attachLocalFiles",
    files: [
      { name: "a.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" },
      { name: "note.txt", mime: "text/plain", dataUrl: "data:text/plain;base64,aGk=" }
    ]
  },
  { type: "openInEditor" },
  { type: "openInEditor", sessionID: "ses_abc" },
  {
    type: "attachImages",
    images: [{ name: "image.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" }]
  },
  {
    type: "attachImages",
    images: [
      { name: "a.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" },
      { name: "b.jpg", mime: "image/jpeg", dataUrl: "data:image/jpeg;base64,BB==" }
    ]
  },
  {
    type: "send",
    text: "Look",
    attachments: [
      {
        id: "img:1",
        kind: "image",
        label: "image.png",
        dataUrl: "data:image/png;base64,AA=="
      }
    ]
  },
  { type: "removeAttachment", id: "att_1" },
  { type: "approvePermission", sessionID: "ses_abc", requestID: "per_1", reply: "once" },
  { type: "approvePermission", sessionID: "ses_abc", requestID: "per_1", reply: "always" },
  { type: "approvePermission", sessionID: "ses_abc", requestID: "per_1", reply: "reject" },
  {
    type: "answerQuestion",
    sessionID: "ses_abc",
    requestID: "q_1",
    answers: [["opt1"], ["opt2", "opt3"]]
  },
  { type: "reconnect" },
  { type: "restartServer" },
  { type: "setPassword" },
  { type: "setServerUrl" },
  { type: "setupAction", action: "install" },
  { type: "setupAction", action: "locateCli" },
  { type: "setupAction", action: "login" },
  { type: "setupAction", action: "changePort" },
  { type: "copyText", text: "some text" },
  { type: "insertAtCursor", text: "code", language: "typescript" },
  { type: "insertAtCursor", text: "code" },
  { type: "openCodeFile", code: "fn main() {}", language: "rust" }
];

describe("isWebviewMessage – valid messages", () => {
  it.each(validMessages.map((m) => [m.type, m] as const))("accepts %s", (_type, msg) => {
    expect(isWebviewMessage(msg)).toBe(true);
  });
});

describe("isWebviewMessage – rejected messages", () => {
  const invalid = [
    "ready",
    42,
    null,
    undefined,
    true,
    [1, 2, 3],
    { type: "unknownMessage" },
    {},
    // "ready"-like messages must not carry extra fields
    { type: "ready", extra: true },
    { type: "stop", junk: 1 },
    { type: "compactSession", junk: 1 },
    { type: "setPassword", extra: true },
    { type: "setServerUrl", extra: true },
    { type: "setupAction" },
    { type: "setupAction", action: "rm -rf" },
    { type: "newWorktreeChat", name: "../escape" },
    { type: "newWorktreeChat", name: "a/b" },
    { type: "newWorktreeChat", name: "-flag" },
    { type: "newWorktreeChat", name: "" },
    { type: "newWorktreeChat", name: "x", branch: "" },
    { type: "removeWorktree", directory: "" },
    { type: "removeWorktree", directory: "/x", force: "yes" },
    { type: "openWorktree" },
    { type: "listBranches", extra: 1 },
    { type: "catalogAction", action: { kind: "rulePut", key: "Upper", text: "x" } },
    { type: "catalogAction", action: { kind: "rulePut", key: "-x", text: "x" } },
    { type: "catalogAction", action: { kind: "rulePut", key: "ok", text: 1 } },
    { type: "catalogAction", action: { kind: "ruleDelete", key: "a/b" } },
    { type: "webviewError" },
    { type: "webviewError", message: 42 },
    { type: "setSessionScope" },
    { type: "setSessionScope", scope: "workspace" },
    // missing / invalid required fields
    { type: "switchSession" },
    { type: "switchSession", sessionID: "" },
    { type: "switchSession", sessionID: 5 },
    { type: "removeAttachment" },
    { type: "removeAttachment", id: 7 },
    { type: "selectChatTab" },
    { type: "selectChatTab", id: "" },
    { type: "selectChatTab", id: 5 },
    { type: "closeChatTab" },
    { type: "closeChatTab", id: "" },
    { type: "renameSession", sessionID: "ses_1" },
    { type: "archiveSession", sessionID: "ses_1" },
    { type: "archiveSession", sessionID: "x", archived: true },
    { type: "cancelQueued" },
    { type: "cancelQueued", messageID: "evil" },
    { type: "forkSession", beforeMessageID: "" },
    { type: "exportSession", sessionID: "x" },
    { type: "catalogAction", action: { kind: "deletePermission", id: "" } },
    { type: "catalogAction", action: { kind: "statsRange", range: "year" } },
    { type: "catalogAction", action: { kind: "providerKey", providerID: "openai", key: "" } },
    { type: "catalogAction", action: { kind: "providerOAuth", providerID: "openai" } },
    { type: "catalogAction", action: { kind: "providerDisconnect" } },
    { type: "catalogAction", action: { kind: "providerActivate" } },
    { type: "forkSession", beforeMessageID: "inbox_1" },
    { type: "forkSession", prefill: 5 },
    { type: "setSessionScope", scope: "archive" },
    { type: "renameSession", sessionID: "ses_1", title: "" },
    { type: "renameSession", sessionID: "ses_1", title: "   " },
    { type: "send", text: "hi" },
    { type: "send", text: "hi", attachments: "none" },
    { type: "send", text: "hi", attachments: [{ id: "x", label: "y" }] }, // kind missing
    { type: "send", text: "hi", attachments: [{ id: "x", kind: "bogus", label: "y" }] },
    { type: "send", text: "hi", attachments: [{ id: "x", kind: "image", label: "y" }] }, // dataUrl missing
    {
      type: "send",
      text: "hi",
      attachments: [{ id: "x", kind: "image", label: "y", dataUrl: "http://a/b.png" }]
    },
    { type: "runCommand" }, // name missing
    { type: "runCommand", name: "" },
    { type: "runCommand", name: 7 },
    { type: "runCommand", name: "init", text: 42 },
    { type: "openInEditor", sessionID: "" },
    { type: "openInEditor", sessionID: 5 },
    { type: "attachImages" },
    { type: "attachImages", images: "x" },
    { type: "attachImages", images: [] }, // empty array
    { type: "attachImages", images: [{ name: "a", mime: "image/png" }] }, // dataUrl missing
    {
      type: "attachImages",
      images: [{ name: "a", mime: "image/png", dataUrl: "http://a/b.png" }]
    }, // not a data URL
    {
      type: "attachImages",
      images: [{ name: "a", mime: "", dataUrl: "data:image/png;base64,AA==" }]
    }, // empty mime
    { type: "attachLocalFiles" }, // files missing
    { type: "attachLocalFiles", files: "x" },
    { type: "attachLocalFiles", files: [] }, // empty array
    { type: "attachLocalFiles", files: [{ name: "a", mime: "text/plain" }] }, // dataUrl missing
    {
      type: "attachLocalFiles",
      files: [{ name: "a", mime: "text/plain", dataUrl: "http://a/b" }]
    }, // not a data URL
    {
      type: "attachLocalFiles",
      files: [{ name: "a", mime: "text/plain", dataUrl: "data:text/plain;utf8,hi" }]
    }, // not a base64 data URL
    { type: "editResend" },
    { type: "selectModel" },
    { type: "selectModel", model: {} },
    { type: "selectModel", model: { id: "only-id" } },
    { type: "setPermissionMode" }, // mode missing
    { type: "setPermissionMode", mode: "" },
    { type: "setPermissionMode", mode: "yolo" },
    { type: "approvePermission", sessionID: "s", requestID: "r", reply: "maybe" },
    { type: "approvePermission", sessionID: "s", reply: "once" },
    { type: "answerQuestion", sessionID: "s", requestID: "r", answers: ["opt"] },
    { type: "answerQuestion", sessionID: "s", requestID: "r", answers: [["ok"], ["", "empty"]] },
    { type: "answerQuestion", sessionID: "s", requestID: "r", answers: [[1, 2]] },
    { type: "copyText" },
    { type: "insertAtCursor", text: "x", language: 3 },
    { type: "openCodeFile", code: "x", language: "" },
    { type: "openCodeFile", code: "x" }
  ];

  it.each(invalid.map((m, i) => [`rejected #${i}`, m] as const))("%s", (_label, msg) => {
    expect(isWebviewMessage(msg)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isExtensionMessage (incoming messages on the webview side)
// ---------------------------------------------------------------------------

const validExtensionMessages: ExtensionToWebview[] = [
  { type: "connection", status: "connected" },
  { type: "connection", status: "connecting" },
  { type: "connection", status: "disconnected" },
  { type: "connection", status: "auth-error", detail: "401" },
  { type: "connection", status: "unreachable", detail: "ECONNREFUSED" },
  { type: "setupIssue", issue: null },
  { type: "setupIssue", issue: { kind: "cli-missing", env: "WSL" } },
  {
    type: "setupIssue",
    issue: { kind: "cli-missing", env: "Windows", installCommand: "npm install -g @opencode/cli" }
  },
  { type: "setupIssue", issue: { kind: "cli-outdated", version: "1.19.6" } },
  { type: "setupIssue", issue: { kind: "start-failed", message: "boom" } },
  { type: "setupIssue", issue: { kind: "start-failed", message: "busy", portInUse: 49374 } },
  { type: "setupIssue", issue: { kind: "no-models" } },
  { type: "sessionList", sessions: [], activeID: null, scope: "all", projectAvailable: false },
  {
    type: "sessionList",
    sessions: [{ id: "ses_1", title: "Hello", updatedAt: 1, location: "/w/p" }],
    activeID: "ses_1",
    scope: "project",
    projectAvailable: true
  },
  {
    type: "chatState",
    sessionID: "",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask"
  },
  {
    type: "chatState",
    sessionID: "ses_1",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    usage: { contextUsed: 12345, contextTotal: 200000, sessionTokens: 54321, sessionCost: 0.1234 }
  },
  {
    type: "chatState",
    sessionID: "ses_1",
    messages: [],
    busy: false,
    attachments: [],
    permissions: [],
    questions: [],
    model: null,
    models: [],
    permissionMode: "ask",
    usage: { contextUsed: 12345, sessionTokens: 54321, sessionCost: 0 }
  },
  {
    type: "chatState",
    sessionID: "ses_1",
    messages: [
      { id: "m1", sessionID: "ses_1", role: "user", timestamp: 5, text: "Hello", parts: [] }
    ],
    busy: true,
    attachments: [],
    permissions: [],
    questions: [],
    model: { id: "qwen3.8-27b", providerID: "twos" },
    models: [
      { ref: { id: "qwen3.8-27b", providerID: "twos" }, label: "Qwen 3.8", providerName: "Twos" }
    ],
    permissionMode: "auto"
  },
  {
    type: "messageAdded",
    sessionID: "ses_1",
    message: { id: "m2", sessionID: "ses_1", role: "assistant", timestamp: 6, parts: [] }
  },
  { type: "textDelta", sessionID: "ses_1", messageID: "m2", partID: "p1", delta: "Hi" },
  {
    type: "partUpdated",
    sessionID: "ses_1",
    messageID: "m2",
    part: { id: "p1", kind: "text", text: "Hello!" }
  },
  {
    type: "messageUpdated",
    sessionID: "ses_1",
    message: { id: "m2", sessionID: "ses_1", role: "assistant", timestamp: 7, parts: [] }
  },
  { type: "messageRemoved", sessionID: "ses_1", messageID: "m2" },
  { type: "busyChanged", sessionID: "ses_1", busy: false, status: "idle" },
  {
    type: "permissionRequested",
    sessionID: "ses_1",
    permission: {
      id: "per_1",
      sessionID: "ses_1",
      action: "edit",
      resources: ["/tmp/a.txt"],
      metadata: {}
    }
  },
  {
    type: "permissionRequested",
    sessionID: "ses_1",
    permission: {
      id: "per_2",
      sessionID: "ses_1",
      action: "edit",
      resources: ["/tmp/a.txt"],
      metadata: {},
      autoApproved: true
    }
  },
  { type: "permissionResolved", sessionID: "ses_1", requestID: "per_1", reply: "once" },
  {
    type: "questionRequested",
    sessionID: "ses_1",
    question: {
      id: "q_1",
      sessionID: "ses_1",
      questions: [
        {
          header: "Choice",
          question: "Which option?",
          options: [
            { label: "A", description: "Option A" },
            { label: "B", description: "Option B" }
          ],
          multiple: false,
          custom: false
        }
      ]
    }
  },
  { type: "questionResolved", sessionID: "ses_1", requestID: "q_1" },
  { type: "errorBanner", sessionID: "ses_1", error: null },
  {
    type: "errorBanner",
    sessionID: "ses_1",
    error: { code: "unreachable", message: "Server unreachable" }
  },
  {
    type: "attachments",
    sessionID: "ses_1",
    attachments: [{ id: "a1", kind: "file", label: "main.ts", uri: "file:///w/main.ts" }]
  },
  { type: "attachments", sessionID: "", attachments: [] },
  {
    type: "attachments",
    sessionID: "",
    attachments: [
      { id: "img:1", kind: "image", label: "image.png", dataUrl: "data:image/png;base64,AA==" }
    ]
  },
  { type: "modelChanged", model: null, models: [] },
  {
    type: "modelChanged",
    model: { id: "qwen3.8-27b", providerID: "twos", variant: "high" },
    models: [
      {
        ref: { id: "qwen3.8-27b", providerID: "twos" },
        label: "Qwen 3.8",
        providerName: "Twos",
        variants: ["high", "low"],
        context: 128000,
        vision: true,
        released: Date.UTC(2025, 8, 1)
      }
    ]
  },
  { type: "commands", commands: [] },
  {
    type: "commands",
    commands: [{ name: "init", description: "Initializes the project." }, { name: "review" }]
  },
  { type: "focusInput" },
  { type: "chatTabs", tabs: [], activeId: "tab-1" },
  {
    type: "chatTabs",
    tabs: [
      { id: "tab-1", sessionID: null },
      { id: "tab-2", sessionID: "ses_1" }
    ],
    activeId: "tab-2"
  },
  { type: "toast", text: "Copied", kind: "info" },
  { type: "toast", text: "Error", kind: "error" },
  { type: "sessionTotals", sessionID: "ses_1", totals: { cost: 0.5, tokens: 1200 } },
  { type: "catalogStale", what: "mcp" },
  { type: "catalogStale", what: "instructions" },
  { type: "worktreeDirty", directory: "/data/opencode/worktree/p/x" },
  { type: "openWorktreeModal" },
  { type: "gitBranch" },
  { type: "gitBranch", branch: { current: "feat", default: "main" } },
  { type: "branches", branches: [] },
  { type: "branches", branches: ["main", "origin/main"] },
  {
    type: "catalog",
    data: {
      what: "instructions",
      hasWorkspace: true,
      rules: [
        { key: "tests-only", text: "Only tests", json: false },
        { key: "cfg", text: "{}", json: true }
      ]
    }
  },
  {
    type: "catalog",
    data: {
      what: "stats",
      hasWorkspace: true,
      planLimits: {
        workspace: "w",
        usageURL: "",
        meters: [{ period: "weekly", percent: 5, limited: false, resetsAt: 1 }],
        budgets: [{ id: "b", label: "", spent: 1, limit: 2, resetsAt: 0 }]
      }
    }
  },
  {
    type: "catalog",
    data: {
      what: "providers",
      hasWorkspace: false,
      providers: [
        {
          id: "openai",
          name: "OpenAI",
          credentials: [{ id: "c1", label: "", method: "key", needsAuth: "expired" }],
          envNames: ["OPENAI_API_KEY"],
          hasModels: true,
          methods: [{ kind: "key" }, { kind: "oauth", id: "m", label: "Sign in" }]
        }
      ],
      providerAuth: {
        providerID: "openai",
        attemptID: "a",
        url: "https://x",
        instructions: "",
        mode: "auto",
        status: "pending"
      }
    }
  }
];

describe("isExtensionMessage – valid messages", () => {
  it.each(validExtensionMessages.map((m) => [m.type, m] as const))("accepts %s", (_type, msg) => {
    expect(isExtensionMessage(msg)).toBe(true);
  });
});

describe("isExtensionMessage – rejected messages", () => {
  const invalid = [
    "connection",
    42,
    null,
    undefined,
    true,
    [1],
    { type: "unknownMessage" },
    {},
    { type: "connection" },
    { type: "connection", status: "bogus" },
    { type: "sessionTotals", sessionID: "ses_1", totals: { cost: "1", tokens: 2 } },
    { type: "sessionTotals", totals: { cost: 1, tokens: 2 } },
    { type: "catalogStale", what: "bogus" },
    { type: "worktreeDirty" },
    { type: "gitBranch", branch: { current: "" } },
    { type: "gitBranch", branch: "main" },
    { type: "branches", branches: ["main", ""] },
    { type: "branches" },
    { type: "catalog", data: { what: "instructions", hasWorkspace: true, rules: [{ key: "x" }] } },
    {
      type: "catalog",
      data: { what: "providers", hasWorkspace: true, providers: [{ id: "x", name: "X" }] }
    },
    {
      type: "catalog",
      data: {
        what: "providers",
        hasWorkspace: true,
        providerAuth: {
          providerID: "x",
          attemptID: "a",
          url: "",
          instructions: "",
          mode: "weird",
          status: "pending"
        }
      }
    },
    { type: "setupIssue" },
    { type: "setupIssue", issue: { kind: "cli-missing" } },
    { type: "setupIssue", issue: { kind: "cli-outdated" } },
    { type: "setupIssue", issue: { kind: "whatever" } },
    { type: "sessionList" },
    { type: "sessionList", sessions: "x", activeID: null },
    // scope is required
    { type: "sessionList", sessions: [], activeID: null },
    { type: "sessionList", sessions: [], activeID: null, scope: "mine", projectAvailable: true },
    { type: "sessionList", sessions: [], activeID: null, scope: "all" },
    {
      type: "chatState",
      sessionID: "s",
      messages: "no",
      busy: false,
      attachments: [],
      permissions: [],
      questions: [],
      model: null,
      models: []
    },
    {
      type: "chatState",
      sessionID: "s",
      messages: [],
      busy: "ja",
      attachments: [],
      permissions: [],
      questions: [],
      model: null,
      models: []
    },
    {
      type: "chatState",
      sessionID: "s",
      messages: [],
      busy: false,
      attachments: [],
      permissions: [],
      questions: [],
      model: null,
      models: [],
      usage: { contextUsed: -1, sessionTokens: 0, sessionCost: 0 }
    },
    {
      type: "chatState",
      sessionID: "s",
      messages: [],
      busy: false,
      attachments: [],
      permissions: [],
      questions: [],
      model: null,
      models: [],
      usage: { contextUsed: 0, contextTotal: 0, sessionTokens: 0, sessionCost: 0 }
    },
    {
      type: "chatState",
      sessionID: "s",
      messages: [],
      busy: false,
      attachments: [],
      permissions: [],
      questions: [],
      model: { id: "x" }, // providerID missing
      models: []
    },
    { type: "messageAdded", sessionID: "s", message: {} },
    { type: "messageAdded", sessionID: "", message: { id: "m" } },
    { type: "textDelta", sessionID: "s", messageID: "m", partID: "p", delta: 5 },
    { type: "partUpdated", sessionID: "s", messageID: "m", part: [] },
    { type: "messageRemoved", sessionID: "s" },
    { type: "busyChanged", sessionID: "s", busy: "true" },
    { type: "permissionRequested", sessionID: "s", permission: {} },
    { type: "permissionResolved", sessionID: "s", requestID: "r", reply: "maybe" },
    { type: "questionRequested", sessionID: "s", question: { requestID: "q" } }, // id missing
    { type: "questionResolved", sessionID: "s", requestID: "" },
    { type: "errorBanner", sessionID: "s", error: "text" },
    { type: "attachments", sessionID: "s", attachments: "none" },
    { type: "attachments", sessionID: 5, attachments: [] },
    {
      type: "attachments",
      sessionID: "s",
      attachments: [{ id: "a", kind: "image", label: "b" }] // dataUrl missing
    },
    { type: "modelChanged", model: "x", models: [] },
    {
      type: "modelChanged",
      model: null,
      models: [
        { ref: { id: "x", providerID: "p" }, label: "L", variants: "high" } // not an array
      ]
    },
    {
      type: "modelChanged",
      model: null,
      models: [
        { ref: { id: "x", providerID: "p" }, label: "L", variants: ["high", ""] } // empty
      ]
    },
    {
      type: "modelChanged",
      model: null,
      models: [
        { ref: { id: "x", providerID: "p" }, label: "L", context: "128k" } // not a number
      ]
    },
    {
      type: "modelChanged",
      model: null,
      models: [{ ref: { id: "x", providerID: "p" }, label: "L", context: 0 }] // not > 0
    },
    {
      type: "modelChanged",
      model: null,
      models: [{ ref: { id: "x", providerID: "p" }, label: "L", vision: "yes" }] // not a boolean
    },
    {
      type: "modelChanged",
      model: null,
      models: [{ ref: { id: "x", providerID: "p" }, label: "L", released: -5 }] // negative
    },
    {
      type: "chatState",
      sessionID: "s",
      messages: [],
      busy: false,
      attachments: [],
      permissions: [],
      questions: [],
      model: null,
      models: []
    }, // permissionMode missing
    {
      type: "chatState",
      sessionID: "s",
      messages: [],
      busy: false,
      attachments: [],
      permissions: [],
      questions: [],
      model: null,
      models: [],
      permissionMode: "yolo"
    }, // invalid mode
    { type: "commands" }, // field missing
    { type: "commands", commands: "x" },
    { type: "commands", commands: [{ name: "" }] },
    { type: "commands", commands: [{ name: "init", description: 5 }] },
    { type: "focusInput", extra: 1 },
    { type: "chatTabs", tabs: [], activeId: "" },
    { type: "chatTabs", activeId: "tab-1" },
    { type: "chatTabs", tabs: "x", activeId: "tab-1" },
    { type: "chatTabs", tabs: [{ id: "t", sessionID: 5 }], activeId: "t" },
    { type: "chatTabs", tabs: [{ sessionID: null }], activeId: "t" },
    { type: "toast", text: "x", kind: "bogus" }
  ];

  it.each(invalid.map((m, i) => [`rejected #${i}`, m] as const))("%s", (_label, msg) => {
    expect(isExtensionMessage(msg)).toBe(false);
  });
});
