/**
 * Chat rules (server instruction entries, `…/instructions/entries`, live
 * verified 2.4.3): raw JSON → views, names → keys. No vscode import.
 */
import { RULE_KEY, type ChatRuleView } from "../protocol";

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** `{ data: [{ key, value }] }` → views (text as is, other JSON pretty-printed). */
export function toChatRules(body: unknown): ChatRuleView[] {
  const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
  const out: ChatRuleView[] = [];
  for (const e of list) {
    if (!isRecord(e) || typeof e.key !== "string" || !e.key) continue;
    if (typeof e.value === "string") out.push({ key: e.key, text: e.value, json: false });
    else out.push({ key: e.key, text: JSON.stringify(e.value ?? null, null, 2), json: true });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * A name typed by the user → valid entry key (lowercase, `a-z0-9._-`,
 * starting with a letter/digit; at most 64 chars). Free of collisions with
 * `taken` (suffix -2, -3, …); empty name → "rule".
 */
export function ruleKey(name: string, taken: ReadonlySet<string> = new Set()): string {
  const base =
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[^a-z0-9]+/, "")
      .replace(/-+$/, "")
      .slice(0, 56) || "rule";
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
  return RULE_KEY.test(key) ? key : "rule";
}

/** Value to store: JSON rules are parsed back (invalid JSON stays text). */
export function ruleValue(text: string, json: boolean): unknown {
  if (!json) return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
