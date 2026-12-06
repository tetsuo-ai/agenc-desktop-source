import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

// The Apply as the app runs it, through its IPC handler, on real git.
const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/unused/goal-apply-test", getVersion: () => "test", isPackaged: false },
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
import "../src/preload/index.js";

const api = () => mocks.api as AgencPreloadApi;
const RUN_ID = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];

describe("a Goal's Apply through the app", () => {
  let root: string;
  let fixtureEnv: NodeJS.ProcessEnv;
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  // The fixture's own git, with none of the caller's GIT_* variables.
  const git = (dir: string, ...args: string[]): string =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: fixtureEnv }).trim();

  /** A project whose branch moved after the run's change was made, so the Apply makes a merge commit. */
  function project(name: string): { dir: string; change: string } {
    const dir = join(root, name);
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "app.js"), "export const name = 'app';\n");
    writeFileSync(join(dir, "notes.txt"), "one\n");
    git(dir, "add", "-A");
    git(dir, ...who, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "--detach");
    writeFileSync(join(dir, "slug.js"), "export const slug = (text) => text.toLowerCase();\n");
    git(dir, "add", "-A");
    git(dir, ...who, "commit", "-q", "-m", "goal change");
    const change = git(dir, "rev-parse", "HEAD");
    git(dir, "update-ref", `refs/agenc/runs/${RUN_ID}`, change);
    git(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "notes.txt"), "one\nlater\n");
    git(dir, ...who, "commit", "-q", "-am", "user kept working");
    return { dir, change };
  }

  /** Runs the Apply with these variables in Desktop's environment, and puts the environment back. */
  async function applyWith(dir: string, leaked: Record<string, string>) {
    const before = Object.fromEntries(Object.keys(leaked).map((key) => [key, process.env[key]]));
    Object.assign(process.env, leaked);
    try {
      return await api().goalApply({ cwd: dir, runId: RUN_ID, commit: null });
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "goal-apply-ipc-"));
    // No global or system git identity, so the person's settings name no one.
    process.env.HOME = join(root, "home");
    process.env.XDG_CONFIG_HOME = join(root, "home", ".config");
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    mkdirSync(process.env.HOME);
    fixtureEnv = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !key.startsWith("GIT_") || key === "GIT_CONFIG_NOSYSTEM"));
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

  it("signs the merge as AgenC whatever author and committer Desktop's environment names", async () => {
    const { dir, change } = project("project");
    const result = await applyWith(dir, {
      GIT_AUTHOR_NAME: "Leaked Author", GIT_AUTHOR_EMAIL: "author@leak.invalid",
      GIT_COMMITTER_NAME: "Leaked Committer", GIT_COMMITTER_EMAIL: "committer@leak.invalid",
    });
    expect(result).toMatchObject({ ok: true, outcome: "merged", commit: change });
    expect(git(dir, "log", "-1", "--format=%an <%ae> %cn <%ce>")).toBe("AgenC <agenc@localhost> AgenC <agenc@localhost>");
  });

  it("applies in the chat's folder even when Desktop's environment points git at another repository", async () => {
    const { dir, change } = project("project");
    const decoy = join(root, "decoy");
    mkdirSync(decoy);
    git(decoy, "init", "-q", "-b", "main");
    writeFileSync(join(decoy, "other.txt"), "another project\n");
    git(decoy, "add", "-A");
    git(decoy, ...who, "commit", "-q", "-m", "other");
    const decoyHead = git(decoy, "rev-parse", "HEAD");
    const result = await applyWith(dir, {
      GIT_DIR: join(decoy, ".git"), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: join(decoy, ".git", "index"),
    });
    expect(result).toMatchObject({ ok: true, outcome: "merged", commit: change });
    expect(git(dir, "rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toContain(change);
    expect(readFileSync(join(dir, "slug.js"), "utf8")).toContain("slug");
    expect(git(decoy, "rev-parse", "HEAD")).toBe(decoyHead);
    expect(git(decoy, "status", "--porcelain")).toBe("");
  });
});
