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
  it("ohne Anhaengte nur den Text", () => {
    expect(toPromptInput("Hallo", [])).toEqual({ text: "Hallo", files: undefined });
  });

  it("mappt Datei-Anhaengte mit Label und Beschreibung", () => {
    const out = toPromptInput("Pruefe das", [
      file({ description: "Hauptdatei" }),
      { id: "f2", kind: "file", label: "b.ts", uri: "file:///w/b.ts" }
    ]);
    expect(out.text).toBe("Pruefe das");
    expect(out.files).toEqual([
      { uri: "file:///w/a.ts", name: "a.ts", description: "Hauptdatei" },
      { uri: "file:///w/b.ts", name: "b.ts" }
    ]);
  });

  it("mappt Auswahl-Anhaengte ueber mention mit Start/Ende/Text", () => {
    const out = toPromptInput("Fix", [
      file({
        id: "s1",
        kind: "selection",
        label: "b.ts",
        uri: "file:///w/b.ts",
        start: 10,
        end: 20,
        text: "ausgewaehlt"
      })
    ]);
    expect(out.files).toEqual([
      { uri: "file:///w/b.ts", name: "b.ts", mention: { start: 10, end: 20, text: "ausgewaehlt" } }
    ]);
  });

  it("ignoriert Anhaengte ohne URI (außer Workspace)", () => {
    const out = toPromptInput("x", [
      { id: "nourl", kind: "file", label: "kryptisch" },
      { id: "s2", kind: "selection", label: "ohne uri" }
    ]);
    expect(out.files).toBeUndefined();
  });

  it("Selection ohne Start/Ende wird als normale Datei behandelt", () => {
    const out = toPromptInput("x", [file({ kind: "selection", text: "nur Text" })]);
    expect(out.files).toEqual([{ uri: "file:///w/a.ts", name: "a.ts" }]);
  });

  it("Workspace-Anhaengte werden als Praeambul vorangestellt", () => {
    const out = toPromptInput("Frage", [
      { id: "w1", kind: "workspace", label: "ProjektA", uri: "/w/a" },
      { id: "w2", kind: "workspace", label: "ProjektB" }
    ]);
    expect(out.files).toBeUndefined();
    expect(out.text).toBe("Workspace folders:\n- ProjektA (/w/a)\n- ProjektB\n\nFrage");
  });

  it("kombiniert Workspace-Praeambul mit Datei-Anhaengte", () => {
    const out = toPromptInput("Frage", [
      { id: "w1", kind: "workspace", label: "P", uri: "/p" },
      file()
    ]);
    expect(out.text).toBe("Workspace folders:\n- P (/p)\n\nFrage");
    expect(out.files).toHaveLength(1);
  });

  it("mappt Bild-Anhaengte als data-URI-Dateien", () => {
    const out = toPromptInput("Schau", [
      {
        id: "img:1",
        kind: "image",
        label: "bild.png",
        dataUrl: "data:image/png;base64,AA=="
      }
    ]);
    expect(out.files).toEqual([{ uri: "data:image/png;base64,AA==", name: "bild.png" }]);
  });

  it("ignoriert Bild-Anhaenge ohne dataUrl", () => {
    const out = toPromptInput("x", [{ id: "img:2", kind: "image", label: "leer" }]);
    expect(out.files).toBeUndefined();
  });
});
