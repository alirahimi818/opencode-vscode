import { describe, expect, it } from "vitest";
import { toPromptInput } from "../../src/chat/context";
import type { AttachmentRef } from "../../src/protocol";

const file = (over: Partial<AttachmentRef> = {}): AttachmentRef => ({
  id: "f1",
  kind: "file",
  label: "a.ts",
  uri: "file:///w/a.ts",
  ...over
});

describe("toPromptInput", () => {
  it("without attachments only the text", () => {
    expect(toPromptInput("Hello", [])).toEqual({ text: "Hello", files: undefined });
  });

  it("maps file attachments with label and description", () => {
    const out = toPromptInput("Check this", [
      file({ description: "Main file" }),
      { id: "f2", kind: "file", label: "b.ts", uri: "file:///w/b.ts" }
    ]);
    expect(out.text).toBe("Check this");
    expect(out.files).toEqual([
      { uri: "file:///w/a.ts", name: "a.ts", description: "Main file" },
      { uri: "file:///w/b.ts", name: "b.ts" }
    ]);
  });

  it("maps selection attachments via mention with start/end/text", () => {
    const out = toPromptInput("Fix", [
      file({
        id: "s1",
        kind: "selection",
        label: "b.ts",
        uri: "file:///w/b.ts",
        start: 10,
        end: 20,
        text: "selected"
      })
    ]);
    expect(out.files).toEqual([
      { uri: "file:///w/b.ts", name: "b.ts", mention: { start: 10, end: 20, text: "selected" } }
    ]);
  });

  it("ignores attachments without URI (except workspace)", () => {
    const out = toPromptInput("x", [
      { id: "nourl", kind: "file", label: "cryptic" },
      { id: "s2", kind: "selection", label: "no uri" }
    ]);
    expect(out.files).toBeUndefined();
  });

  it("selection without start/end is treated as a plain file", () => {
    const out = toPromptInput("x", [file({ kind: "selection", text: "text only" })]);
    expect(out.files).toEqual([{ uri: "file:///w/a.ts", name: "a.ts" }]);
  });

  it("workspace attachments are prepended as a preamble", () => {
    const out = toPromptInput("Question", [
      { id: "w1", kind: "workspace", label: "ProjectA", uri: "/w/a" },
      { id: "w2", kind: "workspace", label: "ProjectB" }
    ]);
    expect(out.files).toBeUndefined();
    expect(out.text).toBe("Workspace folders:\n- ProjectA (/w/a)\n- ProjectB\n\nQuestion");
  });

  it("combines workspace preamble with file attachments", () => {
    const out = toPromptInput("Question", [
      { id: "w1", kind: "workspace", label: "P", uri: "/p" },
      file()
    ]);
    expect(out.text).toBe("Workspace folders:\n- P (/p)\n\nQuestion");
    expect(out.files).toHaveLength(1);
  });

  it("maps image attachments as data-URI files", () => {
    const out = toPromptInput("Look", [
      {
        id: "img:1",
        kind: "image",
        label: "image.png",
        dataUrl: "data:image/png;base64,AA=="
      }
    ]);
    expect(out.files).toEqual([{ uri: "data:image/png;base64,AA==", name: "image.png" }]);
  });

  it("ignores image attachments without dataUrl", () => {
    const out = toPromptInput("x", [{ id: "img:2", kind: "image", label: "empty" }]);
    expect(out.files).toBeUndefined();
  });
});
