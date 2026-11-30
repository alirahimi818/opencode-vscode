/** Reine Hilfsfunktionen für Modell-Referenzen ("providerID/modelID[/variante]"). */

export interface ModelRefLite {
  id: string;
  providerID: string;
  variant?: string;
}

export function parseModelRef(value: string): ModelRefLite | undefined {
  const v = value.trim();
  if (v.length === 0) return undefined;
  const parts = v.split("/");
  if (parts.length < 2) return undefined;
  const providerID = parts[0];
  const id = parts[1];
  const variant = parts.length > 2 ? parts.slice(2).join("/") : undefined;
  if (!providerID || !id) return undefined;
  return variant ? { providerID, id, variant } : { providerID, id };
}

export function formatModelRef(ref: ModelRefLite): string {
  return ref.variant ? `${ref.providerID}/${ref.id}/${ref.variant}` : `${ref.providerID}/${ref.id}`;
}
