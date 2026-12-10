/**
 * Composer permission modes (per session, extension side).
 *
 * The OpenCode server has no "permission mode" endpoint (no yolo/bypass
 * switch in the v2 API); it decides each action by rules (opencode.json)
 * and reports unsafe ones as permission requests. The modes only determine
 * how the EXTENSION reacts:
 *
 *   "ask"    – nothing is auto-approved, every request is shown as a card
 *              (default, previous behavior).
 *   "auto"   – file changes (v2 action "edit", covers edit/write/patch;
 *              v1 events send the names individually) are auto-answered
 *              with "once", everything else (shell, webfetch, …) still asks.
 *   "bypass" – every incoming request is auto-answered with "once".
 *              (Configured server `deny` rules still apply server-side and
 *              filter them out beforehand.)
 *
 * Pure and vscode-free: `shouldAutoApprove(mode, action)` is the only
 * decision rule and thus unit-testable.
 */

export type PermissionMode = "ask" | "auto" | "bypass";

/** Order of the modes in the menu (pill label = short form). */
export const PERMISSION_MODES: readonly PermissionMode[] = ["ask", "auto", "bypass"];

/** Type guard for stored or untrusted mode values (e.g. from workspace state). */
export function isPermissionMode(value: unknown): value is PermissionMode {
  return value === "ask" || value === "auto" || value === "bypass";
}

/** v2 groups file changes under "edit"; v1 events send the individual names. */
const FILE_ACTIONS: ReadonlySet<string> = new Set(["edit", "write", "patch"]);

export function shouldAutoApprove(mode: PermissionMode, action: string): boolean {
  if (mode === "ask") return false;
  if (mode === "auto") return FILE_ACTIONS.has(action);
  return true; // "bypass"
}

/** Server rule (`Permission.Rule`, OpenCode 2.4.x). */
export interface PermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
}

/**
 * Rules the extension sets per session (`PATCH /api/session/{id}`
 * `{ permissions }`, live verified 2.4.3: session rules take precedence over
 * the default rules). Without them the server almost never asks – project
 * file changes, shell and web search are allowed by default – and "Ask"
 * would have no effect.
 */
export function sessionRulesFor(mode: PermissionMode): PermissionRule[] {
  const rule = (action: string, effect: PermissionRule["effect"]): PermissionRule => ({
    action,
    resource: "*",
    effect
  });
  if (mode === "ask") return [rule("edit", "ask"), rule("shell", "ask")];
  if (mode === "auto") return [rule("edit", "allow"), rule("shell", "ask")];
  return ["edit", "shell", "webfetch", "websearch", "external_directory"].map((a) =>
    rule(a, "allow")
  );
}
