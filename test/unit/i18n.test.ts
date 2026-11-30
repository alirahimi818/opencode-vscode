import { describe, expect, it } from "vitest";
import { intlTag, resolveLocale, t, type Locale } from "../../src/i18n";

describe("resolveLocale", () => {
  it("Basis-Sprache de (mit/ohne Region) → de", () => {
    expect(resolveLocale("de")).toBe("de");
    expect(resolveLocale("de-CH")).toBe("de");
    expect(resolveLocale("de-AT")).toBe("de");
    expect(resolveLocale("DE")).toBe("de");
  });

  it("alle anderen Sprachen → en (Default)", () => {
    expect(resolveLocale("en")).toBe("en");
    expect(resolveLocale("en-gb")).toBe("en");
    expect(resolveLocale("fa")).toBe("en");
    expect(resolveLocale("fa-IR")).toBe("en");
    expect(resolveLocale("ar")).toBe("en");
    expect(resolveLocale("fr-FR")).toBe("en");
  });

  it("leer/fehlendes Tag → en (Default)", () => {
    expect(resolveLocale()).toBe("en");
    expect(resolveLocale("")).toBe("en");
    expect(resolveLocale(null)).toBe("en");
    expect(resolveLocale(undefined)).toBe("en");
  });
});

describe("intlTag", () => {
  it("de → de-DE, en → en-GB (24-Stunden-Uhr)", () => {
    expect(intlTag("de")).toBe("de-DE");
    expect(intlTag("en")).toBe("en-GB");
  });
});

describe("t()", () => {
  it("übersetzt ohne Parameter", () => {
    expect(t("en", "send")).toBe("Send");
    expect(t("de", "send")).toBe("Senden");
    expect(t("en", "stopResponse")).toBe("Stop response");
    expect(t("de", "stopResponse")).toBe("Antwort stoppen");
  });

  it("ersetzt {param}-Platzhalter (beide Locales)", () => {
    expect(t("en", "relativeMinutes", { n: 5 })).toBe("5 min ago");
    expect(t("de", "relativeMinutes", { n: 5 })).toBe("vor 5 Min.");
    expect(t("en", "imageTooBig", { name: "foto.png" })).toBe(
      'Image "foto.png" is larger than 8 MB.'
    );
    expect(t("de", "imageTooBig", { name: "foto.png" })).toBe(
      "Bild „foto.png“ ist größer als 8 MB."
    );
    expect(t("en", "retryBanner", { attempt: 2, message: "timeout" })).toBe(
      "Server is retrying (attempt 2): timeout"
    );
  });

  it("alle Locales liefern nicht-leere Strings", () => {
    const locales: Locale[] = ["en", "de"];
    const keys = [
      "send",
      "sendQueued",
      "bannerOfflineText",
      "codeLanguage",
      "serverStopped"
    ] as const;
    for (const locale of locales) {
      for (const key of keys) {
        expect(t(locale, key), `${locale}/${key}`).not.toBe("");
      }
    }
  });
});
