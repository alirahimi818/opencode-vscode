import { describe, expect, it } from "vitest";
import {
  PERMISSION_MODES,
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
