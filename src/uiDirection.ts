/**
 * UI-Richtung des Chat-Webviews (LTR/RTL) und Textlaufrichtung einzelner
 * Eingaben.
 *
 * Der Extension-Host kennt die VS-Code-UI-Sprache und übergibt sie per
 * data-Attribut; die Webview kennt zusätzlich die Browsersprachen des
 * Clients (navigator.languages). Bei "auto" gilt: eine einzige
 * rechtsläufige Sprache reicht für RTL. Eine explizite Einstellung hat
 * immer Vorrang.
 */

export type UiDirection = "ltr" | "rtl";

/** BCP-47-Basis-Sprachen, deren Standardschrift Rechts-nach-Links ist. */
const RTL_BASE_LANGUAGES: ReadonlySet<string> = new Set([
  "ar", // Arabisch
  "bqi", // Bachtiari
  "dv", // Dhivehi
  "fa", // Persisch
  "glk", // Gilaki
  "he", // Hebräisch
  "lrc", // Luri
  "mzn", // Mazanderani
  "ps", // Paschtu
  "ug", // Uigurisch
  "ur", // Urdu
  "yi" // Jiddisch
]);

/**
 * Rechtshändige Unicode-Schriften (ISO 15924), z. B. Arabisch (deckt
 * Persisch/Urdu und die Präsitationsformen ab), Hebräisch, Syrisch,
 * Thaana, Samaritanisch, Mandaic, Eglshin, Nordsorani, Brahmi.
 * (V8 unterstützt \p{Bidi_R} nicht – Script ist der portable Weg.)
 */
const RTL_SCRIPT_RE =
  /\p{Script=Arab}|\p{Script=Hebr}|\p{Script=Syrc}|\p{Script=Thaa}|\p{Script=Samr}|\p{Script=Mand}|\p{Script=Aghb}|\p{Script=Rohg}|\p{Script=Brah}/u;

/** Jeder Buchstabe (ohne Ziffern/Symbole) bestimmt die Laufrichtung. */
const LETTER_RE = /\p{L}/u;

/** Extrahiert die Basis-Sprache aus einem BCP-47-Tag ("fa-IR" → "fa"). */
export function baseLanguage(language: string | null | undefined): string {
  return (language ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
}

/** True, wenn die Basis-Sprache des Tags rechtsläufig ist. */
export function isRtlLanguage(language: string | null | undefined): boolean {
  return RTL_BASE_LANGUAGES.has(baseLanguage(language));
}

/**
 * Ermittelt die UI-Richtung. Eine explizite Wahl ("ltr"/"rtl") hat immer
 * Vorrang; sonst reicht eine einzige rechtsläufige Kandidatensprache
 * (VS-Code-Sprache oder Browsersprachen des Clients) für RTL.
 */
export function resolveUiDirection(
  preferred: string | null | undefined,
  ...languages: (string | null | undefined)[]
): UiDirection {
  if (preferred === "ltr" || preferred === "rtl") {
    return preferred;
  }
  return languages.some(isRtlLanguage) ? "rtl" : "ltr";
}

/**
 * Laufrichtung des ersten "starken" Zeichens im Text: eine
 * rechtsläufige Schrift → "rtl", ein sonstiger Buchstabe → "ltr",
 * nur Neutrale (Ziffern, Symbole, Leerzeichen) → null.
 */
export function textDirectionOf(text: string): UiDirection | null {
  for (const ch of text) {
    if (RTL_SCRIPT_RE.test(ch)) {
      return "rtl";
    }
    if (LETTER_RE.test(ch)) {
      return "ltr";
    }
  }
  return null;
}
