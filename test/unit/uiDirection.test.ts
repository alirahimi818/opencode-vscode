/**
 * Tests für die UI-Richtungs-Ableitung (LTR/RTL) und die
 * Textlaufrichtung-Erkennung. Die Logik ist bewusst reine Funktionen,
 * damit sie ohne DOM/VS-Code-API testbar ist.
 */
import { expect, it } from "vitest";
import { baseLanguage, resolveUiDirection, textDirectionOf } from "../../src/uiDirection";

it("explizite Richtungswahl hat Vorrang vor den Sprachen", () => {
  expect(resolveUiDirection("rtl", "en")).toBe("rtl");
  expect(resolveUiDirection("ltr", "fa-IR", "he-IL")).toBe("ltr");
  // Ungültige Werte (z. B. "auto") fallen auf die Sprachen zurück.
  expect(resolveUiDirection("auto", "en")).toBe("ltr");
  expect(resolveUiDirection("auto", "fa")).toBe("rtl");
});

it("eine einzige rechtsläufige Kandidatensprache reicht für RTL", () => {
  expect(resolveUiDirection(undefined, "en", "fa-IR")).toBe("rtl");
  expect(resolveUiDirection(undefined, "de-DE", undefined, "he-IL")).toBe("rtl");
  expect(resolveUiDirection(undefined, "en", undefined, "")).toBe("ltr");
});

it("rechsrläufige Sprachen werden als RTL erkannt", () => {
  const rtlLanguages = [
    "fa",
    "fa-IR",
    "ar",
    "ar-SA",
    "he",
    "he-IL",
    "ur",
    "ur-PK",
    "ug",
    "dv",
    "ps",
    "yi"
  ];
  for (const lang of rtlLanguages) {
    expect(resolveUiDirection(undefined, lang), lang).toBe("rtl");
  }
});

it("alle anderen Sprachen und unklare Fälle fallen auf LTR zurück", () => {
  expect(resolveUiDirection(undefined, "en")).toBe("ltr");
  expect(resolveUiDirection(undefined, "de-DE")).toBe("ltr");
  expect(resolveUiDirection(undefined, undefined)).toBe("ltr");
  expect(resolveUiDirection(undefined, "")).toBe("ltr");
});

it("baseLanguage extrahiert den BCP-47-Basisteil", () => {
  expect(baseLanguage("fa-IR")).toBe("fa");
  expect(baseLanguage("en-US")).toBe("en");
  expect(baseLanguage("FA_ir")).toBe("fa");
  expect(baseLanguage(undefined)).toBe("");
  expect(baseLanguage("")).toBe("");
});

it("textDirectionOf erkennt die Laufrichtung des ersten starken Zeichens", () => {
  expect(textDirectionOf("سلام دنیا")).toBe("rtl");
  expect(textDirectionOf("  فارسی از vorn")).toBe("rtl");
  expect(textDirectionOf("בוקר טוב")).toBe("rtl");
  expect(textDirectionOf("hello world")).toBe("ltr");
  expect(textDirectionOf("hello سلام")).toBe("ltr");
  // Ziffern und Symbole sind neutral und bestimmen nichts.
  expect(textDirectionOf("123 456")).toBe(null);
  expect(textDirectionOf("… «»")).toBe(null);
  expect(textDirectionOf("")).toBe(null);
});
