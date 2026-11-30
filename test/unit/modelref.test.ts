import { describe, expect, it } from "vitest";
import { formatModelRef, parseModelRef } from "../../src/modelref";

describe("parseModelRef", () => {
  it("parst providerID/modelID", () => {
    expect(parseModelRef("twos/qwen3.8-27b")).toEqual({ providerID: "twos", id: "qwen3.8-27b" });
  });

  it("parst providerID/modelID/variante", () => {
    expect(parseModelRef("twos/qwen3.8-27b/high")).toEqual({
      providerID: "twos",
      id: "qwen3.8-27b",
      variant: "high"
    });
  });

  it("behält Schrägstriche in der Variante bei", () => {
    expect(parseModelRef("prov/model/var/sub")).toEqual({
      providerID: "prov",
      id: "model",
      variant: "var/sub"
    });
  });

  it("trimmt Leerzeichen", () => {
    expect(parseModelRef("  prov/model  ")).toEqual({ providerID: "prov", id: "model" });
  });

  it.each([
    ["", "leer"],
    ["   ", "nur Leerzeichen"],
    ["noparameter", "ohne Schrägstrich"],
    ["/model", "leeres Provider"],
    ["prov/", "leeres Modell"]
  ] as [string, string][])("%s → undefined", (input) => {
    expect(parseModelRef(input)).toBeUndefined();
  });
});

describe("formatModelRef", () => {
  it("ohne Variante", () => {
    expect(formatModelRef({ providerID: "twos", id: "qwen3.8-27b" })).toBe("twos/qwen3.8-27b");
  });

  it("mit Variante", () => {
    expect(formatModelRef({ providerID: "twos", id: "qwen3.8-27b", variant: "high" })).toBe(
      "twos/qwen3.8-27b/high"
    );
  });
});

describe("Roundtrip", () => {
  it.each(["twos/qwen3.8-27b", "anthropic/claude/low", "x/y/z/w"])("%s bleibt stabil", (value) => {
    const ref = parseModelRef(value);
    expect(ref).toBeDefined();
    expect(formatModelRef(ref!)).toBe(value);
  });
});
