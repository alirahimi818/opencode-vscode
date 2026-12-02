import { describe, expect, it } from "vitest";
import { SKILL_LIBRARY, librarySkillFile } from "../../src/chat/skillLibrary";
import { isValidSkillName } from "../../src/chat/skillTemplate";

describe("skill library", () => {
  it("unique, valid skill names with a description and a body", () => {
    const ids = SKILL_LIBRARY.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of SKILL_LIBRARY) {
      expect(isValidSkillName(s.id)).toBe(true);
      expect(s.description.length).toBeGreaterThan(30);
      expect(s.body.trim().startsWith("# ")).toBe(true);
    }
  });

  it("SKILL.md: frontmatter with name and quoted description, then the body", () => {
    const skill = SKILL_LIBRARY.find((s) => s.id === "code-review")!;
    const file = librarySkillFile(skill);
    const lines = file.split("\n");
    expect(lines.slice(0, 4)).toEqual([
      "---",
      "name: code-review",
      `description: ${JSON.stringify(skill.description)}`,
      "---"
    ]);
    expect(file).toContain("# Code review");
    expect(file.endsWith("\n")).toBe(true);
  });
});
