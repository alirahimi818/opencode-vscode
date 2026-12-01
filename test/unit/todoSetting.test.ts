/**
 * Todo list (`experimental.todo`): which file applies, where it is written –
 * with a real file system (tmp) and a mocked vscode module. OpenCode merges
 * project files (`.opencode/` with higher precedence); all project files
 * that set the value are written.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

vi.mock("vscode", () => ({}));

import { readTodoSetting, writeTodoSetting } from "../../src/catalogUi";
import { todoFlag } from "../../src/chat/mcpConfig";

let root: string;
let project: string;
let previousXdg: string | undefined;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "oc-todo-"));
  project = path.join(root, "projekt");
  await fs.mkdir(path.join(project, ".opencode"), { recursive: true });
  await fs.mkdir(path.join(root, "xdg", "opencode"), { recursive: true });
  previousXdg = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = path.join(root, "xdg");
});
afterEach(async () => {
  if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = previousXdg;
  await fs.rm(root, { recursive: true, force: true });
});

const globalFile = (): string => path.join(root, "xdg", "opencode", "opencode.json");
const read = async (file: string): Promise<boolean | undefined> =>
  todoFlag(await fs.readFile(file, "utf8"));

describe("readTodoSetting / writeTodoSetting", () => {
  it("set nowhere → off, writes to the global file", async () => {
    expect(await readTodoSetting(project)).toEqual({ enabled: false, files: [globalFile()] });
    await writeTodoSetting(project, true);
    expect(await read(globalFile())).toBe(true);
  });

  it(".opencode/opencode.json beats opencode.json; writes to both", async () => {
    const rootCfg = path.join(project, "opencode.json");
    const dotCfg = path.join(project, ".opencode", "opencode.json");
    await fs.writeFile(rootCfg, '{ "experimental": { "todo": true } }');
    await fs.writeFile(dotCfg, '{ "experimental": { "todo": false } }');
    await fs.writeFile(globalFile(), '{ "experimental": { "todo": true } }');
    expect(await readTodoSetting(project)).toEqual({ enabled: false, files: [rootCfg, dotCfg] });
    await writeTodoSetting(project, true);
    expect(await read(rootCfg)).toBe(true);
    expect(await read(dotCfg)).toBe(true);
  });

  it("project file without the value (e.g. only MCP) does not count", async () => {
    await fs.writeFile(path.join(project, "opencode.json"), '{ "mcp": {} }');
    await fs.writeFile(globalFile(), '{ "experimental": { "todo": true } }');
    expect(await readTodoSetting(project)).toEqual({ enabled: true, files: [globalFile()] });
  });
});
