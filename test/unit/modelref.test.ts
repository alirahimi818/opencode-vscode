import { describe, expect, it } from "vitest";
import { formatModelRef, parseModelRef } from "../../src/modelref";

describe("parseModelRef", () => {
  it("parses providerID/modelID", () => {
    expect(parseModelRef("twos/qwen3.8-27b")).toEqual({ providerID: "twos", id: "qwen3.8-27b" });
  });

  it("parses providerID/modelID/variant", () => {
    expect(parseModelRef("twos/qwen3.8-27b/high")).toEqual({
      providerID: "twos",
      id: "qwen3.8-27b",
      variant: "high"
    });
  });

  it("keeps slashes in the variant", () => {
    expect(parseModelRef("prov/model/var/sub")).toEqual({
      providerID: "prov",
      id: "model",
      variant: "var/sub"
    });
  });

  it("trims whitespace", () => {
    expect(parseModelRef("  prov/model  ")).toEqual({ providerID: "prov", id: "model" });
  });

  it.each([
    ["", "empty"],
    ["   ", "whitespace only"],
    ["noparameter", "no slash"],
    ["/model", "empty provider"],
    ["prov/", "empty model"]
  ] as [string, string][])("%s → undefined", (input) => {
    expect(parseModelRef(input)).toBeUndefined();
  });
});

describe("formatModelRef", () => {
  it("without variant", () => {
    expect(formatModelRef({ providerID: "twos", id: "qwen3.8-27b" })).toBe("twos/qwen3.8-27b");
  });

  it("with variant", () => {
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
