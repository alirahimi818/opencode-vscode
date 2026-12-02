import { describe, expect, it } from "vitest";
import { AGENT_LIBRARY, libraryAgentFile } from "../../src/chat/agentLibrary";
import { isValidSkillName } from "../../src/chat/skillTemplate";

describe("agent library", () => {
  it("unique, valid agent names with description and prompt", () => {
    const ids = AGENT_LIBRARY.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of AGENT_LIBRARY) {
      expect(isValidSkillName(a.id)).toBe(true);
      expect(a.description.length).toBeGreaterThan(30);
      expect(a.prompt.trim().length).toBeGreaterThan(100);
    }
    // Built-in agents must not be shadowed.
    expect(ids).not.toContain("build");
    expect(ids).not.toContain("plan");
    expect(ids).not.toContain("general");
    expect(ids).not.toContain("explore");
  });

  it("read-only agents deny edits in the frontmatter, others have no permission block", () => {
    const reviewer = libraryAgentFile(AGENT_LIBRARY.find((a) => a.id === "reviewer")!);
    expect(reviewer.split("\n").slice(0, 7)).toEqual([
      "---",
      `description: ${JSON.stringify(AGENT_LIBRARY.find((a) => a.id === "reviewer")!.description)}`,
      "mode: subagent",
      "permission:",
      "  edit: deny",
      "  bash: ask",
      "---"
    ]);
    const tests = libraryAgentFile(AGENT_LIBRARY.find((a) => a.id === "test-writer")!);
    expect(tests).not.toContain("permission:");
    expect(tests).toContain("mode: subagent\n---\n\nYou write automated tests.");
  });
});
