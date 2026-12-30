import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
  run: vi.fn(),
}));
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  return { ...actual, execFile: Object.assign(vi.fn(), { [promisify.custom]: mocks.run }) };
});
vi.mock("electron", () => ({
  app: { getPath: () => "/unused/git-settings-test", getVersion: () => "test", isPackaged: false },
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
const exit = (code: number | string, stderr = "", extra: object = {}) => Object.assign(new Error("fixture command failure"), {
  code, stdout: "", stderr, ...extra,
});

describe("Git identity across actual preload and IPC with mocked Git", () => {
  beforeEach(() => {
    mocks.handlers.clear();mocks.run.mockReset();
    registerIpc({ setPush: vi.fn() } as unknown as DaemonBridge, {} as BrowserPane);
  });

  it("does no Git command during registration", () => expect(mocks.run).not.toHaveBeenCalled());

  it("reads and trims the two global identity fields", async () => {
    mocks.run.mockResolvedValueOnce({ stdout: " Fixture Name \n" }).mockResolvedValueOnce({ stdout: " fixture@localhost \n" });
    await expect(api().gitConfig()).resolves.toEqual({ name: "Fixture Name", email: "fixture@localhost" });
    expect(mocks.run.mock.calls).toEqual([
      ["git", ["config", "--global", "--get", "user.name"]],
      ["git", ["config", "--global", "--get", "user.email"]],
    ]);
  });

  it("treats only a missing key exit as an empty field", async () => {
    mocks.run.mockRejectedValueOnce(exit(1)).mockResolvedValueOnce({ stdout: "fixture@localhost\n" });
    await expect(api().gitConfig()).resolves.toEqual({ name: "", email: "fixture@localhost" });
    mocks.run.mockRejectedValueOnce(exit(1)).mockRejectedValueOnce(exit(1));
    await expect(api().gitConfig()).resolves.toEqual({ name: "", email: "" });
  });

  it.each([
    exit(1, "error: invalid key"), exit(1, "", { stdout: "unexpected output" }),
    exit(1, "", { killed: true }), exit(1, "", { signal: "SIGTERM" }),
    exit(3, "fatal: bad config line 4"), exit(128, "Permission denied"),
    exit("EACCES"), new Error("unknown failure"),
  ])("propagates actual read failure %# instead of fabricating empty config", async (error) => {
    mocks.run.mockRejectedValueOnce(error);
    await expect(api().gitConfig()).rejects.toBe(error);
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it("says in plain words that Git is missing", async () => {
    mocks.run.mockRejectedValueOnce(exit("ENOENT"));
    await expect(api().gitConfig()).rejects.toThrow("Git is not installed on this computer.");
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });

  it("does not return a partial identity when the second read fails", async () => {
    const error = exit(3, "invalid file");
    mocks.run.mockResolvedValueOnce({ stdout: "Fixture" }).mockRejectedValueOnce(error);
    await expect(api().gitConfig()).rejects.toBe(error);
  });

  it.each([
    ["", "fixture@localhost"], ["  \t", "fixture@localhost"], ["Fixture", ""], ["Fixture", " \n"],
    [null, "fixture@localhost"], ["Fixture", 2], ["Fixture", "null\0email"], ["null\0name", "fixture@localhost"],
  ])("rejects invalid identity %# before any write", async (name, email) => {
    const set = mocks.handlers.get("agenc:gitConfigSet")!;
    await expect(set({}, name, email)).rejects.toThrow(/Enter both a Git name and email|Git name and email cannot contain/);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(["fixture@localhost", "name+tag@example.test", "custom-address"])("writes both trimmed fields without a restrictive email rule: %s", async (email) => {
    mocks.run.mockResolvedValue({ stdout: "" });
    await expect(api().gitConfigSet("  Fixture Name  ", ` ${email}\n`)).resolves.toBeUndefined();
    expect(mocks.run.mock.calls).toEqual([
      ["git", ["config", "--global", "--", "user.name", "Fixture Name"]],
      ["git", ["config", "--global", "--", "user.email", email]],
    ]);
  });

  it("keeps option-like identity values literal", async () => {
    mocks.run.mockResolvedValue({ stdout: "" });
    await api().gitConfigSet("--help", "--version");
    expect(mocks.run.mock.calls.map(([, args]) => args)).toEqual([
      ["config", "--global", "--", "user.name", "--help"],
      ["config", "--global", "--", "user.email", "--version"],
    ]);
  });

  it.each([0, 1])("surfaces write failure at step %s without claiming success or retrying", async (step) => {
    const error = exit(4, "could not lock config file");
    if (step === 1) mocks.run.mockResolvedValueOnce({ stdout: "" });
    mocks.run.mockRejectedValueOnce(error);
    await expect(api().gitConfigSet("Fixture", "fixture@localhost")).rejects.toBe(error);
    expect(mocks.run).toHaveBeenCalledTimes(step + 1);
  });
});
