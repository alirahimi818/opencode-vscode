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
    { id: "opencode", name: "OpenCode", description: " Hilfe ", path: "skill://opencode/SKILL.md" },
    { id: "alpha", name: "alpha", path: "/home/u/.claude/skills/alpha/SKILL.md" },
    { id: "alpha", name: "doppelt", path: "/x" },
    { name: "ohne-id" },
    "quatsch"
  ];

  it("ordnet Herkunft zu, entfernt Doppelte/Ungültige und sortiert nach Name", () => {
    expect(toSkillItems(raw, "/w/proj")).toEqual([
      { id: "alpha", name: "alpha", scope: "user", path: "/home/u/.claude/skills/alpha/SKILL.md" },
      {
        id: "opencode",
        name: "OpenCode",
        description: "Hilfe",
        scope: "builtin",
        path: "skill://opencode/SKILL.md"
      },
      { id: "zeta", name: "zeta", scope: "project", path: "/w/proj/.claude/skills/zeta/SKILL.md" }
    ]);
  });

  it("ohne Workspace gibt es keine Projekt-Skills; kein Array → leer", () => {
    expect(toSkillItems(raw).find((s) => s.id === "zeta")?.scope).toBe("user");
    expect(toSkillItems({ data: [] })).toEqual([]);
  });
});

describe("toMcpItems / locationQuery", () => {
  it("mappt Status inkl. Fehlertext, unbekannte Status → unknown", () => {
    expect(
      toMcpItems([
        { name: "pw", status: { status: "connected" } },
        { name: "bad", status: { status: "failed", error: "exit 1" } },
        { name: "neu", status: { status: "irgendwas" } },
        { status: { status: "connected" } }
      ])
    ).toEqual([
      { name: "bad", status: "failed", error: "exit 1" },
      { name: "neu", status: "unknown" },
      { name: "pw", status: "connected" }
    ]);
  });

  it("kodiert location[directory] wie der Server es erwartet", () => {
    expect(locationQuery({ directory: "/w/my proj" })).toBe(
      "?location%5Bdirectory%5D=%2Fw%2Fmy%20proj"
    );
    expect(locationQuery()).toBe("");
  });
});

describe("Skill-Anhänge im Prompt und im Protokoll", () => {
  it("toPromptInput: Skill-Chips → skills[{id}], ohne Doppelte, ohne files", () => {
    const input = toPromptInput("los", [
      { id: "skill:a", kind: "skill", label: "a", skillID: "a" },
      { id: "skill:a2", kind: "skill", label: "a", skillID: "a" },
      { id: "skill:b", kind: "skill", label: "b", skillID: "b" }
    ]);
    expect(input).toEqual({ text: "los", files: undefined, skills: [{ id: "a" }, { id: "b" }] });
  });

  it("ohne Skill-Chips kein skills-Feld", () => {
    expect(toPromptInput("x", [])).not.toHaveProperty("skills");
  });

  it("validiert Skill-Anhänge und neue Nachrichten", () => {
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
  it("validiert Skill-Namen", () => {
    expect(isValidSkillName("review-pr")).toBe(true);
    expect(isValidSkillName("a1")).toBe(true);
    expect(isValidSkillName("Review")).toBe(false);
    expect(isValidSkillName("a--b")).toBe(false);
    expect(isValidSkillName("-a")).toBe(false);
    expect(isValidSkillName("a".repeat(65))).toBe(false);
  });

  it("Pfade: Projekt unter .opencode/skills, ohne Workspace keiner", () => {
    expect(skillFilePath("project", "x", "/w/p")).toBe("/w/p/.opencode/skills/x/SKILL.md");
    expect(skillFilePath("project", "x")).toBeUndefined();
    expect(skillFilePath("global", "x")).toMatch(/opencode\/skills\/x\/SKILL\.md$/);
  });

  it("Frontmatter: Beschreibung mit Doppelpunkt wird gequotet", () => {
    const md = skillTemplate("x", "Use when: reviewing");
    expect(md.startsWith('---\nname: x\ndescription: "Use when: reviewing"\n---\n')).toBe(true);
    expect(skillTemplate("x", "Simple text")).toContain("description: Simple text\n");
  });

  it("Agent-Prompt nennt Name, Datei und Zweck", () => {
    const p = skillAuthoringPrompt("x", "tut y", "/w/p/.opencode/skills/x/SKILL.md");
    expect(p).toContain('"x"');
    expect(p).toContain("/w/p/.opencode/skills/x/SKILL.md");
    expect(p).toContain("tut y");
  });
});

describe("Protokoll: Verwaltungs-Modal", () => {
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
    expect(ok({ kind: "unbekannt" })).toBe(false);
  });

  it("validiert catalog-Daten", () => {
    const ok = (data: unknown): boolean => isExtensionMessage({ type: "catalog", data });
    expect(ok({ what: "mcp", hasWorkspace: true, mcp: [{ name: "a", status: "connected" }] })).toBe(
      true
    );
    expect(ok({ what: "mcp", hasWorkspace: true, mcp: [{ name: "a", status: "kaputt" }] })).toBe(
      false
    );
    expect(ok({ what: "skills", hasWorkspace: false, notice: { text: "x", kind: "warn" } })).toBe(
      false
    );
    expect(ok({ what: "skills" })).toBe(false);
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

  it("ohne Titel, Kosten und Tokens → leer", () => {
    expect(isEmptySession(base)).toBe(true);
    expect(isEmptySession({ ...base, title: "  " } as SessionV2Info)).toBe(true);
  });

  it("Titel, Kosten oder Tokens → nicht leer", () => {
    expect(isEmptySession({ ...base, title: "Hallo" } as SessionV2Info)).toBe(false);
    expect(isEmptySession({ ...base, cost: 0.01 })).toBe(false);
    expect(
      isEmptySession({
        ...base,
        tokens: { input: 5, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
      })
    ).toBe(false);
  });
});
