import { describe, expect, it } from "vitest";
import { markdownToPlainText } from "../../src/webview/plainText";

describe("markdownToPlainText", () => {
  it("removes inline Markdown syntax", () => {
    expect(
      markdownToPlainText("# Title\n\nSome **bold**, *em*, `code` and [a link](https://x.y).")
    ).toBe("Title\n\nSome bold, em, code and a link.");
  });

  it("keeps code blocks verbatim without fences", () => {
    expect(markdownToPlainText("Run:\n\n```bash\nnpm test && echo <ok>\n```")).toBe(
      "Run:\n\nnpm test && echo <ok>"
    );
  });

  it("renders lists with bullets, numbers, tasks and nesting", () => {
    const src = "- one\n- [x] done\n  1. nested\n  2. more\n\n3. three\n4. four";
    expect(markdownToPlainText(src)).toBe(
      "• one\n• [x] done\n  1. nested\n  2. more\n\n3. three\n4. four"
    );
  });

  it("renders tables tab-separated and unwraps blockquotes", () => {
    expect(markdownToPlainText("| a | b |\n|---|---|\n| 1 | **2** |\n\n> quoted")).toBe(
      "a\tb\n1\t2\n\nquoted"
    );
  });

  it("decodes entities, escapes and strips inline HTML", () => {
    expect(markdownToPlainText("a \\* b &lt; c &amp; <i>d</i> &#1587;")).toBe("a * b < c & d س");
  });

  it("keeps RTL text untouched", () => {
    expect(markdownToPlainText("**سلام** دنیا")).toBe("سلام دنیا");
  });

  it("returns an empty string for empty input", () => {
    expect(markdownToPlainText("")).toBe("");
  });
});
