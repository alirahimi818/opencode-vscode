import { describe, expect, it } from "vitest";
import {
  isValidSkillName,
  skillAuthoringPrompt,
  skillFilePath,
  skillTemplate
} from "../../src/chat/skillTemplate";
import { isEmptySession, locationQuery, toMcpItems, toSkillItems } from "../../src/chat/sessions";
import type { SessionV2Info } from "@opencode-ai/sdk/v2/types";
import { toPromptInput } from "../../src/chat/context";
import { isExtensionMessage, isWebviewMessage } from "../../src/protocol";

describe("toSkillItems", () => {
  const raw = [
    { id: "zeta", name: "zeta", path: "/w/proj/.claude/skills/zeta/SKILL.md", content: "" },
    { id: "opencode", name: "OpenCode", description: " Help ", path: "skill://opencode/SKILL.md" },
    { id: "alpha", name: "alpha", path: "/home/u/.claude/skills/alpha/SKILL.md" },
    { id: "alpha", name: "duplicate", path: "/x" },
    { name: "no-id" },
    "garbage"
  ];

  it("assigns origin, drops duplicates/invalid entries and sorts by name", () => {
    expect(toSkillItems(raw, "/w/proj")).toEqual([
      { id: "alpha", name: "alpha", scope: "user", path: "/home/u/.claude/skills/alpha/SKILL.md" },
      {
        id: "opencode",
        name: "OpenCode",
        description: "Help",
        scope: "builtin",
        path: "skill://opencode/SKILL.md"
      },
      { id: "zeta", name: "zeta", scope: "project", path: "/w/proj/.claude/skills/zeta/SKILL.md" }
    ]);
  });

  it("no project skills without workspace; non-array → empty", () => {
    expect(toSkillItems(raw).find((s) => s.id === "zeta")?.scope).toBe("user");
    expect(toSkillItems({ data: [] })).toEqual([]);
  });
});

describe("toMcpItems / locationQuery", () => {
  it("maps status incl. error text, unknown status → unknown", () => {
    expect(
      toMcpItems([
        { name: "pw", status: { status: "connected" } },
        { name: "bad", status: { status: "failed", error: "exit 1" } },
        { name: "new", status: { status: "whatever" } },
        { status: { status: "connected" } }
      ])
    ).toEqual([
      { name: "bad", status: "failed", error: "exit 1" },
      { name: "new", status: "unknown" },
      { name: "pw", status: "connected" }
    ]);
  });

  it("encodes location[directory] the way the server expects", () => {
    expect(locationQuery({ directory: "/w/my proj" })).toBe(
      "?location%5Bdirectory%5D=%2Fw%2Fmy%20proj"
    );
    expect(locationQuery()).toBe("");
  });
});

describe("skill attachments in prompt and protocol", () => {
  it("toPromptInput: skill chips → skills[{id}], no duplicates, no files", () => {
    const input = toPromptInput("go", [
      { id: "skill:a", kind: "skill", label: "a", skillID: "a" },
      { id: "skill:a2", kind: "skill", label: "a", skillID: "a" },
      { id: "skill:b", kind: "skill", label: "b", skillID: "b" }
    ]);
    expect(input).toEqual({ text: "go", files: undefined, skills: [{ id: "a" }, { id: "b" }] });
  });

  it("no skills field without skill chips", () => {
    expect(toPromptInput("x", [])).not.toHaveProperty("skills");
  });

  it("validates skill attachments and new messages", () => {
    const chip = { id: "skill:a", kind: "skill", label: "a", skillID: "a" };
    expect(isWebviewMessage({ type: "send", text: "x", attachments: [chip] })).toBe(true);
    expect(
      isWebviewMessage({ type: "send", text: "x", attachments: [{ ...chip, skillID: "" }] })
    ).toBe(false);
    expect(isWebviewMessage({ type: "attachSkill", skillID: "a" })).toBe(true);
    expect(isWebviewMessage({ type: "attachSkill" })).toBe(false);
    expect(isWebviewMessage({ type: "openCatalog", what: "mcp" })).toBe(true);
    expect(isWebviewMessage({ type: "openCatalog", what: "x" })).toBe(false);
    expect(
      isExtensionMessage({ type: "skills", skills: [{ id: "a", name: "a", scope: "user" }] })
    ).toBe(true);
    expect(
      isExtensionMessage({ type: "skills", skills: [{ id: "a", name: "a", scope: "?" }] })
    ).toBe(false);
    expect(isExtensionMessage({ type: "setInput", text: "hi" })).toBe(true);
  });
});

describe("skillTemplate", () => {
  it("validates skill names", () => {
    expect(isValidSkillName("review-pr")).toBe(true);
    expect(isValidSkillName("a1")).toBe(true);
    expect(isValidSkillName("Review")).toBe(false);
    expect(isValidSkillName("a--b")).toBe(false);
    expect(isValidSkillName("-a")).toBe(false);
    expect(isValidSkillName("a".repeat(65))).toBe(false);
  });

  it("paths: project under .opencode/skills, none without workspace", () => {
    expect(skillFilePath("project", "x", "/w/p")).toBe("/w/p/.opencode/skills/x/SKILL.md");
    expect(skillFilePath("project", "x")).toBeUndefined();
    expect(skillFilePath("global", "x")).toMatch(/opencode\/skills\/x\/SKILL\.md$/);
  });

  it("frontmatter: description with a colon is quoted", () => {
    const md = skillTemplate("x", "Use when: reviewing");
    expect(md.startsWith('---\nname: x\ndescription: "Use when: reviewing"\n---\n')).toBe(true);
    expect(skillTemplate("x", "Simple text")).toContain("description: Simple text\n");
  });

  it("agent prompt names name, file and purpose", () => {
    const p = skillAuthoringPrompt("x", "does y", "/w/p/.opencode/skills/x/SKILL.md");
    expect(p).toContain('"x"');
    expect(p).toContain("/w/p/.opencode/skills/x/SKILL.md");
    expect(p).toContain("does y");
  });
});

describe("protocol: management modal", () => {
  it("validiert catalogAction", () => {
    const ok = (action: unknown): boolean => isWebviewMessage({ type: "catalogAction", action });
    expect(ok({ kind: "openSkillFile", id: "a" })).toBe(true);
    expect(
      ok({ kind: "createSkill", name: "a", description: "b", scope: "global", mode: "agent" })
    ).toBe(true);
    expect(
      ok({ kind: "createSkill", name: "a", description: "", scope: "global", mode: "agent" })
    ).toBe(false);
    expect(ok({ kind: "mcp", name: "pw", op: "connect" })).toBe(true);
    expect(ok({ kind: "mcp", name: "pw", op: "rm -rf" })).toBe(false);
    expect(ok({ kind: "addMcp", name: "pw", scope: "project", preset: "playwright" })).toBe(true);
    expect(ok({ kind: "addMcp", name: "pw", scope: "project" })).toBe(false);
    expect(ok({ kind: "addMcp", name: "pw", scope: "x", url: "https://a" })).toBe(false);
    expect(ok({ kind: "mcp", name: "pw", op: "showBrowser" })).toBe(true);
    expect(ok({ kind: "mcp", name: "pw", op: "hideBrowser" })).toBe(true);
    expect(ok({ kind: "installSkill", id: "code-review", scope: "project" })).toBe(true);
    expect(ok({ kind: "installSkill", id: "code-review", scope: "x" })).toBe(false);
    expect(ok({ kind: "installSkill", id: "", scope: "global" })).toBe(false);
    expect(ok({ kind: "installAgent", id: "reviewer", scope: "global" })).toBe(true);
    expect(ok({ kind: "installAgent", id: "reviewer" })).toBe(false);
    expect(ok({ kind: "unknown" })).toBe(false);
  });

  it("validates catalog data", () => {
    const ok = (data: unknown): boolean => isExtensionMessage({ type: "catalog", data });
    expect(ok({ what: "mcp", hasWorkspace: true, mcp: [{ name: "a", status: "connected" }] })).toBe(
      true
    );
    expect(ok({ what: "mcp", hasWorkspace: true, mcp: [{ name: "a", status: "broken" }] })).toBe(
      false
    );
    expect(ok({ what: "skills", hasWorkspace: false, notice: { text: "x", kind: "warn" } })).toBe(
      false
    );
    expect(ok({ what: "skills" })).toBe(false);
    expect(
      ok({
        what: "mcp",
        hasWorkspace: true,
        presets: [{ id: "sentry", title: "Sentry", kind: "remote", signIn: true }],
        mcp: [{ name: "pw", status: "connected", browser: "headless" }]
      })
    ).toBe(true);
    expect(ok({ what: "mcp", hasWorkspace: true, presets: ["playwright"] })).toBe(false);
    expect(
      ok({
        what: "mcp",
        hasWorkspace: true,
        mcp: [{ name: "pw", status: "connected", browser: "x" }]
      })
    ).toBe(false);
    expect(
      ok({ what: "skills", hasWorkspace: true, skillLibrary: [{ id: "debug", description: "d" }] })
    ).toBe(true);
    expect(ok({ what: "skills", hasWorkspace: true, skillLibrary: [{ id: "" }] })).toBe(false);
    expect(
      ok({
        what: "agents",
        hasWorkspace: true,
        agentLibrary: [{ id: "reviewer", description: "d", mode: "subagent", readOnly: true }]
      })
    ).toBe(true);
    expect(
      ok({
        what: "agents",
        hasWorkspace: true,
        agentLibrary: [{ id: "x", description: "d", mode: "all" }]
      })
    ).toBe(false);
    expect(isExtensionMessage({ type: "showCatalog", what: "mcp" })).toBe(true);
  });
});

describe("isEmptySession", () => {
  const base = {
    id: "ses_x",
    projectID: "p",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1 }
  } as unknown as SessionV2Info;

  it("without title, cost and tokens → empty", () => {
    expect(isEmptySession(base)).toBe(true);
    expect(isEmptySession({ ...base, title: "  " } as SessionV2Info)).toBe(true);
  });

  it("title, cost or tokens → not empty", () => {
    expect(isEmptySession({ ...base, title: "Hello" } as SessionV2Info)).toBe(false);
    expect(isEmptySession({ ...base, cost: 0.01 })).toBe(false);
    expect(
      isEmptySession({
        ...base,
        tokens: { input: 5, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
      })
    ).toBe(false);
  });

  it("a fork (copied history, zero usage) → not empty", () => {
    const fork = {
      ...base,
      fork: { sessionID: "ses_p", boundary: { type: "through", messageID: "msg_1" } }
    } as unknown as SessionV2Info;
    expect(isEmptySession(fork)).toBe(false);
  });
});
