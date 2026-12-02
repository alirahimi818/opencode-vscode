/*
 * Sample data for the README screenshots (media/screenshots/*.png).
 * index.html?scene=<name> renders one scene; when it is done the document
 * title becomes "ready". Scenes and their viewport heights (CSS px, width
 * is always 520) are listed in SCENES at the bottom.
 */
(() => {
  const SES = "ses_demo";
  const send = (data) => window.dispatchEvent(new MessageEvent("message", { data }));
  const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
  /** Today at hh:mm (local), so timestamps render as a plain time. */
  const at = (h, m) => {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    return d.getTime();
  };
  const $ = (sel) => document.querySelector(sel);
  const input = () => $("textarea.chat-input");
  const type = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const MODELS = [
    {
      ref: { providerID: "openrouter", id: "qwen/qwen3-coder" },
      label: "Qwen3 Coder",
      providerName: "OpenRouter",
      variants: ["low", "medium", "high"],
      context: 262144
    },
    {
      ref: { providerID: "anthropic", id: "claude-sonnet" },
      label: "Claude Sonnet",
      providerName: "Anthropic",
      variants: ["high"],
      context: 200000,
      vision: true
    },
    {
      ref: { providerID: "ollama", id: "qwen2.5-coder:14b" },
      label: "Qwen2.5 Coder 14B",
      providerName: "Ollama",
      context: 32768
    }
  ];
  const MODEL = { providerID: "openrouter", id: "qwen/qwen3-coder", variant: "medium" };

  const SESSIONS = [
    { id: SES, title: "Signup form validation", updatedAt: at(14, 52), location: "/home/me/shop" },
    { id: "ses_b", title: "Fix flaky checkout e2e test", updatedAt: at(11, 3) },
    { id: "ses_c", title: "Migrate config loader to zod", updatedAt: at(9, 40) }
  ];

  const usage = {
    contextUsed: 41200,
    contextTotal: 262144,
    sessionTokens: 42100,
    sessionCost: 0.0213
  };
  const tokens = { input: 41200, output: 900, reasoning: 0 };

  function user(id, h, m, text, extra = {}) {
    return { id, sessionID: SES, role: "user", timestamp: at(h, m), text, ...extra };
  }
  function assistant(id, h, m, parts, extra = {}) {
    return {
      id,
      sessionID: SES,
      role: "assistant",
      timestamp: at(h, m),
      model: "qwen3-coder",
      cost: 0.0213,
      tokens,
      parts,
      ...extra
    };
  }
  const text = (id, t) => ({ id, kind: "text", text: t });
  const tool = (id, toolName, toolSummary, extra = {}) => ({
    id,
    kind: "tool",
    toolName,
    toolStatus: "success",
    toolSummary,
    ...extra
  });

  function chatState(messages, extra = {}) {
    send({
      type: "chatState",
      sessionID: SES,
      messages,
      busy: false,
      attachments: [],
      permissions: [],
      questions: [],
      model: MODEL,
      models: MODELS,
      permissionMode: "auto",
      usage,
      ...extra
    });
  }

  function base() {
    send({ type: "connection", status: "connected" });
    send({
      type: "sessionList",
      sessions: SESSIONS,
      activeID: SES,
      scope: "project",
      projectAvailable: true
    });
    send({ type: "features", todo: true });
  }

  /** A new, empty chat (no session yet). */
  function emptyChat(extra = {}) {
    send({
      type: "sessionList",
      sessions: SESSIONS,
      activeID: null,
      scope: "project",
      projectAvailable: true
    });
    send({
      type: "chatState",
      sessionID: "",
      messages: [],
      busy: false,
      attachments: [],
      permissions: [],
      questions: [],
      model: MODEL,
      models: MODELS,
      permissionMode: "auto",
      ...extra
    });
  }

  const SIGNUP_PATCH = [
    "--- src/validation.ts",
    "+++ src/validation.ts",
    "@@ -1,6 +1,14 @@",
    ' import { z } from "zod";',
    " ",
    "-export const signup = z.object({ email: z.string() });",
    "+export const signup = z.object({",
    '+  email: z.string().trim().email("Invalid email address"),',
    "+  password: z",
    "+    .string()",
    '+    .min(12, "At least 12 characters")',
    '+    .regex(/[0-9]/, "Needs a number"),',
    '+  terms: z.literal(true, { message: "Please accept the terms" })',
    "+});",
    " ",
    " export type Signup = z.infer<typeof signup>;"
  ].join("\n");

  const SCENES = {
    /** Main view: task list, tool rows, code block, working state. */
    async chat() {
      base();
      chatState(
        [
          user("msg_u1", 14, 50, "Add input validation to the signup form and write tests for it."),
          assistant(
            "msg_a1",
            14,
            52,
            [
              tool("td", "todowrite", "", {
                todos: [
                  { content: "Add validateEmail / validatePassword helpers", status: "completed" },
                  { content: "Wire validation into SignupForm", status: "completed" },
                  { content: "Write unit tests", status: "in_progress" },
                  { content: "Run the test suite", status: "pending" }
                ]
              }),
              tool("t1", "read", "src/signup.ts"),
              tool("t2", "edit", "src/validation.ts", {
                fileDiffs: [
                  {
                    file: "src/validation.ts",
                    status: "modified",
                    additions: 8,
                    deletions: 1,
                    patch: SIGNUP_PATCH
                  }
                ]
              }),
              text(
                "x1",
                'I added two helpers and wired them into the form. The email check:\n\n```ts\nexport function validateEmail(value: string): string | null {\n  if (!value.trim()) return "Email is required";\n  return EMAIL.test(value) ? null : "Invalid email";\n}\n```\n\nNext I\'m adding tests in `test/validation.test.ts`.'
              )
            ],
            { streaming: true }
          )
        ],
        { busy: true }
      );
    },

    /** Subagent cards, result card and the background chips. */
    async subagents() {
      base();
      chatState(
        [
          user("msg_u1", 14, 50, "Find out why the checkout e2e test is flaky and fix it."),
          assistant("msg_a1", 14, 52, [
            text(
              "x1",
              "I'll investigate in parallel: one subagent reads the CI logs, another explores the test code."
            ),
            tool("s1", "subagent", "", {
              subagent: {
                agent: "explore",
                description: "Analyse checkout test & fixtures",
                sessionID: "ses_k1"
              }
            }),
            tool("s2", "subagent", "", {
              toolStatus: "running",
              subagent: {
                agent: "general",
                description: "Read the last 20 CI runs",
                sessionID: "ses_k2"
              }
            })
          ]),
          {
            id: "msg_s1",
            sessionID: SES,
            role: "system",
            timestamp: at(14, 53),
            text: "The test waits for a fixed 500 ms instead of the payment iframe's `load` event.",
            subagentResult: {
              childID: "ses_k1",
              agent: "explore",
              state: "completed",
              description: "Analyse checkout test & fixtures"
            }
          }
        ],
        { busy: true }
      );
      send({ type: "subagentStatus", statuses: { ses_k1: "completed", ses_k2: "running" } });
      send({
        type: "jobs",
        jobs: [
          {
            id: "ses_k2",
            kind: "subagent",
            sessionID: SES,
            childSessionID: "ses_k2",
            status: "running",
            agent: "general",
            description: "Read the last 20 CI runs",
            started: Date.now() - 95000
          },
          {
            id: "ses_k1",
            kind: "subagent",
            sessionID: SES,
            childSessionID: "ses_k1",
            status: "completed",
            agent: "explore",
            description: "Analyse checkout test & fixtures",
            started: Date.now() - 240000,
            completed: Date.now() - 60000
          }
        ]
      });
    },

    /** Background list (modal) with running and finished work. */
    async background() {
      await SCENES.subagents();
      send({
        type: "jobs",
        jobs: [
          {
            id: "ses_k2",
            kind: "subagent",
            sessionID: SES,
            childSessionID: "ses_k2",
            status: "running",
            agent: "general",
            description: "Read the last 20 CI runs",
            started: Date.now() - 95000
          },
          {
            id: "job_sh1",
            kind: "shell",
            sessionID: "ses_k2",
            status: "running",
            command: "npx playwright test checkout --repeat-each=20",
            started: Date.now() - 41000
          },
          {
            id: "job_sh2",
            kind: "shell",
            sessionID: "ses_k2",
            status: "completed",
            command: "gh run list --limit 20",
            started: Date.now() - 90000,
            completed: Date.now() - 85000
          },
          {
            id: "ses_k1",
            kind: "subagent",
            sessionID: SES,
            childSessionID: "ses_k1",
            status: "completed",
            agent: "explore",
            description: "Analyse checkout test & fixtures",
            started: Date.now() - 240000,
            completed: Date.now() - 60000
          },
          {
            id: "ses_k3",
            kind: "subagent",
            sessionID: SES,
            childSessionID: "ses_k3",
            status: "failed",
            agent: "general",
            description: "Bisect the failing commit",
            started: Date.now() - 600000,
            completed: Date.now() - 420000
          }
        ]
      });
      await wait();
      send({ type: "openJobs" });
    },

    /** Rewind bar with restored files, later messages dimmed. */
    async rewind() {
      base();
      chatState(
        [
          user("msg_u1", 14, 40, "Rename `getUser` to `fetchUser` everywhere."),
          assistant("msg_a1", 14, 41, [
            tool("t1", "edit", "src/api/user.ts"),
            tool("t2", "edit", "src/pages/profile.tsx"),
            text("x1", "Renamed in 2 files; all call sites updated.")
          ]),
          user("msg_u2", 14, 45, "Also make it cache results for 5 minutes."),
          assistant("msg_a2", 14, 46, [
            tool("t3", "edit", "src/api/user.ts"),
            tool("t4", "write", "src/api/cache.ts"),
            text("x2", "Added a small TTL cache in `src/api/cache.ts` and used it in `fetchUser`.")
          ])
        ],
        {
          draft: "Also make it cache results for 5 minutes.",
          revert: {
            messageID: "msg_u2",
            files: [
              { file: "src/api/user.ts", status: "modified", additions: 4, deletions: 12 },
              { file: "src/api/cache.ts", status: "deleted", additions: 0, deletions: 31 }
            ]
          }
        }
      );
    },

    /** "/" menu with commands and skills. */
    async "slash-skills"() {
      send({ type: "connection", status: "connected" });
      emptyChat();
      send({
        type: "commands",
        commands: [
          { name: "init", description: "Create or update AGENTS.md for this project" },
          { name: "review", description: "Review the current changes" },
          { name: "compact", description: "Summarize the session to free context" }
        ]
      });
      send({
        type: "skills",
        skills: [
          {
            id: "review-pr",
            name: "review-pr",
            description: "Review a GitHub pull request",
            scope: "project"
          },
          {
            id: "release-notes",
            name: "release-notes",
            description: "Draft release notes from merged PRs",
            scope: "user"
          },
          {
            id: "playwright",
            name: "playwright",
            description: "Drive a browser to check UI changes",
            scope: "builtin"
          }
        ]
      });
      await wait();
      input().focus();
      type(input(), "/");
    },

    /** Management modal, agents tab. */
    async agents() {
      send({ type: "connection", status: "connected" });
      emptyChat();
      send({ type: "showCatalog", what: "agents" });
      send({
        type: "catalog",
        data: {
          what: "agents",
          hasWorkspace: true,
          currentAgent: "build",
          agents: [
            {
              id: "build",
              name: "build",
              description: "Default agent with all tools",
              mode: "primary"
            },
            {
              id: "plan",
              name: "plan",
              description: "Read-only: analyses and plans, changes nothing",
              mode: "primary"
            },
            {
              id: "general",
              name: "general",
              description: "General-purpose subagent for multi-step tasks",
              mode: "subagent"
            },
            {
              id: "explore",
              name: "explore",
              description: "Fast read-only codebase exploration",
              mode: "subagent"
            },
            {
              id: "docs-writer",
              name: "docs-writer",
              description: "Writes and updates documentation",
              mode: "subagent",
              scope: "global"
            }
          ],
          agentLibrary: [
            {
              id: "reviewer",
              mode: "subagent",
              readOnly: true,
              description:
                "Reviews code changes for bugs, security issues and maintainability without editing files."
            },
            {
              id: "security-auditor",
              mode: "subagent",
              readOnly: true,
              description: "Audits code for security vulnerabilities without editing files."
            },
            {
              id: "architect",
              mode: "subagent",
              readOnly: true,
              description: "Designs solutions and compares approaches before implementation."
            },
            {
              id: "test-writer",
              mode: "subagent",
              description: "Writes and runs automated tests that follow the project's conventions."
            },
            {
              id: "debugger",
              mode: "subagent",
              description:
                "Finds the root cause of bugs, then makes a minimal fix with a regression test."
            },
            {
              id: "refactorer",
              mode: "subagent",
              description: "Restructures code without changing behavior, in small tested steps."
            },
            {
              id: "docs-writer",
              mode: "subagent",
              description: "Writes and updates documentation to match the code."
            }
          ]
        }
      });
    },

    /** Management modal, MCP tab. */
    async mcp() {
      send({ type: "connection", status: "connected" });
      emptyChat();
      send({ type: "showCatalog", what: "mcp" });
      send({
        type: "catalog",
        data: {
          what: "mcp",
          hasWorkspace: true,
          presets: [
            { id: "playwright", title: "Playwright", kind: "local" },
            { id: "chrome-devtools", title: "Chrome DevTools", kind: "local" },
            { id: "context7", title: "Context7", kind: "remote" },
            { id: "deepwiki", title: "DeepWiki", kind: "remote" },
            { id: "grep", title: "Grep (GitHub code search)", kind: "remote" },
            { id: "sequential-thinking", title: "Sequential Thinking", kind: "local" },
            { id: "sentry", title: "Sentry", kind: "remote", signIn: true },
            { id: "linear", title: "Linear", kind: "remote", signIn: true },
            { id: "microsoft-learn", title: "Microsoft Learn", kind: "remote" },
            {
              id: "atlassian",
              title: "Atlassian (Jira, Confluence)",
              kind: "remote",
              signIn: true
            },
            { id: "notion", title: "Notion", kind: "remote", signIn: true }
          ],
          mcp: [
            { name: "playwright", status: "connected", scope: "project", browser: "headless" },
            { name: "context7", status: "connected", scope: "global" },
            { name: "sentry", status: "needs_auth", scope: "global" }
          ]
        }
      });
    },

    /** Management modal, skills tab with the recommended skills. */
    async skills() {
      send({ type: "connection", status: "connected" });
      emptyChat();
      send({ type: "showCatalog", what: "skills" });
      send({
        type: "catalog",
        data: {
          what: "skills",
          hasWorkspace: true,
          skills: [
            {
              id: "review-pr",
              name: "review-pr",
              description: "Review a GitHub pull request",
              scope: "project",
              path: "/p/.opencode/skills/review-pr/SKILL.md"
            },
            {
              id: "release-notes",
              name: "release-notes",
              description: "Draft release notes from merged PRs",
              scope: "user",
              path: "/h/.config/opencode/skills/release-notes/SKILL.md"
            }
          ],
          skillLibrary: [
            {
              id: "code-review",
              description:
                "Review code changes (a diff, branch or pull request) for bugs, security issues and maintainability."
            },
            {
              id: "comment-discipline",
              description: "Write few, short, useful code comments: explain why, not what."
            },
            {
              id: "write-tests",
              description:
                "Write or extend automated tests that follow the project's existing test conventions."
            },
            {
              id: "debug",
              description:
                "Find the root cause of a bug, failing test or crash systematically before changing code."
            },
            {
              id: "commit-message",
              description: "Write a clear git commit message for the staged changes."
            },
            {
              id: "security-review",
              description:
                "Check code for security vulnerabilities (injection, auth, secrets, unsafe input handling)."
            }
          ]
        }
      });
    },

    /** "Changes in this chat" panel. */
    async changes() {
      await SCENES.chat();
      chatState([
        user("msg_u1", 14, 50, "Add input validation to the signup form and write tests for it."),
        assistant("msg_a1", 14, 58, [
          tool("t1", "edit", "src/validation.ts"),
          tool("t2", "edit", "src/components/SignupForm.tsx"),
          tool("t3", "write", "test/validation.test.ts"),
          text("x1", "Done – validation is in place and `npm test` passes (14 tests).")
        ])
      ]);
      await wait();
      $('button[aria-label="Changes in this chat"]').click();
      send({
        type: "sessionChanges",
        sessionID: SES,
        files: [
          { file: "src/validation.ts", status: "modified", additions: 18, deletions: 2 },
          {
            file: "src/components/SignupForm.tsx",
            status: "modified",
            additions: 23,
            deletions: 6
          },
          { file: "test/validation.test.ts", status: "added", additions: 64, deletions: 0 },
          { file: "src/legacy/validate.js", status: "deleted", additions: 0, deletions: 41 }
        ]
      });
    },

    /** Edit tool row expanded with its colored diff. */
    async "tool-diff"() {
      base();
      chatState([
        user("msg_u1", 14, 50, "Use zod for the signup schema with proper messages."),
        assistant("msg_a1", 14, 51, [
          tool("t1", "edit", "Edit applied successfully.", {
            fileDiffs: [
              {
                file: "src/validation.ts",
                status: "modified",
                additions: 8,
                deletions: 1,
                patch: SIGNUP_PATCH
              }
            ]
          }),
          text(
            "x1",
            "The schema now trims the email and enforces a 12-character password with a number."
          )
        ])
      ]);
      await wait();
      const d = $("details.tool");
      if (d) d.open = true;
    },

    /** Find in chat with highlighted matches. */
    async search() {
      await SCENES.chat();
      chatState([
        user("msg_u1", 14, 50, "Add input validation to the signup form and write tests for it."),
        assistant("msg_a1", 14, 52, [
          tool("t1", "read", "src/signup.ts"),
          text(
            "x1",
            "The form has no validation yet. I'll add `validateEmail` and `validatePassword` helpers and call them on submit."
          )
        ]),
        user("msg_u2", 14, 55, "Show the validation errors inline under each field."),
        assistant("msg_a2", 14, 56, [
          tool("t2", "edit", "src/components/SignupForm.tsx"),
          text(
            "x2",
            "Each field now renders its validation message below the input, and the submit button stays disabled until validation passes."
          )
        ])
      ]);
      await wait();
      send({ type: "openSearch" });
      await wait();
      type($("input.search-input"), "validation");
      await wait(400);
    },

    /** Setup banner: OpenCode missing, one click to install. */
    async setup() {
      send({ type: "connection", status: "unreachable", detail: "ECONNREFUSED" });
      emptyChat({ model: null, models: [], permissionMode: "ask" });
      send({
        type: "setupIssue",
        issue: {
          kind: "cli-missing",
          env: "WSL",
          installCommand: "curl -fsSL https://opencode.ai/v2/install | bash"
        }
      });
    }
  };

  window.SCENE_HEIGHTS = {
    chat: 760,
    subagents: 640,
    background: 640,
    rewind: 760,
    "slash-skills": 560,
    agents: 900,
    mcp: 700,
    skills: 760,
    changes: 640,
    "tool-diff": 720,
    search: 640,
    setup: 700
  };

  const name = new URLSearchParams(location.search).get("scene") || "chat";
  const run = SCENES[name];
  if (!run) {
    document.title = "unknown scene";
    return;
  }
  // Let the app start (it posts "ready") before feeding it messages.
  setTimeout(async () => {
    await run();
    await wait(300);
    document.title = "ready";
  }, 50);
})();
