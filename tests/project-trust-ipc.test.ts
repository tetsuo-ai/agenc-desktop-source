import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
  realHome: "",
  sent: [] as unknown[],
}));
vi.mock("electron", () => ({
  // The home a packaged app shares with a CLI install. Trust must never land here.
  app: { getPath: () => mocks.realHome, getVersion: () => "test", isPackaged: false },
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (_channel: string, event: unknown) => { mocks.sent.push(event); } } }],
  },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {}, net: {},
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
const unknownMethod = (method: string) =>
  Object.assign(new Error(`unknown daemon method: ${method}`), { code: -32601 });

let root: string;
let privateHome: string;
let repo: string;
let sub: string;
let previousAgencHome: string | undefined;
const trustFile = () => join(privateHome, "trusted-projects.json");

function register(core: {
  readonly projectTrustStatus?: (cwd: string) => Promise<unknown>;
  readonly trustProject?: (cwd: string) => Promise<unknown>;
}): void {
  registerIpc({ setPush: vi.fn(), ...core } as unknown as DaemonBridge, {} as BrowserPane);
}

beforeEach(() => {
  mocks.handlers.clear();
  mocks.sent.length = 0;
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-project-trust-ipc-")));
  mocks.realHome = join(root, "real-home");
  privateHome = join(root, "app-core-home");
  repo = join(root, "repo");
  sub = join(repo, "packages", "web");
  mkdirSync(mocks.realHome, { recursive: true });
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(sub, { recursive: true });
  previousAgencHome = process.env.AGENC_HOME;
  process.env.AGENC_HOME = privateHome;
});

afterEach(() => {
  if (previousAgencHome === undefined) delete process.env.AGENC_HOME;
  else process.env.AGENC_HOME = previousAgencHome;
  rmSync(root, { recursive: true, force: true });
});

describe("project trust asked of Core", () => {
  it("records trust for the root Core resolves, and writes no trust file itself", async () => {
    const trustProject = vi.fn(async () => ({ cwd: sub, projectRoot: repo, trusted: true, alreadyTrusted: false }));
    register({ trustProject });

    await expect(api().trustWorkspace(sub)).resolves.toBe(true);

    expect(trustProject).toHaveBeenCalledWith(sub);
    expect(existsSync(trustFile())).toBe(false);
    expect(readdirSync(mocks.realHome)).toEqual([]);
    // Trusting a folder inside the repository trusted the repository: say so.
    expect(mocks.sent).toEqual([{ kind: "project-trusted", cwd: sub, projectRoot: repo }]);
  });

  it("names the project only when trust newly reached past the folder", async () => {
    const answers = [
      { cwd: sub, projectRoot: repo, trusted: true, alreadyTrusted: true },
      { cwd: repo, projectRoot: repo, trusted: true, alreadyTrusted: false },
    ];
    register({ trustProject: vi.fn(async () => answers.shift()) });

    await expect(api().trustWorkspace(sub)).resolves.toBe(true);
    await expect(api().trustWorkspace(repo)).resolves.toBe(true);
    expect(mocks.sent).toEqual([]);
  });

  it("asks Core whether a folder is trusted", async () => {
    const projectTrustStatus = vi.fn(async (cwd: string) => ({ cwd, projectRoot: repo, trusted: cwd === sub }));
    register({ projectTrustStatus });

    await expect(api().workspaceTrusted(sub)).resolves.toBe(true);
    await expect(api().workspaceTrusted(repo)).resolves.toBe(false);
    expect(projectTrustStatus.mock.calls).toEqual([[sub], [repo]]);
  });

  it("does not fall back when Core fails for another reason", async () => {
    const offline = new Error("AgenC daemon is not connected");
    register({
      projectTrustStatus: vi.fn(async () => { throw offline; }),
      trustProject: vi.fn(async () => { throw offline; }),
    });

    await expect(api().trustWorkspace(sub)).rejects.toThrow("not connected");
    await expect(api().workspaceTrusted(sub)).rejects.toThrow("not connected");
    expect(existsSync(trustFile())).toBe(false);
    expect(readdirSync(mocks.realHome)).toEqual([]);
  });
});

describe("project trust with a Core older than protocol 1.16", () => {
  it("keeps working with the exact-folder list in AGENC_HOME, and keeps its other records", async () => {
    register({
      projectTrustStatus: vi.fn(async () => { throw unknownMethod("project.trustStatus"); }),
      trustProject: vi.fn(async () => { throw unknownMethod("project.trust"); }),
    });
    mkdirSync(privateHome, { recursive: true });
    const choices = [{ path: repo, approvedServerDigests: { docs: "a".repeat(64) } }];
    writeFileSync(trustFile(), `${JSON.stringify({
      version: 1,
      trustedProjects: [],
      projectMcpServerChoices: choices,
      securityAcknowledgements: { "auto-mode-permission-prompt": "2026-09-01T00:00:00.000Z" },
    })}\n`);

    await expect(api().trustWorkspace(sub)).resolves.toBe(true);
    await expect(api().trustWorkspace(sub)).resolves.toBe(true);

    const saved = JSON.parse(readFileSync(trustFile(), "utf8"));
    expect(saved.trustedProjects.map((entry: { path: string }) => entry.path)).toEqual([sub]);
    expect(saved.projectMcpServerChoices).toEqual(choices);
    expect(saved.securityAcknowledgements).toEqual({ "auto-mode-permission-prompt": "2026-09-01T00:00:00.000Z" });
    await expect(api().workspaceTrusted(sub)).resolves.toBe(true);
    await expect(api().workspaceTrusted(repo)).resolves.toBe(false);
    expect(mocks.sent).toEqual([]);
  });
});

describe("a private AGENC_HOME", () => {
  it("leaves the real home untouched on both paths", async () => {
    const fallback = [unknownMethod("project.trust")];
    register({
      trustProject: vi.fn(async (cwd: string) => {
        const next = fallback.shift();
        if (next !== undefined) throw next;
        return { cwd, projectRoot: repo, trusted: true, alreadyTrusted: false };
      }),
    });

    await api().trustWorkspace(sub);
    await api().trustWorkspace(sub);

    expect(existsSync(join(mocks.realHome, ".agenc.json"))).toBe(false);
    expect(existsSync(join(mocks.realHome, ".agenc"))).toBe(false);
    expect(readdirSync(mocks.realHome)).toEqual([]);
    expect(readdirSync(privateHome)).toEqual(["trusted-projects.json"]);
  });
});
