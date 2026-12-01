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
  { type: "renameSession", sessionID: "ses_abc", title: "Neuer Titel" },
  { type: "searchSessions", query: "foo" },
  { type: "searchSessions", query: "" },
  { type: "setSessionScope", scope: "project" },
  { type: "setSessionScope", scope: "all" },
  {
    type: "send",
    text: "Hallo",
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
        label: "Auswahl Zeile 1-3",
        start: 0,
        end: 12,
        text: "const a = 1"
      },
      { id: "att_3", kind: "workspace", label: "Workspace: dev", description: "/home/ali/dev" }
    ]
  },
  { type: "send", text: "", attachments: [] },
  { type: "runCommand", name: "init" },
  { type: "runCommand", name: "review", text: "fokus auf tests" },
  { type: "stop" },
  { type: "compactSession" },
  { type: "retry" },
  { type: "editResend", text: "Geänderte Frage" },
  { type: "selectModel", model: null },
  { type: "selectModel", model: { id: "qwen3.8-27b", providerID: "twos", variant: "high" } },
  { type: "setPermissionMode", mode: "ask" },
  { type: "setPermissionMode", mode: "auto" },
  { type: "setPermissionMode", mode: "bypass" },
  { type: "attachActiveFile" },
  { type: "attachSelection" },
  {
    type: "attachLocalFiles",
    files: [{ name: "bild.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" }]
  },
  {
    type: "attachLocalFiles",
    files: [
      { name: "a.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" },
      { name: "notiz.txt", mime: "text/plain", dataUrl: "data:text/plain;base64,aGk=" }
    ]
  },
  { type: "openInEditor" },
  { type: "openInEditor", sessionID: "ses_abc" },
  {
    type: "attachImages",
    images: [{ name: "bild.png", mime: "image/png", dataUrl: "data:image/png;base64,AA==" }]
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
    text: "Schau",
    attachments: [
      {
        id: "img:1",
        kind: "image",
        label: "bild.png",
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
  { type: "copyText", text: "some text" },
  { type: "insertAtCursor", text: "code", language: "typescript" },
  { type: "insertAtCursor", text: "code" },
  { type: "openCodeFile", code: "fn main() {}", language: "rust" }
];

describe("isWebviewMessage – gültige Nachrichten", () => {
  it.each(validMessages.map((m) => [m.type, m] as const))("akzeptiert %s", (_type, msg) => {
    expect(isWebviewMessage(msg)).toBe(true);
  });
});

describe("isWebviewMessage – abgelehnte Nachrichten", () => {
  const invalid = [
    "ready",
    42,
    null,
    undefined,
    true,
    [1, 2, 3],
    { type: "unknownMessage" },
    {},
    // "ready"-artige Meldungen dürfen keine zusätzlichen Felder tragen
    { type: "ready", extra: true },
    { type: "stop", junk: 1 },
    { type: "compactSession", junk: 1 },
    { type: "setPassword", extra: true },
    { type: "setServerUrl", extra: true },
    { type: "setupAction" },
    { type: "setupAction", action: "rm -rf" },
    { type: "webviewError" },
    { type: "webviewError", message: 42 },
    { type: "setSessionScope" },
    { type: "setSessionScope", scope: "workspace" },
    // fehlende / ungültige Pflichtfelder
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
    { type: "renameSession", sessionID: "ses_1", title: "" },
    { type: "renameSession", sessionID: "ses_1", title: "   " },
    { type: "send", text: "hi" },
    { type: "send", text: "hi", attachments: "none" },
    { type: "send", text: "hi", attachments: [{ id: "x", label: "y" }] }, // kind fehlt
    { type: "send", text: "hi", attachments: [{ id: "x", kind: "bogus", label: "y" }] },
    { type: "send", text: "hi", attachments: [{ id: "x", kind: "image", label: "y" }] }, // dataUrl fehlt
    {
      type: "send",
      text: "hi",
      attachments: [{ id: "x", kind: "image", label: "y", dataUrl: "http://a/b.png" }]
    },
    { type: "runCommand" }, // name fehlt
    { type: "runCommand", name: "" },
    { type: "runCommand", name: 7 },
    { type: "runCommand", name: "init", text: 42 },
    { type: "openInEditor", sessionID: "" },
    { type: "openInEditor", sessionID: 5 },
    { type: "attachImages" },
    { type: "attachImages", images: "x" },
    { type: "attachImages", images: [] }, // leeres Array
    { type: "attachImages", images: [{ name: "a", mime: "image/png" }] }, // dataUrl fehlt
    {
      type: "attachImages",
      images: [{ name: "a", mime: "image/png", dataUrl: "http://a/b.png" }]
    }, // keine data-URL
    {
      type: "attachImages",
      images: [{ name: "a", mime: "", dataUrl: "data:image/png;base64,AA==" }]
    }, // leeres mime
    { type: "attachLocalFiles" }, // files fehlt
    { type: "attachLocalFiles", files: "x" },
    { type: "attachLocalFiles", files: [] }, // leeres Array
    { type: "attachLocalFiles", files: [{ name: "a", mime: "text/plain" }] }, // dataUrl fehlt
    {
      type: "attachLocalFiles",
      files: [{ name: "a", mime: "text/plain", dataUrl: "http://a/b" }]
    }, // keine data-URL
    {
      type: "attachLocalFiles",
      files: [{ name: "a", mime: "text/plain", dataUrl: "data:text/plain;utf8,hi" }]
    }, // keine base64-data-URL
    { type: "editResend" },
    { type: "selectModel" },
    { type: "selectModel", model: {} },
    { type: "selectModel", model: { id: "only-id" } },
    { type: "setPermissionMode" }, // mode fehlt
    { type: "setPermissionMode", mode: "" },
    { type: "setPermissionMode", mode: "yolo" },
    { type: "approvePermission", sessionID: "s", requestID: "r", reply: "maybe" },
    { type: "approvePermission", sessionID: "s", reply: "once" },
    { type: "answerQuestion", sessionID: "s", requestID: "r", answers: ["opt"] },
    { type: "answerQuestion", sessionID: "s", requestID: "r", answers: [["ok"], ["", "leer"]] },
    { type: "answerQuestion", sessionID: "s", requestID: "r", answers: [[1, 2]] },
    { type: "copyText" },
    { type: "insertAtCursor", text: "x", language: 3 },
    { type: "openCodeFile", code: "x", language: "" },
    { type: "openCodeFile", code: "x" }
  ];

  it.each(invalid.map((m, i) => [`abfallt #${i}`, m] as const))("%s", (_label, msg) => {
    expect(isWebviewMessage(msg)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isExtensionMessage (eingehende Nachrichten auf der Webview-Seite)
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
  { type: "setupIssue", issue: { kind: "no-models" } },
  { type: "sessionList", sessions: [], activeID: null, scope: "all", projectAvailable: false },
  {
    type: "sessionList",
    sessions: [{ id: "ses_1", title: "Hallo", updatedAt: 1, location: "/w/p" }],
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
      { id: "m1", sessionID: "ses_1", role: "user", timestamp: 5, text: "Hallo", parts: [] }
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
    part: { id: "p1", kind: "text", text: "Hallo!" }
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
          header: "Auswahl",
          question: "Welche Option?",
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
    error: { code: "unreachable", message: "Server nicht erreichbar" }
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
      { id: "img:1", kind: "image", label: "bild.png", dataUrl: "data:image/png;base64,AA==" }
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
    commands: [{ name: "init", description: "Initialisiert das Projekt." }, { name: "review" }]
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
  { type: "toast", text: "Kopiert", kind: "info" },
  { type: "toast", text: "Fehler", kind: "error" }
];

describe("isExtensionMessage – gültige Nachrichten", () => {
  it.each(validExtensionMessages.map((m) => [m.type, m] as const))(
    "akzeptiert %s",
    (_type, msg) => {
      expect(isExtensionMessage(msg)).toBe(true);
    }
  );
});

describe("isExtensionMessage – abgelehnte Nachrichten", () => {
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
    { type: "setupIssue" },
    { type: "setupIssue", issue: { kind: "cli-missing" } },
    { type: "setupIssue", issue: { kind: "cli-outdated" } },
    { type: "setupIssue", issue: { kind: "whatever" } },
    { type: "sessionList" },
    { type: "sessionList", sessions: "x", activeID: null },
    // Umfang ist Pflicht
    { type: "sessionList", sessions: [], activeID: null },
    { type: "sessionList", sessions: [], activeID: null, scope: "mine", projectAvailable: true },
    { type: "sessionList", sessions: [], activeID: null, scope: "all" },
    {
      type: "chatState",
      sessionID: "s",
      messages: "nein",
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
      model: { id: "x" }, // providerID fehlt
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
    { type: "questionRequested", sessionID: "s", question: { requestID: "q" } }, // id fehlt
    { type: "questionResolved", sessionID: "s", requestID: "" },
    { type: "errorBanner", sessionID: "s", error: "text" },
    { type: "attachments", sessionID: "s", attachments: "keine" },
    { type: "attachments", sessionID: 5, attachments: [] },
    {
      type: "attachments",
      sessionID: "s",
      attachments: [{ id: "a", kind: "image", label: "b" }] // dataUrl fehlt
    },
    { type: "modelChanged", model: "x", models: [] },
    {
      type: "modelChanged",
      model: null,
      models: [
        { ref: { id: "x", providerID: "p" }, label: "L", variants: "high" } // kein Array
      ]
    },
    {
      type: "modelChanged",
      model: null,
      models: [
        { ref: { id: "x", providerID: "p" }, label: "L", variants: ["high", ""] } // leer
      ]
    },
    {
      type: "modelChanged",
      model: null,
      models: [
        { ref: { id: "x", providerID: "p" }, label: "L", context: "128k" } // kein Number
      ]
    },
    {
      type: "modelChanged",
      model: null,
      models: [{ ref: { id: "x", providerID: "p" }, label: "L", context: 0 }] // nicht > 0
    },
    {
      type: "modelChanged",
      model: null,
      models: [{ ref: { id: "x", providerID: "p" }, label: "L", vision: "ja" }] // kein Boolean
    },
    {
      type: "modelChanged",
      model: null,
      models: [{ ref: { id: "x", providerID: "p" }, label: "L", released: -5 }] // negativ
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
    }, // permissionMode fehlt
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
    }, // ungültiger Modus
    { type: "commands" }, // Feld fehlt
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

  it.each(invalid.map((m, i) => [`abfallt #${i}`, m] as const))("%s", (_label, msg) => {
    expect(isExtensionMessage(msg)).toBe(false);
  });
});
