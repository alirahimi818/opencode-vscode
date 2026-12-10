import { describe, expect, it } from "vitest";
import {
  isPermissionMode,
  PERMISSION_MODES,
  sessionRulesFor,
  shouldAutoApprove,
  type PermissionMode
} from "../../src/chat/permissionMode";

describe("permissionMode", () => {
  it("PERMISSION_MODES lists exactly the three modes in menu order", () => {
    expect(PERMISSION_MODES).toEqual(["ask", "auto", "bypass"]);
  });

  it("ask auto-approves nothing", () => {
    for (const action of ["edit", "write", "patch", "bash", "webfetch", "read"]) {
      expect(shouldAutoApprove("ask", action)).toBe(false);
    }
  });

  it("auto approves only file actions (edit/write/patch)", () => {
    for (const action of ["edit", "write", "patch"]) {
      expect(shouldAutoApprove("auto", action)).toBe(true);
    }
    for (const action of ["bash", "webfetch", "read", "task"]) {
      expect(shouldAutoApprove("auto", action)).toBe(false);
    }
  });

  it("bypass approves everything", () => {
    for (const action of ["edit", "write", "patch", "bash", "webfetch", "read", "task"]) {
      expect(shouldAutoApprove("bypass", action)).toBe(true);
    }
  });

  it("covers all defined modes (truth table without gaps)", () => {
    const modes: PermissionMode[] = ["ask", "auto", "bypass"];
    for (const m of modes) expect(PERMISSION_MODES).toContain(m);
  });

  it("isPermissionMode accepts exactly the three modes", () => {
    for (const m of ["ask", "auto", "bypass"]) expect(isPermissionMode(m)).toBe(true);
    for (const bad of ["yolo", "ask ", "", null, undefined, 1, ["ask"]]) {
      expect(isPermissionMode(bad)).toBe(false);
    }
  });
});

describe("sessionRulesFor (server rules per mode, live verified against 2.4.3)", () => {
  const effects = (mode: PermissionMode) =>
    Object.fromEntries(sessionRulesFor(mode).map((r) => [r.action, r.effect]));
  it("Ask: file changes and shell ask", () => {
    expect(effects("ask")).toEqual({ edit: "ask", shell: "ask" });
  });
  it("Auto: file changes allowed, shell asks", () => {
    expect(effects("auto")).toEqual({ edit: "allow", shell: "ask" });
  });
  it("Bypass: everything common allowed", () => {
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
