/**
 * Permission-Modi des Composers (pro Session, Extension-seitig).
 *
 * Der OpenCode-Server kennt keinen "Permission-Mode"-Endpunkt (keine
 * yolo/bypass-Schalter in der v2-API) – stattdessen entscheidet er jede
 * Aktion regelbasiert (opencode.json) und meldet unsichere Aktionen als
 * Permission-Request. Die Modi bestimmen daher nur, wie die EXTENSION auf
 * diese Requests reagiert:
 *
 *   "ask"    – nichts wird automatisch freigegeben, jede Anfrage wird als
 *              Karte angezeigt (Standard, bisheriges Verhalten).
 *   "auto"   – Dateiänderungen (v2-Aktion "edit", deckt edit/write/patch
 *              ab; bei v1-Events kommen die Namen einzeln) werden mit
 *              "once" automatisch beantwortet, alles andere (shell,
 *              webfetch, …) fragt weiterhin.
 *   "bypass" – jede einlaufende Anfrage wird mit "once" automatisch
 *              beantwortet. (Konfigurierte `deny`-Regeln des Servers
 *              greifen serverseitig weiter und filtern sie bereits heraus.)
 *
 * Rein und vscode-frei: `shouldAutoApprove(mode, action)` ist die einzige
 * Entscheidungsregel und damit unit-testbar.
 */

export type PermissionMode = "ask" | "auto" | "bypass";

/** Reihenfolge der Modi im Menü (Pill-Label = Kurzform). */
export const PERMISSION_MODES: readonly PermissionMode[] = ["ask", "auto", "bypass"];

/** v2 bündelt Dateiänderungen unter "edit"; v1-Events liefern die Einzelnamen. */
const FILE_ACTIONS: ReadonlySet<string> = new Set(["edit", "write", "patch"]);

/** Soll die gegebene Permission-Aktion im gegebenen Modus automatisch freigegeben werden? */
export function shouldAutoApprove(mode: PermissionMode, action: string): boolean {
  if (mode === "ask") return false;
  if (mode === "auto") return FILE_ACTIONS.has(action);
  return true; // "bypass"
}

/** Regel des Servers (`Permission.Rule`, OpenCode 2.4.x). */
export interface PermissionRule {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
}

/**
 * Regeln, die die Extension pro Session setzt (`PATCH /api/session/{id}`
 * `{ permissions }`, live verifiziert 2.4.3: Session-Regeln haben Vorrang vor
 * den Standardregeln). Ohne sie fragt der Server fast nie – Dateiänderungen
 * im Projekt, Shell, Web-Suche sind standardmäßig erlaubt – und „Fragen“
 * hätte keine Wirkung.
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
