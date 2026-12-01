import { describe, expect, it } from "vitest";
import {
  PERMISSION_MODES,
  sessionRulesFor,
  shouldAutoApprove,
  type PermissionMode
} from "../../src/chat/permissionMode";

describe("permissionMode", () => {
  it("PERMISSION_MODES nennt genau die drei Modi in Menue-Reihenfolge", () => {
    expect(PERMISSION_MODES).toEqual(["ask", "auto", "bypass"]);
  });

  it("ask genehmigt nichts automatisch", () => {
    for (const action of ["edit", "write", "patch", "bash", "webfetch", "read"]) {
      expect(shouldAutoApprove("ask", action)).toBe(false);
    }
  });

  it("auto genehmigt nur Datei-Actions (edit/write/patch)", () => {
    for (const action of ["edit", "write", "patch"]) {
      expect(shouldAutoApprove("auto", action)).toBe(true);
    }
    for (const action of ["bash", "webfetch", "read", "task"]) {
      expect(shouldAutoApprove("auto", action)).toBe(false);
    }
  });

  it("bypass genehmigt alles", () => {
    for (const action of ["edit", "write", "patch", "bash", "webfetch", "read", "task"]) {
      expect(shouldAutoApprove("bypass", action)).toBe(true);
    }
  });

  it("deckt alle definierten Modi ab (Wahrheitstabelle ohne Loecher)", () => {
    const modes: PermissionMode[] = ["ask", "auto", "bypass"];
    for (const m of modes) expect(PERMISSION_MODES).toContain(m);
  });
});

describe("sessionRulesFor (Server-Regeln pro Modus, live verifiziert 2.4.3)", () => {
  const effects = (mode: PermissionMode) =>
    Object.fromEntries(sessionRulesFor(mode).map((r) => [r.action, r.effect]));
  it("Fragen: Dateiänderungen und Shell fragen", () => {
    expect(effects("ask")).toEqual({ edit: "ask", shell: "ask" });
  });
  it("Auto: Dateiänderungen erlaubt, Shell fragt", () => {
    expect(effects("auto")).toEqual({ edit: "allow", shell: "ask" });
  });
  it("Bypass: alles Übliche erlaubt", () => {
    expect(effects("bypass")).toEqual({
      edit: "allow",
      shell: "allow",
      webfetch: "allow",
      websearch: "allow",
      external_directory: "allow"
    });
    expect(sessionRulesFor("bypass").every((r) => r.resource === "*")).toBe(true);
  });
});
