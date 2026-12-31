/** What the window may open in another program, through the preload and the main process's own checks (src/main/openTargets.ts). */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
  shell: { openExternal: vi.fn(async () => {}), openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
}));
vi.mock("electron", () => ({
  app: { getPath: () => tmpdir(), getVersion: () => "test", isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: mocks.shell, net: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { on: vi.fn(), invoke: async (name: string, ...args: unknown[]) => mocks.handlers.get(name)!({}, ...args) },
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
const { openExternal, openPath, showItemInFolder } = mocks.shell;
let root: string;
const at = (...names: string[]): string => join(root, ...names);
const script = (name: string): string => { writeFileSync(at(name), "#!/bin/sh\n"); chmodSync(at(name), 0o755); return at(name); };
const page = (name: string, text = "<title>Report</title>"): string => { writeFileSync(at(name), text); return at(name); };

beforeEach(() => {
  mocks.handlers.clear();
  for (const mock of Object.values(mocks.shell)) mock.mockClear();
  openPath.mockResolvedValue("");
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-open-targets-")));
  registerIpc({ setPush: vi.fn(), skillMarkdownPath: (path: string) => join(path, "SKILL.md") } as unknown as DaemonBridge, {} as BrowserPane);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("a link card's Your browser", () => {
  it("opens an https address and no other kind", async () => {
    await api().openExternal("https://site.test/a?b=c");
    expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://site.test/a?b=c");
    for (const target of ["http://site.test/", "javascript:alert(1)", "data:text/html,x", "mailto:a@site.test", "vscode://file/x", "smb://host/x.html", ""]) {
      await api().openExternal(target);
    }
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openPath).not.toHaveBeenCalled();
  });

  it("opens a page on this computer by its path, its file address or a link to it", async () => {
    const made = page("my page.html");
    symlinkSync(made, at("latest.htm"));
    for (const target of [made, pathToFileURL(made).href, at("latest.htm")]) await api().openExternal(target);
    expect(openPath.mock.calls).toEqual([[made], [made], [made]]);
    openPath.mockClear();
    await api().openExternal(page("other.XHTML"));
    expect(openPath).toHaveBeenCalledExactlyOnceWith(at("other.XHTML"));
  });

  it("opens nothing that is not an existing page", async () => {
    const run = script("run.sh");
    mkdirSync(at("Tool.app"));
    mkdirSync(at("folder.html"));
    symlinkSync(run, at("linked.html"));
    symlinkSync(at("Tool.app"), at("tool.html"));
    symlinkSync(at("missing.html"), at("gone.html"));
    if (process.platform !== "win32") execFileSync("mkfifo", [at("pipe.html")]);
    const run2 = pathToFileURL(run).href;
    for (const target of [
      `${run2}%00.html`, `${run}\0.html`, run, run2, `${run2}#x.html`, `${run2}?x.html`, script("start.command"), script("Tool.desktop"), at("Tool.app"), root,
      at("folder.html"), at("linked.html"), at("tool.html"), at("gone.html"), at("missing.html"), at("pipe.html"), "file://elsewhere.test/a.html",
      "page.html", "file:%ZZ.html", "/".repeat(5000) + "a.html",
    ]) await api().openExternal(target);
    await api().openExternal(7 as never);
    expect(openPath).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("reads a title from the same pages only, and never waits on a pipe", async () => {
    await expect(api().linkTitle(page("named.html"))).resolves.toBe("Report");
    writeFileSync(at("notes.txt"), "<title>Private</title>");
    symlinkSync(at("notes.txt"), at("notes.html"));
    await expect(api().linkTitle(at("notes.html"))).resolves.toBeNull();
    if (process.platform !== "win32") {
      execFileSync("mkfifo", [at("pipe.html")]);
      await expect(api().linkTitle(at("pipe.html"))).resolves.toBeNull();
    }
  });
});

describe("showing a place in the file manager", () => {
  it("opens a folder, and shows a file in the folder that holds it", async () => {
    mkdirSync(at("project"));
    symlinkSync(at("project"), at("link"));
    await api().revealFolder(at("project"));
    await api().revealFolder(at("link"));
    expect(openPath.mock.calls).toEqual([[at("project")], [at("project")]]);
    openPath.mockClear();
    for (const file of [script("start.command"), script("run.sh"), page("report.pdf")]) {
      await api().revealFolder(file);
      expect(showItemInFolder).toHaveBeenLastCalledWith(file);
    }
    expect(openPath).not.toHaveBeenCalled();
  });

  it("does not start an app that is a folder", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    mkdirSync(at("Tool.app"));
    mkdirSync(at("Pane", "Contents"), { recursive: true });
    writeFileSync(at("Pane", "Contents", "Info.plist"), "<plist/>");
    for (const bundle of [at("Tool.app"), at("Pane")]) {
      await api().revealFolder(bundle);
      expect(showItemInFolder).toHaveBeenLastCalledWith(bundle);
    }
    expect(openPath).not.toHaveBeenCalled();
  });

  it("says when there is no such place, and when the file manager refuses", async () => {
    await expect(api().revealFolder("project")).rejects.toThrow("absolute path");
    await expect(api().revealFolder(at("missing"))).rejects.toThrow();
    expect(openPath).not.toHaveBeenCalled();
    openPath.mockResolvedValueOnce("No application is set for this folder.");
    await expect(api().revealFolder(root)).rejects.toThrow("No application is set");
  });
});

describe("a skill's Open", () => {
  it("opens its Markdown file and nothing a link puts in its place", async () => {
    mkdirSync(at("skill"));
    writeFileSync(at("skill", "SKILL.md"), "# Skill\n");
    await api().skillOpen(at("skill"));
    expect(openPath).toHaveBeenCalledExactlyOnceWith(at("skill", "SKILL.md"));
    mkdirSync(at("other"));
    symlinkSync(script("start.command"), at("other", "SKILL.md"));
    await expect(api().skillOpen(at("other"))).rejects.toThrow("cannot be opened");
    expect(openPath).toHaveBeenCalledTimes(1);
  });
});

it("requires a user activation before the Market preload asks for a draft", async () => {
  const report = vi.fn();
  mocks.handlers.set("agenc:market:report", report);
  const userActivation = { isActive: false };
  vi.stubGlobal("navigator", { userActivation });
  try {
    await expect(api().marketReport("job", "task")).rejects.toThrow("Press Report");
    expect(report).not.toHaveBeenCalled();
    userActivation.isActive = true;
    await api().marketReport("job", "task");
    expect(report).toHaveBeenCalledExactlyOnceWith({}, "job", "task");
  } finally { vi.unstubAllGlobals(); }
});
