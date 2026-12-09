// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  describeCron,
  describeTrigger,
  formatFromNow,
  nameFromText,
  toWallClock
} from "../../src/webview/automationModal";

describe("schedule texts", () => {
  it("spells out common cron shapes, falls back to the expression", () => {
    expect(describeCron("0 9 * * 1-5", "en")).toBe("Weekdays at 09:00");
    expect(describeCron("30 18 * * *", "en")).toBe("Daily at 18:30");
    expect(describeCron("5 * * * *", "en")).toBe("Every hour at :05");
    expect(describeCron("0 9 * * 1", "en")).toBe("Every Monday at 09:00");
    expect(describeCron("0 9 * * 1", "de")).toBe("Jeden Montag um 09:00");
    expect(describeCron("0 9 * * 1-5", "de")).toBe("Werktags um 09:00");
    expect(describeCron("*/15 9-17 * * 1-5", "en")).toBe("Cron · */15 9-17 * * 1-5");
    expect(describeCron("0 9 1 * *", "en")).toBe("Cron · 0 9 1 * *");
    expect(describeCron("*/5 * * * *", "en")).toBe("Every 5 minutes");
    expect(describeCron("0 */2 * * *", "de")).toBe("Alle 2 Stunden");
    expect(describeCron("15 */2 * * *", "en")).toBe("Cron · 15 */2 * * *");
  });

  it("localizes intervals and shows one-shots as a date", () => {
    expect(describeTrigger({ type: "every", every: "2 hours" }, "en")).toBe("Every 2 hours");
    expect(describeTrigger({ type: "every", every: "1 day" }, "de")).toBe("Alle 1 Tag");
    expect(describeTrigger({ type: "every", every: "90 seconds" }, "en")).toBe("Every 90 seconds");
    const once = describeTrigger({ type: "at", at: "2027-01-05T09:30" }, "en");
    expect(once.startsWith("Once · ")).toBe(true);
    expect(once).toContain("09:30");
    expect(once).toContain("2027");
    expect(describeTrigger({ type: "event", server: "gh", event: "push" }, "en")).toBe(
      "On event · gh · push"
    );
  });

  it("relative times in both directions", () => {
    const now = Date.UTC(2026, 11, 9, 12, 0);
    expect(formatFromNow(now + 2 * 3_600_000, "en", now)).toBe("in 2 hours");
    expect(formatFromNow(now - 5 * 60_000, "en", now)).toBe("5 minutes ago");
    expect(formatFromNow(now + 3 * 86_400_000, "de", now)).toBe("in 3 Tagen");
  });

  it("default name from the prompt and wall-clock format", () => {
    expect(nameFromText("Run the test suite\nand more")).toBe("Run the test suite");
    expect(nameFromText("Run the full test suite and summarize failures with file and line.")).toBe(
      "Run the full test suite and summarize failures…"
    );
    expect(nameFromText("x".repeat(70))).toBe("x".repeat(50) + "…");
    expect(toWallClock(new Date(2027, 0, 5, 9, 3))).toBe("2027-01-05T09:03");
  });
});
