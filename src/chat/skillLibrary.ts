/**
 * Recommended skills that ship with the extension ("Recommended" in the
 * skills tab). Installing one writes its SKILL.md to the project
 * (`.opencode/skills/<id>/`) or the global skills folder – the server picks
 * new skills up without a restart. vscode-free and without Node imports.
 */

export interface LibrarySkill {
  /** Folder and skill name (lowercase, hyphens). */
  id: string;
  /** Frontmatter description: says when the agent should use the skill. */
  description: string;
  /** Markdown body after the frontmatter. */
  body: string;
}

export const SKILL_LIBRARY: readonly LibrarySkill[] = [
  {
    id: "code-review",
    description:
      "Review code changes (a diff, branch or pull request) for bugs, security issues and maintainability. Use when asked to review, check or audit changes.",
    body: `# Code review

## Steps

1. Get the change: \`git diff\` (or \`git diff <base>...HEAD\` for a branch). Read the
   surrounding code of every hunk, not only the changed lines.
2. Understand the intent first – what is the change trying to do? Check that it
   actually does that, including edge cases (empty input, null, errors, concurrency).
3. Look for, in this order:
   - Correctness bugs and regressions (wrong conditions, off-by-one, missing awaits,
     unhandled errors, broken callers of changed functions).
   - Security: injection, unvalidated input, secrets in code, unsafe file/shell use.
   - Missing or weak tests for the changed behavior.
   - Readability and consistency with the surrounding code.
4. Verify suspicions by reading the code paths or running the tests – do not
   report guesses as facts.

## Output

- Findings ordered by severity, each with \`file:line\`, what is wrong, a concrete
  failing scenario and a suggested fix.
- Say clearly when you found nothing significant. Skip style nitpicks that a
  formatter or linter would handle.
`
  },
  {
    id: "write-tests",
    description:
      "Write or extend automated tests that follow the project's existing test conventions. Use when asked to add tests, improve coverage or test a change.",
    body: `# Write tests

1. Find how the project tests: test runner and config, folder layout, naming,
   helpers and fixtures. Read two or three existing tests near the code under test
   and copy their style.
2. List the behaviors to cover: the main path, edge cases (empty, boundary values,
   invalid input), error handling, and the specific bug or feature at hand.
3. Write focused tests – one behavior per test, descriptive titles, no logic in
   tests, no sleeping on timers (use the runner's fake timers).
4. Prefer real collaborators over mocks; mock only slow or external boundaries
   (network, clock, filesystem) the way existing tests do.
5. Run the new tests and the related suite. A test for a bug must fail without
   the fix – check that when you can.
6. Report what is covered and anything deliberately left out.
`
  },
  {
    id: "debug",
    description:
      "Find the root cause of a bug, failing test or crash systematically before changing code. Use when something is broken and the cause is not obvious.",
    body: `# Debug systematically

1. Reproduce: get the exact error, stack trace and the smallest steps or test that
   trigger it. No fix before a reliable reproduction.
2. Read the error and the code at the failing line; trace where the bad value
   comes from.
3. Form one hypothesis at a time and test it (log, breakpoint, focused test).
   Write down what you ruled out.
4. If it worked before, narrow it down: \`git log\` / \`git bisect\` on the failing test.
5. Fix the root cause, not the symptom. Keep the change minimal.
6. Add a regression test that fails without the fix, then run the related tests.
7. Explain the cause, the fix and why it is correct.
`
  },
  {
    id: "commit-message",
    description:
      "Write a clear git commit message for the staged changes. Use when asked to commit or to write a commit message.",
    body: `# Commit message

1. Read the staged diff: \`git diff --cached\` (if nothing is staged, ask or use
   \`git diff\`). Check \`git log --oneline -10\` for the project's style
   (Conventional Commits, prefixes, language).
2. Subject line: imperative mood, at most ~72 characters, says what changes
   ("Fix …", "Add …"), no trailing period. Follow the project's prefix convention.
3. Body (when the change is not trivial): why the change was needed and anything
   non-obvious – wrapped at ~72 characters. Do not list every file.
4. Mention breaking changes and related issues the way the project does.
5. Never commit secrets or generated files; point them out instead.
`
  },
  {
    id: "pr-description",
    description:
      "Write a pull request title and description from the branch's changes. Use when opening or updating a pull request.",
    body: `# Pull request description

1. Collect the change: \`git log <base>..HEAD\` and \`git diff <base>...HEAD\` (base is
   usually main). Use a pull request template if the repository has one.
2. Title: short, imperative, describes the outcome.
3. Description:
   - **What** changes, in a few bullets for the reviewer.
   - **Why** – the problem or goal, with links to issues.
   - **How to test** – concrete steps or commands.
   - Risks, migrations, follow-ups and screenshots for UI changes.
4. Keep it accurate: only claim what the diff shows and what you verified.
`
  },
  {
    id: "refactor",
    description:
      "Restructure code without changing its behavior, in small verified steps. Use when asked to refactor, clean up, simplify or reorganize code.",
    body: `# Safe refactoring

1. Make sure tests cover the code you will touch; add characterization tests
   first if they are missing.
2. Find every caller and usage (search the whole repository, including tests
   and configs) before renaming or moving anything.
3. Change one thing at a time – rename, extract, move, inline – and run the
   tests after each step. Do not mix refactoring with behavior changes.
4. Keep public APIs stable unless asked; if they change, update all callers.
5. Follow the existing patterns of the codebase rather than introducing new ones.
6. Summarize what moved where and confirm that behavior is unchanged.
`
  },
  {
    id: "explain-codebase",
    description:
      "Explain how a codebase or a feature works – architecture, main flows and where things live. Use for onboarding questions or 'how does X work'.",
    body: `# Explain the codebase

1. Start from the entry points: README, package manifest/build files, main
   modules, configuration.
2. Map the structure: the main folders and what each is responsible for.
3. Trace the requested flow end to end through the real code (follow calls,
   events and data) instead of guessing from file names.
4. Answer at the level asked: overview first, then details. Reference
   \`file:line\` for every key point so the reader can jump there.
5. Mention conventions, gotchas and anything surprising you noticed.
`
  },
  {
    id: "security-review",
    description:
      "Check code for security vulnerabilities (injection, auth, secrets, unsafe input handling). Use when asked for a security review or before shipping sensitive changes.",
    body: `# Security review

Check the code in scope for:

- **Injection:** SQL/NoSQL, shell commands, path traversal, template and HTML/XSS –
  is untrusted input ever concatenated into a query, command, path or markup?
- **AuthN/AuthZ:** missing permission checks, trusting client-side data, IDOR.
- **Secrets:** keys or tokens in code, logs or error messages; weak crypto or
  home-made crypto.
- **Input handling:** validation at trust boundaries, deserialization, file
  uploads, size limits, SSRF on user-supplied URLs.
- **Dependencies & config:** known-vulnerable packages, debug modes, permissive CORS.

For every finding give \`file:line\`, the attack scenario, the impact and a
concrete fix. Distinguish confirmed issues from things to double-check, and do
not report theoretical issues that the code demonstrably prevents.
`
  },
  {
    id: "comment-discipline",
    description:
      "Write few, short, useful code comments: explain why, not what. Use whenever writing or editing code comments and docstrings, or when asked to clean up comments.",
    body: `# Comment discipline

Good code explains itself; comments cover what the code cannot say.

## Write a comment only for

- **Why:** the reason behind a non-obvious decision, a workaround or a trade-off
  ("Retry once: the API returns 503 during deploys").
- **Constraints and gotchas:** invariants, ordering requirements, units,
  thread-safety, known limitations, links to the issue or spec behind odd code.
- **Public API:** a short docstring on exported functions/types when name and
  signature do not already make the contract clear (inputs, return, errors).

## Do not write

- Comments that repeat the code (\`// increment i\`, \`// get the user\`).
- Narration of the change or history ("added", "fixed", "new", "changed from …") –
  that belongs in the commit message.
- Commented-out code, banner/section separators, or a docstring on every
  trivial function.
- Comments that will go stale quickly (exact counts, line numbers, who wrote it).

## Style

- One or two short sentences; plain language; same language and tone as the
  existing comments in the file.
- Prefer a better name or a small extracted function over a comment.
- Keep \`TODO\`s rare and actionable: \`TODO(reason/issue): what is missing\`.
- When you change code, update or delete the comments it makes wrong.

## When cleaning up comments

Remove noise, fix stale comments, keep and sharpen the ones that explain why.
Never change behavior while doing it.
`
  },
  {
    id: "performance",
    description:
      "Investigate and fix performance problems by measuring first. Use when something is slow, uses too much memory or when asked to optimize.",
    body: `# Performance

1. Define the problem with a number: which operation, how slow, on what input,
   and the target.
2. Measure before changing anything – profiler, timing logs, query plans
   (\`EXPLAIN\`), bundle analysis. Find the actual hotspot; do not guess.
3. Fix the biggest cost first. Typical wins: avoid repeated work (N+1 queries,
   recomputation in loops), better data structures, batching, caching with a
   clear invalidation rule, doing less on the hot path.
4. Measure again with the same setup and report before/after numbers.
5. Keep the code readable; do not micro-optimize code that is not hot.
`
  },
  {
    id: "write-docs",
    description:
      "Write or update documentation (README, guides, API docs) that matches the code. Use when documenting a feature, a module or setup steps.",
    body: `# Write documentation

1. Read the code first – docs must describe what it actually does.
2. Match the project's existing doc style, structure and language.
3. Lead with what the reader needs: what it is, how to install/use it with a
   working example, options, and common pitfalls.
4. Be concise and concrete; use lists and code blocks; no marketing language.
5. Update related places too: tables of contents, links, CHANGELOG if the
   project keeps one.
`
  },
  {
    id: "dependency-update",
    description:
      "Update project dependencies safely: check changelogs for breaking changes, update, fix, and verify. Use when upgrading packages or fixing vulnerable dependencies.",
    body: `# Dependency update

1. List what is outdated or vulnerable with the project's package manager
   (\`npm outdated\`, \`npm audit\`, \`pip list --outdated\`, …).
2. Update in small groups; major versions one at a time.
3. For each major update read the changelog/migration guide and search the code
   for affected APIs before changing anything.
4. Keep the lockfile in sync; never edit it by hand.
5. Run build, type check, linters and tests after each group; fix breakages
   properly instead of pinning blindly.
6. Report what was updated, breaking changes handled and anything left pinned
   with the reason.
`
  },
  {
    id: "accessibility-review",
    description:
      "Check web UI code for accessibility problems (semantics, keyboard, focus, labels, contrast). Use when building or reviewing user interfaces.",
    body: `# Accessibility review

Check the UI code for:

- **Semantics:** native elements (\`button\`, \`a\`, \`label\`, headings in order)
  instead of clickable \`div\`s; landmarks; lists and tables used correctly.
- **Keyboard:** everything reachable and operable with Tab/Enter/Space/Escape,
  visible focus, logical focus order, focus managed in dialogs and menus.
- **Names and labels:** form fields have labels, icon buttons have an
  accessible name, images have meaningful \`alt\` (or empty for decoration).
- **ARIA:** only where native semantics are not enough; states kept in sync
  (\`aria-expanded\`, \`aria-selected\`); live regions for async updates.
- **Visual:** text contrast (4.5:1), no information by color alone, works at
  200% zoom, respects \`prefers-reduced-motion\`.

Report each issue with \`file:line\`, who is affected and a concrete fix.
`
  }
];

/** Full SKILL.md content of a library skill. */
export function librarySkillFile(skill: LibrarySkill): string {
  return [
    "---",
    `name: ${skill.id}`,
    `description: ${JSON.stringify(skill.description)}`,
    "---",
    "",
    skill.body.trimEnd(),
    ""
  ].join("\n");
}
