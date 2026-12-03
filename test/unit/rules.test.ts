import { describe, expect, it } from "vitest";
import { ruleKey, ruleValue, toChatRules } from "../../src/chat/rules";

describe("toChatRules", () => {
  it("text stays as is, other JSON is pretty-printed; sorted by key", () => {
    expect(
      toChatRules({
        data: [
          { key: "b", value: "Only tests" },
          { key: "a", value: { max: 3 } },
          { key: "c", value: null }
        ]
      })
    ).toEqual([
      { key: "a", text: '{\n  "max": 3\n}', json: true },
      { key: "b", text: "Only tests", json: false },
      { key: "c", text: "null", json: true }
    ]);
  });

  it("broken bodies and entries are skipped", () => {
    expect(toChatRules(null)).toEqual([]);
    expect(toChatRules({ data: "x" })).toEqual([]);
    expect(
      toChatRules({ data: [1, { key: "" }, { value: "x" }, { key: "ok", value: "y" }] })
    ).toEqual([{ key: "ok", text: "y", json: false }]);
  });
});

describe("ruleKey", () => {
  it("turns a typed name into a valid key", () => {
    expect(ruleKey("Only Tests!")).toBe("only-tests");
    expect(ruleKey("Café Rules")).toBe("cafe-rules");
    expect(ruleKey("--x")).toBe("x");
    expect(ruleKey("قانون")).toBe("rule");
    expect(ruleKey("")).toBe("rule");
    expect(ruleKey("a".repeat(100)).length).toBeLessThanOrEqual(64);
  });

  it("avoids taken keys", () => {
    expect(ruleKey("tests", new Set(["tests", "tests-2"]))).toBe("tests-3");
  });
});

describe("ruleValue", () => {
  it("parses JSON rules back; invalid JSON and text stay text", () => {
    expect(ruleValue('{"a":1}', true)).toEqual({ a: 1 });
    expect(ruleValue("{broken", true)).toBe("{broken");
    expect(ruleValue('{"a":1}', false)).toBe('{"a":1}');
  });
});
