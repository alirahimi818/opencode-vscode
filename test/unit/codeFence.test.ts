/**
 * Unit tests for the code auto-detection in Markdown source (codeFence.ts):
 * bare code runs must be promoted to fenced blocks (which get the code block
 * chrome with the copy button), while prose, Markdown structure, existing
 * fences and inline code spans (kept in the text; they get a copy button in
 * the DOM instead) must stay untouched.
 */
import { describe, expect, it } from "vitest";
import { autoFenceCode, fenceCodeRuns, guessLanguage } from "../../src/webview/codeFence";

function expectFenced(markdown: string, codeLine: string): void {
  const out = autoFenceCode(markdown);
  expect(out).toContain("```");
  expect(out).toContain(codeLine);
  const fenced = out.split("```").length - 1;
  expect(fenced % 2).toBe(0); // balanced fences
}

describe("autoFenceCode", () => {
  it("fences a bare Python run and guesses the language", () => {
    const md = "Run this:\ndef foo():\n    return 42\n";
    const out = autoFenceCode(md);
    expect(out).toContain("```python\ndef foo():\n    return 42\n```");
    expect(out).not.toContain("```Run this");
  });

  it("fences a bare JavaScript run", () => {
    const out = autoFenceCode("const x = 1;\nconst y = x + 1;");
    expect(out).toContain("```javascript");
    expect(out).toMatch(/```javascript\nconst x = 1;\nconst y = x \+ 1;\n```/);
  });

  it("fences valid JSON and guesses json", () => {
    const out = autoFenceCode('{\n  "a": 1,\n  "b": [true, null]\n}');
    expect(out).toContain("```json");
  });

  it("fences consecutive CLI commands as bash", () => {
    const out = autoFenceCode("cd src\nnpm run build");
    expect(out).toContain("```bash");
  });

  it("fences a shebang script", () => {
    const out = autoFenceCode("#!/bin/bash\necho hello");
    expect(out).toContain("```bash");
    expect(out).toContain("echo hello");
  });

  it("fences a single strong line with code punctuation", () => {
    expectFenced("const answer = 42;", "const answer = 42;");
  });

  it("does not fence a prose sentence that merely starts with a code word", () => {
    expect(autoFenceCode("import the file manually")).not.toContain("```");
    expect(autoFenceCode("let me know when it is done")).not.toContain("```");
  });

  it("does not fence prose with parentheses and commas", () => {
    expect(autoFenceCode("I saw that (twice), really.")).not.toContain("```");
    const md = "First, read the docs (see the wiki).\nSecond, run the test suite.";
    expect(autoFenceCode(md)).toBe(md);
  });

  it("does not touch headings, lists, tables and quotes", () => {
    const md = [
      "# Title",
      "",
      "- item one",
      "- item two",
      "",
      "> quoted text",
      "",
      "| a | b |",
      "| - | - |",
      "| 1 | 2 |"
    ].join("\n");
    expect(autoFenceCode(md)).toBe(md);
  });

  it("does not touch an existing fence (including backticks inside)", () => {
    const md = "```python\nprint(`not inline`)\n```\ndone";
    expect(autoFenceCode(md)).toBe(md);
  });

  it("does not re-fence 4-space-indented blocks (already code in Markdown)", () => {
    const md = "    already a code block\n    second line";
    expect(autoFenceCode(md)).toBe(md);
  });

  it("fences indented code inside a list item, keeping it in the item", () => {
    const out = autoFenceCode("- first\n  def f():\n      pass\n- second");
    expect(out).toContain("  ```python\n  def f():\n      pass\n  ```");
  });

  it("keeps a leading prose line out of the fence", () => {
    const out = autoFenceCode("Run this:\ncd src\nnpm run build");
    expect(out).toContain("Run this:");
    const fenceStart = out.indexOf("```bash");
    expect(out.slice(0, fenceStart)).toBe("Run this:\n");
  });

  it("is idempotent", () => {
    const md = "Hello `x = 1` world\n\ndef f():\n    return 1\n";
    const once = autoFenceCode(md);
    expect(autoFenceCode(once)).toBe(once);
  });

  it("leaves RTL prose untouched", () => {
    const md = "این یک جملهٔ فارسی است (بدون کد).\nخط بعدی هم فارسی است.";
    expect(autoFenceCode(md)).toBe(md);
  });
});

describe("inline code spans", () => {
  it("stays inline in the source (no re-flowing of the sentence)", () => {
    const md = 'Use the `dir="auto"` attribute here.';
    expect(autoFenceCode(md)).toBe(md);
  });

  it("stays inline even when other lines get fenced", () => {
    const out = autoFenceCode('set the `dir="auto"` attribute.\n\ndef f():\n    return 1');
    expect(out).toContain('set the `dir="auto"` attribute.');
    expect(out).toContain("```python\ndef f():\n    return 1\n```");
  });
});

describe("guessLanguage", () => {
  it.each([
    ["function a() {\n  return 1;\n}", "javascript"],
    ["const n: number = 1;", "typescript"],
    ["def main():\n    print('hi')", "python"],
    ["#! /bin/bash\necho ok", "bash"],
    ['{\n  "k": 1\n}', "json"],
    ["SELECT id FROM t;", "sql"],
    ["#include <stdio.h>\nint main() {}", "cpp"],
    ["<?php echo 1;", "php"],
    ["func main() {\n\tfmt.Println(1)\n}", "go"],
    ["fn main() {\n    let x = 1;\n}", "rust"],
    ['<div class="x">hi</div>', "html"]
  ])("guesses %2 for %1", (code, lang) => {
    expect(guessLanguage(code)).toBe(lang);
  });

  it("returns empty for unknown code", () => {
    expect(guessLanguage("just some odd lines")).toBe("");
  });
});

describe("fenceCodeRuns", () => {
  it("splits runs at blank lines into separate blocks", () => {
    const out = fenceCodeRuns("const a = 1;\n\nconst b = 2;");
    expect(out).toBe("```javascript\nconst a = 1;\n```\n\n```javascript\nconst b = 2;\n```");
  });

  it("does not fence a run of only weak lines", () => {
    const out = fenceCodeRuns("  (see above)\n  (and below)");
    expect(out).not.toContain("```");
  });
});
