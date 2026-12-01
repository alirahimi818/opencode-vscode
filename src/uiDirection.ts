/**
 * UI direction of the chat webview (LTR/RTL) and text direction of
 * individual inputs.
 *
 * The extension host knows the VS Code UI language and passes it via a data
 * attribute; the webview also knows the client's browser languages
 * (navigator.languages). With "auto", a single RTL language is enough for
 * RTL. An explicit setting always wins.
 */

export type UiDirection = "ltr" | "rtl";

/** BCP 47 base languages whose default script is right-to-left. */
const RTL_BASE_LANGUAGES: ReadonlySet<string> = new Set([
  "ar", // Arabic
  "bqi", // Bakhtiari
  "dv", // Dhivehi
  "fa", // Persian
  "glk", // Gilaki
  "he", // Hebrew
  "lrc", // Luri
  "mzn", // Mazanderani
  "ps", // Pashto
  "ug", // Uyghur
  "ur", // Urdu
  "yi" // Yiddish
]);

/**
 * Right-to-left Unicode scripts (ISO 15924), e.g. Arabic (covers
 * Persian/Urdu and the presentation forms), Hebrew, Syriac, Thaana,
 * Samaritan, Mandaic, Caucasian Albanian, Hanifi Rohingya, Brahmi.
 * (V8 does not support \p{Bidi_R} – Script is the portable way.)
 */
const RTL_SCRIPT_RE =
  /\p{Script=Arab}|\p{Script=Hebr}|\p{Script=Syrc}|\p{Script=Thaa}|\p{Script=Samr}|\p{Script=Mand}|\p{Script=Aghb}|\p{Script=Rohg}|\p{Script=Brah}/u;

/** Any letter (not digits/symbols) determines the direction. */
const LETTER_RE = /\p{L}/u;

/** Extracts the base language from a BCP 47 tag ("fa-IR" → "fa"). */
export function baseLanguage(language: string | null | undefined): string {
  return (language ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
}

export function isRtlLanguage(language: string | null | undefined): boolean {
  return RTL_BASE_LANGUAGES.has(baseLanguage(language));
}

/**
 * Resolves the UI direction. An explicit choice ("ltr"/"rtl") always wins;
 * otherwise a single RTL candidate language (VS Code language or the
 * client's browser languages) is enough for RTL.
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
 * Direction of the first "strong" character in the text: RTL script →
 * "rtl", any other letter → "ltr", only neutrals (digits, symbols,
 * whitespace) → null.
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
