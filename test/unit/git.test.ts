import { describe, expect, it, vi } from "vitest";
import { ensureBranch, type GitRunResult } from "../../src/git";

function mockRun(results: GitRunResult[]) {
  const run = vi.fn(async (_args: string[], _cwd: string): Promise<GitRunResult> => {
    const r = results.shift();
    if (!r) throw new Error("more git calls than scripted");
    return r;
  });
  return run;
}

describe("git: ensureBranch", () => {
  it("creates a missing branch in the main checkout and returns its name", async () => {
    const run = mockRun([{ code: 0, stderr: "" }]);
    await expect(ensureBranch("/repo", "fix-x", run)).resolves.toBe("fix-x");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]).toEqual([["branch", "fix-x"], "/repo"]);
  });

  it("reuses a branch that already exists", async () => {
    const run = mockRun([
      { code: 128, stderr: "fatal: a branch named 'fix-x' already exists" },
      { code: 0, stderr: "" }
    ]);
    await expect(ensureBranch("/repo", "fix-x", run)).resolves.toBe("fix-x");
    expect(run.mock.calls[1]).toEqual([
      ["rev-parse", "--verify", "--quiet", "refs/heads/fix-x"],
      "/repo"
    ]);
  });

  it("returns undefined when neither creation nor lookup works (detached start)", async () => {
    const run = mockRun([
      { code: 128, stderr: "fatal: not a git repository" },
      { code: 1, stderr: "fatal: not a git repository" }
    ]);
    await expect(ensureBranch("/repo", "fix-x", run)).resolves.toBeUndefined();
  });
});
