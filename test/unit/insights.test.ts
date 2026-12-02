/**
 * Saved permissions, statistics and chat export. Fixtures are trimmed
 * responses of a live server 2.4.3.
 */
import { describe, expect, it } from "vitest";
import {
  exportFileName,
  sessionToMarkdown,
  statsFrom,
  toExportedSession,
  toSavedPermissions,
  toStatsView
} from "../../src/chat/insights";

const SAVED = {
  data: [
    {
      id: "psv_2",
      projectID: "p",
      action: "shell",
      resource: "curl *",
      time: { created: 10, updated: 20 }
    },
    {
      id: "psv_1",
      projectID: "p",
      action: "shell",
      resource: "cat *",
      time: { created: 5, updated: 5 }
    },
    {
      id: "psv_3",
      projectID: "p",
      action: "edit",
      resource: "*",
      time: { created: 1, updated: 1 }
    },
    { projectID: "p", action: "shell", resource: "no id" }
  ]
};

const STATS = {
  data: {
    range: { from: 1795614783936, to: 1796219583942 },
    sessions: 28,
    subagents: 17,
    prompts: 94,
    steps: 3188,
    tokens: { input: 190080816, output: 761956, reasoning: 1836714, cache: { read: 0, write: 0 } },
    cost: 63.26105280000013,
    tools: {
      mode: "detail",
      totals: { calls: 4817, succeeded: 4746, failed: 71, unfinished: 0 },
      usage: [
        { name: "edit", calls: 1546, succeeded: 1513, failed: 33, unfinished: 0, durationP50: 32 },
        { name: "read", calls: 1559, succeeded: 1558, failed: 1, unfinished: 0, durationP50: 10 }
      ]
    },
    activeDays: 5,
    streak: 3,
    activity: [
      { date: "2026-11-27", steps: 1471 },
      { date: "2026-11-26", steps: 463 }
    ],
    models: [
      {
        model: { id: "qwen3.8-27b", providerID: "twos", variant: "medium" },
        steps: 3012,
        tokens: { input: 1000, output: 10, reasoning: 5, cache: { read: 0, write: 0 } },
        cost: 60.4
      },
      {
        model: { id: "qwen3.8-27b", providerID: "twos" },
        steps: 176,
        tokens: { input: 100, output: 1, reasoning: 1, cache: { read: 0, write: 0 } },
        cost: 2.8
      },
      {
        model: { id: "small", providerID: "local" },
        steps: 3500,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        cost: 0
      }
    ]
  }
};

const EXPORT = {
  data: {
    info: { id: "ses_x", title: "ping", time: { created: 1, updated: 2 } },
    messages: [
      { id: "msg_u", time: { created: 1796113769772 }, text: "ping", type: "user" },
      {
        id: "msg_a",
        time: { created: 1796113769800 },
        type: "assistant",
        agent: "build",
        model: { id: "qwen3.8-27b", providerID: "twos", variant: "medium" },
        content: [
          { type: "reasoning", text: "The user just said ping." },
          { type: "text", text: "\n\nPong! 🏓" },
          {
            type: "tool",
            callID: "c1",
            name: "read",
            state: { status: "completed", input: { filePath: "/w/a.ts" }, content: [] }
          }
        ],
        finish: "stop",
        cost: 0.003,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }
      },
      { id: "msg_i", time: { created: 1796113772493 }, type: "idle", outcome: "succeeded" },
      {
        type: "compaction",
        id: "msg_c",
        time: { created: 1796113772500 },
        status: "completed",
        reason: "manual",
        summary: "## Objective\n- ping"
      }
    ]
  }
};

describe("toSavedPermissions", () => {
  it("maps, drops entries without id and sorts by action, then resource", () => {
    expect(toSavedPermissions(SAVED)).toEqual([
      { id: "psv_3", action: "edit", resource: "*", updatedAt: 1 },
      { id: "psv_1", action: "shell", resource: "cat *", updatedAt: 5 },
      { id: "psv_2", action: "shell", resource: "curl *", updatedAt: 20 }
    ]);
  });

  it("tolerates broken bodies", () => {
    expect(toSavedPermissions(null)).toEqual([]);
    expect(toSavedPermissions({ data: "x" })).toEqual([]);
  });
});

describe("statsFrom", () => {
  it("7d / 30d count back from now, all = undefined", () => {
    const now = 1_000_000_000_000;
    expect(statsFrom("7d", now)).toBe(now - 7 * 86_400_000);
    expect(statsFrom("30d", now)).toBe(now - 30 * 86_400_000);
    expect(statsFrom("all", now)).toBeUndefined();
  });
});

describe("toStatsView", () => {
  it("maps the live shape; tools by calls, activity by date, model variants merged", () => {
    const v = toStatsView(STATS, "7d")!;
    expect(v).toMatchObject({
      range: "7d",
      sessions: 28,
      subagents: 17,
      prompts: 94,
      steps: 3188,
      activeDays: 5,
      streak: 3,
      cost: 63.26105280000013,
      tokens: { input: 190080816, output: 761956, reasoning: 1836714, cacheRead: 0 }
    });
    expect(v.activity.map((a) => a.date)).toEqual(["2026-11-26", "2026-11-27"]);
    expect(v.tools).toEqual({
      calls: 4817,
      failed: 71,
      usage: [
        { name: "read", calls: 1559, failed: 1 },
        { name: "edit", calls: 1546, failed: 33 }
      ]
    });
    expect(v.models).toEqual([
      { model: "local/small", steps: 3500, cost: 0, tokens: 2 },
      { model: "twos/qwen3.8-27b", steps: 3188, cost: 60.4 + 2.8, tokens: 1015 + 102 }
    ]);
  });

  it("returns undefined without data and fills missing fields with 0", () => {
    expect(toStatsView({}, "all")).toBeUndefined();
    const v = toStatsView({ data: {} }, "all")!;
    expect(v.sessions).toBe(0);
    expect(v.tools.usage).toEqual([]);
    expect(v.models).toEqual([]);
  });
});

describe("chat export", () => {
  it("toExportedSession reads title and messages", () => {
    const e = toExportedSession(EXPORT)!;
    expect(e.title).toBe("ping");
    expect(e.messages).toHaveLength(4);
    expect(toExportedSession({ data: { info: {} } })).toBeUndefined();
  });

  it("Markdown: title, user and answer sections, tools as one-liners, no thinking", () => {
    const md = sessionToMarkdown("ses_x", toExportedSession(EXPORT)!, "en");
    expect(md.startsWith("# ping\n\n## You · ")).toBe(true);
    expect(md).toContain("\n\nping\n\n## OpenCode · twos/qwen3.8-27b/medium · ");
    expect(md).toContain("Pong! 🏓");
    expect(md).toMatch(/\n- 🔧 read/);
    expect(md).not.toContain("The user just said ping.");
    expect(md).toContain("_Context compacted");
    expect(md).toContain("> ## Objective\n> - ping");
    expect(md.endsWith("\n")).toBe(true);
  });

  it("one heading per answer; long multi-line tool summaries are cut to one line", () => {
    const step = (id: string, content: unknown[]): unknown => ({
      id,
      time: { created: 2 },
      type: "assistant",
      agent: "build",
      content,
      finish: "stop",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
    });
    const md = sessionToMarkdown(
      "s",
      {
        title: "t",
        messages: [
          { id: "u", time: { created: 1 }, type: "user", text: "go" },
          step("a1", [{ type: "text", text: "First" }]),
          step("a2", [{ type: "text", text: "Second" }])
        ] as never
      },
      "en"
    );
    expect(md.match(/## OpenCode/g)).toHaveLength(1);
    expect(md).toContain("First\n\nSecond");
  });

  it("untitled chats get a placeholder title", () => {
    const md = sessionToMarkdown("ses_x", { title: "  ", messages: [] }, "de");
    expect(md).toBe("# Unbenannter Chat\n\n\n");
  });

  it("exportFileName strips path and control characters", () => {
    expect(exportFileName('a/b: "c"?', "md")).toBe("a b c.md");
    expect(exportFileName("  ", "json")).toBe("chat.json");
    expect(exportFileName("x\u0007y", "md")).toBe("x y.md");
  });
});
