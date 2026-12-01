/**
 * Tests for UI direction resolution (LTR/RTL) and text direction detection.
 * The logic is deliberately pure functions, testable without DOM/VS Code API.
 */
import { expect, it } from "vitest";
import { baseLanguage, resolveUiDirection, textDirectionOf } from "../../src/uiDirection";

it("explicit direction choice takes precedence over languages", () => {
  expect(resolveUiDirection("rtl", "en")).toBe("rtl");
  expect(resolveUiDirection("ltr", "fa-IR", "he-IL")).toBe("ltr");
  // Invalid values (e.g. "auto") fall back to the languages.
  expect(resolveUiDirection("auto", "en")).toBe("ltr");
  expect(resolveUiDirection("auto", "fa")).toBe("rtl");
});

it("a single RTL candidate language is enough for RTL", () => {
  expect(resolveUiDirection(undefined, "en", "fa-IR")).toBe("rtl");
  expect(resolveUiDirection(undefined, "de-DE", undefined, "he-IL")).toBe("rtl");
  expect(resolveUiDirection(undefined, "en", undefined, "")).toBe("ltr");
});

it("RTL languages are detected as RTL", () => {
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

it("all other languages and unclear cases fall back to LTR", () => {
  expect(resolveUiDirection(undefined, "en")).toBe("ltr");
  expect(resolveUiDirection(undefined, "de-DE")).toBe("ltr");
  expect(resolveUiDirection(undefined, undefined)).toBe("ltr");
  expect(resolveUiDirection(undefined, "")).toBe("ltr");
});

it("baseLanguage extracts the BCP 47 base part", () => {
  expect(baseLanguage("fa-IR")).toBe("fa");
  expect(baseLanguage("en-US")).toBe("en");
  expect(baseLanguage("FA_ir")).toBe("fa");
  expect(baseLanguage(undefined)).toBe("");
  expect(baseLanguage("")).toBe("");
});

it("textDirectionOf detects the direction of the first strong character", () => {
  expect(textDirectionOf("سلام دنیا")).toBe("rtl");
  expect(textDirectionOf("  فارسی از vorn")).toBe("rtl");
  expect(textDirectionOf("בוקר טוב")).toBe("rtl");
  expect(textDirectionOf("hello world")).toBe("ltr");
  expect(textDirectionOf("hello سلام")).toBe("ltr");
  // Digits and symbols are neutral and determine nothing.
  expect(textDirectionOf("123 456")).toBe(null);
  expect(textDirectionOf("… «»")).toBe(null);
  expect(textDirectionOf("")).toBe(null);
});
