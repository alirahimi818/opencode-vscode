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
  /** Minutes ago (chat list shows "x min ago" / a time). */
  const ago = (min) => Date.now() - min * 60000;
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

  const WT = "/home/me/.local/share/opencode/worktree/shop";
  const SESSIONS = [
    { id: SES, title: "Signup form validation", updatedAt: ago(2), location: "/home/me/shop" },
    {
      id: "ses_wt1",
      title: "Upgrade to React 19",
      updatedAt: ago(9),
      location: `${WT}/react-19`,
      worktree: "react-19",
      busy: true
    },
    {
      id: "ses_wt2",
      title: "Dark mode for the checkout",
      updatedAt: ago(74),
      location: `${WT}/dark-mode`,
      worktree: "dark-mode"
    },
    { id: "ses_b", title: "Fix flaky checkout e2e test", updatedAt: ago(230) },
    { id: "ses_c", title: "Migrate config loader to zod", updatedAt: ago(1500) }
  ];
  const BRANCH = { current: "main", default: "main" };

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
      branch: BRANCH,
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
      branch: BRANCH,
      ...extra
    });
  }

  /** Management modal on one tab with its data. */
  function catalog(what, data) {
    send({ type: "connection", status: "connected" });
    emptyChat();
    send({ type: "showCatalog", what });
    send({ type: "catalog", data: { what, hasWorkspace: true, ...data } });
  }

  /** Scheduled prompts of the demo project (`automations` message). */
  function automations() {
    const now = Date.now();
    const base = { projectID: "proj_shop", directory: "/home/me/shop", tz: "Europe/Berlin" };
    return {
      type: "automations",
      agents: ["explore", "general"],
      items: [
        {
          ...base,
          id: "aut_1",
          name: "Daily test report",
          sessionID: SES,
          trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "Europe/Berlin" },
          action: {
            type: "prompt",
            prompt:
              "Run the full test suite, summarize failures with file and line and propose fixes for the top three."
          },
          status: "active",
          nextDueAt: now + 5.5 * 3600000,
          runCount: 12,
          lastRunAt: now - 18.5 * 3600000,
          lastOutcome: "fired",
          created: 5
        },
        {
          ...base,
          id: "aut_2",
          name: "Watch the checkout error log",
          sessionID: "ses_b",
          sessionTitle: "Fix flaky checkout e2e test",
          trigger: { type: "every", every: "2 hours" },
          action: {
            type: "prompt",
            prompt:
              "Check the checkout error log for new failures since the last run and report them.",
            subagent: "explore"
          },
          status: "active",
          nextDueAt: now + 40 * 60000,
          runCount: 31,
          lastRunAt: now - 80 * 60000,
          lastOutcome: "fired",
          expires: now + 6 * 86400000,
          created: 4
        },
        {
          ...base,
          id: "aut_3",
          name: "Nightly lint and typecheck",
          sessionID: SES,
          trigger: { type: "cron", cron: "30 2 * * *", tz: "Europe/Berlin" },
          action: { type: "shell", command: "npm run lint && npm run typecheck" },
          status: "paused",
          runCount: 6,
          lastRunAt: now - 2 * 86400000,
          lastOutcome: "failed",
          lastOutput:
            "Exit code: 1\nsrc/signup.ts:12:7  error  'legacyCheck' is defined but never used\n✖ 1 problem (1 error, 0 warnings)",
          created: 3
        }
      ]
    };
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

    /** Chat list: worktree chats with badges, "New chat in worktree" form open. */
    async sessions() {
      await SCENES.chat();
      await wait();
      $('button[aria-label="Show/hide chat list"]').click();
      await wait();
      $(".session-worktree-new").click();
      send({ type: "branches", branches: ["main", "feat/payments", "origin/main"] });
      await wait();
      const [name, branch] = Array.from(document.querySelectorAll(".worktree-modal-box input"));
      type(name, "payments-api");
      type(branch, "feat/payments");
      name.blur();
      branch.blur();
    },

    /** A chat working in its own worktree: chip next to the input + its branch. */
    async worktree() {
      base();
      send({
        type: "sessionList",
        sessions: SESSIONS,
        activeID: "ses_wt1",
        scope: "project",
        projectAvailable: true
      });
      chatState(
        [
          user("msg_u1", 14, 30, "Upgrade the app to React 19 and fix whatever breaks."),
          assistant(
            "msg_a1",
            14,
            31,
            [
              tool("t1", "bash", "npm install react@19 react-dom@19"),
              tool("t2", "edit", "src/main.tsx"),
              tool("t3", "edit", "src/components/Modal.tsx"),
              text(
                "x1",
                "Switched to `createRoot`, replaced the removed `ReactDOM.render` calls and moved `forwardRef` components to the new `ref` prop. Running the tests in this worktree now – your main checkout stays untouched."
              )
            ],
            { streaming: true }
          )
        ],
        {
          busy: true,
          worktree: { name: "react-19", directory: `${WT}/react-19` },
          branch: { current: "react-19", default: "main" }
        }
      );
    },

    /** Messages typed while the agent works: queued, with "take back". */
    async queue() {
      base();
      chatState(
        [
          user("msg_u1", 14, 50, "Add input validation to the signup form and write tests for it."),
          assistant(
            "msg_a1",
            14,
            52,
            [
              tool("t1", "read", "src/signup.ts"),
              tool("t2", "edit", "src/validation.ts"),
              text("x1", "Validation helpers are in place – writing the tests now.")
            ],
            { streaming: true }
          ),
          user("msg_q1", 14, 53, "Also check that the password isn't the same as the email.", {
            queued: "queue"
          })
        ],
        { busy: true }
      );
      await wait();
      type(input(), "Use vitest, not jest");
      $(".send-btn, button.send")?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
      );
    },

    /** Rules for one chat (settings menu → Chat rules). */
    async rules() {
      catalog("instructions", {
        rules: [
          {
            key: "tests-first",
            text: "Write a failing test before every fix and run the suite after each change.",
            json: false
          },
          {
            key: "no-migrations",
            text: "Don't touch anything under db/migrations – ask instead.",
            json: false
          }
        ]
      });
    },

    /** Model providers: keys, browser sign-in, switching between keys. */
    async providers() {
      catalog("providers", {
        providers: [
          {
            id: "openrouter",
            name: "OpenRouter",
            credentials: [
              { id: "c1", label: "Work", method: "api", active: true },
              { id: "c2", label: "Private", method: "api", active: false }
            ],
            envNames: ["OPENROUTER_API_KEY"],
            hasModels: true,
            methods: [{ kind: "key" }]
          },
          {
            id: "anthropic",
            name: "Anthropic",
            credentials: [{ id: "c3", label: "Claude Pro/Max", method: "oauth", active: true }],
            envNames: ["ANTHROPIC_API_KEY"],
            hasModels: true,
            methods: [{ kind: "oauth", id: "claude", label: "Claude Pro/Max" }, { kind: "key" }]
          },
          {
            id: "ollama",
            name: "Ollama (local)",
            credentials: [],
            envNames: [],
            hasModels: true,
            methods: []
          },
          {
            id: "openai",
            name: "OpenAI",
            credentials: [],
            envNames: ["OPENAI_API_KEY"],
            hasModels: false,
            methods: [{ kind: "oauth", id: "chatgpt", label: "ChatGPT Plus/Pro" }, { kind: "key" }]
          },
          {
            id: "google",
            name: "Google",
            credentials: [],
            envNames: ["GEMINI_API_KEY"],
            hasModels: false,
            methods: [{ kind: "key" }]
          }
        ]
      });
    },

    /** Statistics with OpenCode plan limits. */
    async stats() {
      const day = 86400000;
      const activity = Array.from({ length: 30 }, (_, i) => {
        const d = new Date(Date.now() - (29 - i) * day);
        const wave = [0, 12, 30, 44, 18, 0, 6, 52, 61, 38, 24, 0, 0, 33, 47, 70, 58, 21, 9, 0];
        return { date: d.toISOString().slice(0, 10), steps: wave[i % wave.length] };
      });
      catalog("stats", {
        stats: {
          range: "30d",
          from: Date.now() - 30 * day,
          to: Date.now(),
          sessions: 64,
          subagents: 118,
          prompts: 412,
          steps: 3874,
          activeDays: 22,
          streak: 6,
          cost: 38.42,
          tokens: { input: 61200000, output: 1840000, reasoning: 420000, cacheRead: 48900000 },
          activity,
          tools: {
            calls: 5210,
            failed: 87,
            usage: [
              { name: "read", calls: 1904, failed: 3 },
              { name: "edit", calls: 1288, failed: 41 },
              { name: "bash", calls: 1012, failed: 38 },
              { name: "grep", calls: 621, failed: 0 },
              { name: "task", calls: 118, failed: 5 }
            ]
          },
          models: [
            { model: "openrouter/qwen3-coder", steps: 2210, cost: 12.8, tokens: 39100000 },
            { model: "anthropic/claude-sonnet", steps: 1402, cost: 25.62, tokens: 22400000 },
            { model: "ollama/qwen2.5-coder:14b", steps: 262, cost: 0, tokens: 1900000 }
          ]
        },
        planLimits: {
          workspace: "Personal",
          usageURL: "https://opencode.ai",
          meters: [
            { period: "rolling", percent: 34, limited: false, resetsAt: Date.now() + 3 * 3600000 },
            { period: "weekly", percent: 71, limited: false, resetsAt: Date.now() + 4 * day },
            { period: "monthly", percent: 48, limited: false, resetsAt: Date.now() + 17 * day }
          ],
          budgets: []
        }
      });
    },

    /** Everything allowed with "Always" in this project. */
    async permissions() {
      catalog("permissions", {
        savedPermissions: [
          { id: "p1", action: "shell", resource: "npm test *", updatedAt: Date.now() - 3600000 },
          { id: "p2", action: "shell", resource: "npx vitest *", updatedAt: Date.now() - 7200000 },
          { id: "p3", action: "shell", resource: "git status", updatedAt: Date.now() - 86400000 },
          { id: "p4", action: "edit", resource: "src/**", updatedAt: Date.now() - 2 * 86400000 },
          { id: "p5", action: "edit", resource: "test/**", updatedAt: Date.now() - 2 * 86400000 },
          {
            id: "p6",
            action: "webfetch",
            resource: "https://react.dev/*",
            updatedAt: Date.now() - 4 * 86400000
          }
        ]
      });
    },

    /** Scheduled prompts: the list behind the header clock. */
    async schedules() {
      base();
      chatState([
        user("msg_u1", 14, 50, "Add input validation to the signup form and write tests for it."),
        assistant("msg_a1", 14, 52, [text("x1", "Done – 14 new tests, all green.")])
      ]);
      send(automations());
      await wait();
      $(".auto-btn").click();
      send(automations());
      await wait();
      // Project scope: this chat's schedules plus the other chats'.
      document.querySelectorAll(".auto-scope .cm-seg-btn")[1]?.click();
    },

    /** Scheduled prompts: "Schedule…" from the send menu, cron preset. */
    async "schedule-form"() {
      base();
      chatState([
        user("msg_u1", 14, 50, "Add input validation to the signup form and write tests for it."),
        assistant("msg_a1", 14, 52, [text("x1", "Done – 14 new tests, all green.")])
      ]);
      send(automations());
      await wait();
      type(
        input(),
        "Run the full test suite, summarize failures with file and line and propose fixes."
      );
      $('.send-menu-item[data-delivery="schedule"]').click();
      await wait();
      document.querySelectorAll(".auto-when-box .cm-seg-btn")[2]?.click();
      await wait();
      document.querySelectorAll(".auto-chip")[0]?.click();
      const ends = document.querySelectorAll(".auto-when-box select");
      const sel = ends[ends.length - 1];
      if (sel) {
        sel.value = "in 30 days";
        sel.dispatchEvent(new Event("change"));
      }
    },

    /** Scheduled prompts: the agent schedules one itself (automation_create). */
    async "schedule-agent"() {
      base();
      chatState([
        user(
          "msg_u1",
          9,
          2,
          "Every weekday at 9, run the tests and tell me what broke overnight. Stop after a month."
        ),
        assistant("msg_a1", 9, 3, [
          tool("t1", "automation_create", "Daily test report", {
            automation: {
              op: "create",
              name: "Daily test report",
              trigger: { type: "cron", cron: "0 9 * * 1-5" },
              action: {
                type: "prompt",
                prompt:
                  "Run the full test suite, list what broke since yesterday with file and line, and propose fixes."
              },
              expires: "in 30 days"
            }
          }),
          text(
            "x1",
            "Scheduled: weekdays at 09:00 in this chat, for the next 30 days. Pause or delete it from the clock in the header."
          )
        ])
      ]);
      send(automations());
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
    setup: 700,
    sessions: 640,
    worktree: 640,
    queue: 800,
    rules: 560,
    providers: 430,
    stats: 900,
    permissions: 560,
    schedules: 760,
    "schedule-form": 860,
    "schedule-agent": 520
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
