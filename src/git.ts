/**
 * Minimal git helper for worktree chats: creates a branch in the
 * project's main checkout before a worktree is created. The server's
 * `POST /api/worktree` only accepts *existing* branches (a new name
 * answers 400 "invalid reference"); with a branch the worktree chat
 * has one from the start – name == branch, so merging is a plain
 * `git merge <name>`.
 *
 * The branch starts at the repository's current HEAD – the same commit
 * a worktree would use detached. If git is missing, the folder is no
 * repository or the name is unusable, the worktree starts detached
 * (previous behaviour).
 *
 * Deliberately vscode-free (injectable runner for tests); runs git the
 * same way as the OpenCode CLI (Windows PATHEXT / .cmd shims via
 * resolveServerCommand).
 */
import { execFile } from "node:child_process";
import { resolveServerCommand } from "./serverProcess";

export interface GitRunResult {
  code: number | null;
  stderr: string;
}

export type GitRunner = (args: string[], cwd: string) => Promise<GitRunResult>;

export const runGit: GitRunner = (args, cwd) =>
  new Promise((resolve) => {
    const r = resolveServerCommand("git", args);
    execFile(
      r.file,
      r.args,
      { cwd, timeout: 15_000, shell: r.shell, windowsHide: true, encoding: "utf8" },
      (err, _stdout, stderr) => {
        if (!err) {
          resolve({ code: 0, stderr: "" });
          return;
        }
        const code = typeof err.code === "number" ? err.code : null;
        resolve({ code: code ?? 1, stderr: (stderr || err.message || "").trim() });
      }
    );
  });

/**
 * Ensures that branch `name` exists in the repository's main checkout
 * (created from the current HEAD if missing). Returns `name` if the
 * worktree can check the branch out, `undefined` if it cannot (git
 * missing, no repository, invalid or colliding name, …) – the worktree
 * then starts detached.
 */
export async function ensureBranch(
  repoDir: string,
  name: string,
  run: GitRunner = runGit
): Promise<string | undefined> {
  const created = await run(["branch", name], repoDir);
  if (created.code === 0) return name;
  // Already there (e.g. a second chat with the same name): reuse it.
  const exists = await run(["rev-parse", "--verify", "--quiet", "refs/heads/" + name], repoDir);
  if (exists.code === 0) return name;
  return undefined;
}
