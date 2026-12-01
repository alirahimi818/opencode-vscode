/**
 * Rekonstruktion von Vorher/Nachher aus Server-Patches (src/chat/patch.ts).
 * Die Server-Patches enthalten ohne `context` die ganze Datei als Kontext
 * (live verifiziert gegen 15 Dateien eines echten Chats: „vorher“ war
 * byte-gleich mit dem Git-Stand).
 */
import { describe, expect, it } from "vitest";
import { excerptFromPatch, reconstructFromPatch } from "../../src/chat/patch";

const header = "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n";

describe("reconstructFromPatch", () => {
  it("baut beide Stände aus einem Voll-Kontext-Patch", () => {
    const patch = header + "@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n";
    expect(reconstructFromPatch(patch)).toEqual({ before: "a\nb\nc\n", after: "a\nB\nc\n" });
  });

  it("neu angelegte und gelöschte Dateien", () => {
    expect(reconstructFromPatch(header + "@@ -0,0 +1,2 @@\n+x\n+y\n")).toEqual({
      before: "",
      after: "x\ny\n"
    });
    expect(reconstructFromPatch(header + "@@ -1,2 +0,0 @@\n-x\n-y\n")).toEqual({
      before: "x\ny\n",
      after: ""
    });
  });

  it("beachtet „No newline at end of file“", () => {
    const patch = header + "@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n";
    expect(reconstructFromPatch(patch)).toEqual({ before: "a\nb", after: "a\nc\n" });
  });

  it("CRLF im Patch", () => {
    const patch = (header + "@@ -1,2 +1,2 @@\n a\n-b\n+c\n").replace(/\n/g, "\r\n");
    expect(reconstructFromPatch(patch)).toEqual({ before: "a\nb\n", after: "a\nc\n" });
  });

  it("null bei kurzem Kontext (Hunk beginnt nicht bei Zeile 1 bzw. Lücke)", () => {
    expect(reconstructFromPatch(header + "@@ -5,3 +5,3 @@\n a\n-b\n+B\n c\n")).toBeNull();
    const gap = header + "@@ -1,1 +1,1 @@\n-a\n+A\n@@ -9,1 +9,1 @@\n-z\n+Z\n";
    expect(reconstructFromPatch(gap)).toBeNull();
  });

  it("null bei kaputten Patches", () => {
    expect(reconstructFromPatch("")).toBeNull();
    expect(reconstructFromPatch(header + "@@ -1,3 +1,3 @@\n a\n")).toBeNull();
    expect(reconstructFromPatch(header + "@@ -1,1 +1,1 @@\n?x\n")).toBeNull();
  });

  it("mehrere lückenlose Hunks", () => {
    const patch = header + "@@ -1,2 +1,2 @@\n-a\n+A\n b\n@@ -3,1 +3,2 @@\n c\n+d\n";
    expect(reconstructFromPatch(patch)).toEqual({ before: "a\nb\nc\n", after: "A\nb\nc\nd\n" });
  });
});

describe("excerptFromPatch (kurzer Kontext, edit-Tool)", () => {
  it("nur die geänderten Bereiche, Hunks mit Markierungszeile", () => {
    const patch = header + "@@ -30,3 +30,4 @@\n a\n-b\n+B\n+C\n c\n@@ -90,1 +91,1 @@\n-z\n+Z\n";
    expect(excerptFromPatch(patch)).toEqual({
      before: "⋯ @@ 30 → 30 @@ ⋯\na\nb\nc\n⋯ @@ 90 → 91 @@ ⋯\nz\n",
      after: "⋯ @@ 30 → 30 @@ ⋯\na\nB\nC\nc\n⋯ @@ 90 → 91 @@ ⋯\nZ\n"
    });
    expect(excerptFromPatch("kein patch")).toBeNull();
  });
});
