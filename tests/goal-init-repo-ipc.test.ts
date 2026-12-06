import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

// Real git on a temporary folder: the bug is in what the commit holds.
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/unused/goal-init-repo-test", getVersion: () => "test", isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] }, Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { on: vi.fn(), invoke: async (name: string, ...args: unknown[]) => {
    const handler = mocks.handlers.get(name);
    if (!handler) throw new Error("Missing IPC handler");
    return handler({}, ...args);
  } },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.api = api; } }, webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => { throw new Error("Unexpected credential read"); }, listProviderKeys: () => [],
  getProviderKey: vi.fn(), setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));

import { registerIpc } from "../src/main/ipc.js";
import { initializeGoalRepository } from "../src/main/goalInitRepo.js";
import { goalInitNotice } from "../src/renderer/src/goalInitNotice.js";
import "../src/preload/index.js";

const api = () => mocks.api as AgencPreloadApi;
const run = promisify(execFile);
const git = (dir: string, ...args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
const write = (dir: string, file: string, content: string): void => {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), content);
};

describe("a Goal on a folder that is not a repository", () => {
  let root: string;
  let folder: string;
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "goal-init-repo-"));
    folder = join(root, "project");
    mkdirSync(folder);
    // No global or system git identity: the fallback identity is part of the contract.
    process.env.HOME = join(root, "home");
    process.env.XDG_CONFIG_HOME = join(root, "home", ".config");
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    mkdirSync(process.env.HOME);
    mocks.handlers.clear();
    registerIpc({ setPush: vi.fn() } as unknown as DaemonBridge, {} as BrowserPane);
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("commits the folder's files as the base the run builds from", async () => {
    write(folder, "package.json", "{\"scripts\":{\"test\":\"node --test\"}}\n");
    write(folder, "src/capitalize.js", "export const capitalize = (s) => s;\n");
    write(folder, "test/capitalize.test.js", "// test\n");
    await expect(api().goalInitRepo(folder)).resolves.toMatchObject({ ok: true, leftOut: [] });
    // Core provisions the run's worktree at HEAD and never reads the working
    // tree, so HEAD must hold the project. An empty base left the run's steps
    // with an empty worktree.
    expect(git(folder, "ls-tree", "-r", "--name-only", "HEAD").split("\n")).toEqual([
      "package.json", "src/capitalize.js", "test/capitalize.test.js",
    ]);
    expect(git(folder, "status", "--porcelain")).toBe("");
    expect(git(folder, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(folder, "log", "-1", "--format=%an <%ae> %s")).toBe("AgenC <agenc@localhost> Initial commit");
  });

  it("keeps installed dependencies and the run's own worktrees out of the base, without touching the user's files", async () => {
    write(folder, "package.json", "{}\n");
    write(folder, "node_modules/left-pad/index.js", "module.exports = 1;\n");
    write(folder, ".agenc-worktrees/m5-wf123/.git", "gitdir: elsewhere\n");
    await expect(api().goalInitRepo(folder)).resolves.toMatchObject({ ok: true, leftOut: [".agenc-worktrees/", "node_modules/"] });
    expect(git(folder, "ls-tree", "-r", "--name-only", "HEAD")).toBe("package.json");
    const exclude = readFileSync(join(folder, ".git", "info", "exclude"), "utf8").split("\n");
    expect(exclude).toEqual(expect.arrayContaining(["node_modules/", ".agenc-worktrees/"]));
    expect(git(folder, "status", "--porcelain")).toBe("");
  });

  it("still gives an empty folder a base commit", async () => {
    await expect(api().goalInitRepo(folder)).resolves.toMatchObject({ ok: true });
    expect(git(folder, "rev-parse", "HEAD")).toMatch(/^[0-9a-f]{40}$/);
    expect(git(folder, "ls-tree", "-r", "--name-only", "HEAD")).toBe("");
  });

  it("leaves secrets, caches and build output out of a history the user never chose, and says so", async () => {
    // A folder that was never a repository has nothing that says what belongs
    // in one: a later push must not carry an .env file or a private key.
    for (const file of [
      ".env", ".env.local", ".env.example", "certs/server.pem", "certs/server.key", "id_rsa", "id_rsa.pub", ".DS_Store",
      ".venv/bin/python", "venv/lib/x.py", "__pycache__/a.pyc", "app/__pycache__/b.pyc", ".next/cache/x", ".turbo/x",
      "target/debug/app", "dist/app.js", "build/app.js", "src/app.js", "package.json",
    ]) write(folder, file, "x\n");
    const result = await api().goalInitRepo(folder);
    expect(result).toMatchObject({ ok: true });
    expect(git(folder, "ls-tree", "-r", "--name-only", "HEAD").split("\n")).toEqual([".env.example", "package.json", "src/app.js"]);
    expect(result.leftOut).toEqual(expect.arrayContaining([
      ".env", ".env.local", "certs/server.key", "certs/server.pem", "id_rsa", "id_rsa.pub", ".DS_Store",
      ".venv/", "venv/", "__pycache__/", "app/__pycache__/", ".next/", ".turbo/", "target/", "dist/", "build/",
    ]));
    // Local to the new repository only: no file of the user's is written.
    expect(existsSync(join(folder, ".gitignore"))).toBe(false);
    expect(git(folder, "status", "--porcelain")).toBe("");
  });

  it("refuses a folder too large to be one project, before anything is written into it", async () => {
    for (let index = 0; index < 5; index += 1) write(folder, `src/file-${index}.js`, "x\n");
    const byCount = await initializeGoalRepository(folder, run, { maxFiles: 3, maxBytes: 1024 ** 3 });
    expect(byCount).toMatchObject({ ok: false, files: 5 });
    expect(byCount.error).toContain(`${folder} holds 5 files after leaving out secrets, dependencies and build output`);
    expect(byCount.error).toContain("Pick the project's own folder, or make this folder a git repository yourself.");
    write(folder, "big.bin", "y".repeat(4096));
    const bySize = await initializeGoalRepository(folder, run, { maxFiles: 100, maxBytes: 1024 });
    expect(bySize).toMatchObject({ ok: false });
    expect(bySize.error).toContain("more than");
    expect(existsSync(join(folder, ".git"))).toBe(false);
  });

  it("keeps the caller's GIT_ variables out of the repository and its first commit", async () => {
    write(folder, "README.md", "# hello\n");
    const elsewhere = join(root, "elsewhere.git");
    const leaked: Record<string, string> = {
      GIT_DIR: elsewhere, GIT_AUTHOR_NAME: "Leaked Author", GIT_AUTHOR_EMAIL: "author@leak.invalid",
      GIT_COMMITTER_NAME: "Leaked Committer", GIT_COMMITTER_EMAIL: "committer@leak.invalid",
    };
    const before = Object.fromEntries(Object.keys(leaked).map((key) => [key, process.env[key]]));
    Object.assign(process.env, leaked);
    try {
      await expect(api().goalInitRepo(folder)).resolves.toMatchObject({ ok: true });
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    expect(existsSync(elsewhere)).toBe(false);
    expect(git(folder, "ls-tree", "-r", "--name-only", "HEAD")).toBe("README.md");
    expect(git(folder, "log", "-1", "--format=%an <%ae> %cn <%ce>")).toBe("AgenC <agenc@localhost> AgenC <agenc@localhost>");
  });

  it("uses the machine's git identity when there is one", async () => {
    write(process.env.HOME!, ".gitconfig", "[user]\n\tname = Fixture User\n\temail = fixture@localhost\n");
    write(folder, "README.md", "# hello\n");
    await expect(api().goalInitRepo(folder)).resolves.toMatchObject({ ok: true });
    expect(git(folder, "log", "-1", "--format=%an <%ae>")).toBe("Fixture User <fixture@localhost>");
  });
});

describe("the notice after a Goal made a folder a repository", () => {
  it("names what the first commit left out", () => {
    expect(goalInitNotice("/work/app", [])).toBe(
      "Initialized a git repository in /work/app and committed its files, so the run starts from them.",
    );
    expect(goalInitNotice("/work/app", [".env", "node_modules/"])).toBe(
      "Initialized a git repository in /work/app and committed its files, so the run starts from them. Left out of that commit: .env, node_modules/.",
    );
    expect(goalInitNotice("/work/app", ["a", "b", "c", "d", "e", "f", "g", "h"])).toMatch(/Left out of that commit: a, b, c, d, e, f and 2 more\.$/);
  });
});
