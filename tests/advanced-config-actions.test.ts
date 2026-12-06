import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
  run: vi.fn(), open: vi.fn(), reload: vi.fn(), save: vi.fn(), decrypt: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/unused/advanced-test", getVersion: () => "test", isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] }, Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {},
  shell: { openPath: mocks.open },
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { on: vi.fn(), invoke: async (name: string, ...args: unknown[]) => {
    const handler = mocks.handlers.get(name);
    if (!handler) throw Error("Missing IPC handler");
    return handler({}, ...args);
  } },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.api = api; } }, webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/fileBackedCommand.js", () => ({ runFileBackedCommand: mocks.run }));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: mocks.decrypt, listProviderKeys: () => [],
  getProviderKey: vi.fn(), setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));

import { registerIpc } from "../src/main/ipc.js";
import "../src/preload/index.js";

const help = "Usage: agenc [options] [PROMPT]\n  config  Show, mutate, validate, or edit config.toml\n  agenc config validate\n";
const output = (stdout: string, stderr = "", code = 0) => ({ stdout, stderr, code, timedOut: false, outputExceeded: false });
let fixture = "";
const api = () => mocks.api as AgencPreloadApi;

describe("Advanced config actions across preload and IPC", () => {
  beforeEach(async () => {
    fixture = await mkdtemp(join(tmpdir(), "agenc-config-actions-"));
    await writeFile(join(fixture, "config.toml"), "config_version = 2\n");
    vi.stubEnv("AGENC_HOME", fixture);
    vi.stubEnv("AGENC_BIN", process.execPath);
    vi.stubEnv("OPENAI_API_KEY", "synthetic-secret-not-for-management");
    mocks.handlers.clear();mocks.run.mockReset();mocks.open.mockReset();mocks.reload.mockReset();mocks.save.mockReset();mocks.decrypt.mockReset();
    mocks.open.mockResolvedValue("");mocks.reload.mockResolvedValue(undefined);
    registerIpc({ setPush: vi.fn(), reloadDaemon: mocks.reload, setDefaultModel: mocks.save } as unknown as DaemonBridge, {} as BrowserPane);
  });
  afterEach(async () => { vi.unstubAllEnvs();await rm(fixture, { recursive: true, force: true }); });

  it("does no validation, reload or credential reads during registration", () => {
    expect(mocks.run).not.toHaveBeenCalled();expect(mocks.reload).not.toHaveBeenCalled();expect(mocks.decrypt).not.toHaveBeenCalled();
  });
  it("validates with explicit capability and success evidence, without provider secrets", async () => {
    mocks.run.mockResolvedValueOnce(output(help)).mockResolvedValueOnce(output(`Config valid: 1 layer(s), home ${fixture}\n`));
    await expect(api().validateConfig()).resolves.toEqual({ valid: true, errors: [] });
    expect(mocks.run.mock.calls.map(([options]) => options.args)).toEqual([["--help"],["config","validate"]]);
    for (const [options] of mocks.run.mock.calls) {
      expect(options.env.AGENC_HOME).toBe(fixture);expect(options.env.OPENAI_API_KEY).toBeUndefined();expect(options.timeoutMs).toBe(15000);
    }
    expect(mocks.reload).not.toHaveBeenCalled();expect(mocks.decrypt).not.toHaveBeenCalled();
  });
  it("never invokes an unadvertised validation command", async () => {
    mocks.run.mockResolvedValueOnce(output("Usage: agenc [options] [PROMPT]\n  config Get a setting\n"));
    const result = await api().validateConfig();expect(result.valid).toBe(false);expect(result.errors[0]).toContain("does not support");expect(mocks.run).toHaveBeenCalledTimes(1);
  });
  it("does not interpret a zero-exit help response as valid", async () => {
    mocks.run.mockResolvedValueOnce(output(help)).mockResolvedValueOnce(output(help));
    expect((await api().validateConfig()).valid).toBe(false);
  });
  it("returns the TOML location without a config secret", async () => {
    mocks.run.mockResolvedValueOnce(output(help)).mockResolvedValueOnce(output("", "TOML parse error at line 7: bad value my-arbitrary-secret", 1));
    const result = await api().validateConfig();expect(result.valid).toBe(false);expect(result.errors[0]).toContain("line 7");expect(JSON.stringify(result)).not.toContain("my-arbitrary-secret");
  });
  it("fails on missing config before launching Core", async () => {
    vi.stubEnv("AGENC_HOME", join(fixture, "missing"));
    expect((await api().validateConfig()).valid).toBe(false);expect(mocks.run).not.toHaveBeenCalled();
  });
  it("opens the exact Core config and data folder", async () => {
    await api().openConfigFile();await api().openConfigFolder();
    expect(mocks.open.mock.calls).toEqual([[join(fixture,"config.toml")],[fixture]]);
  });
  it("opens the actual project independently of Core home", async () => {
    await api().revealFolder("/Volumes/work/project");expect(mocks.open).toHaveBeenCalledExactlyOnceWith("/Volumes/work/project");
  });
  it("surfaces native open failures and rejects relative paths", async () => {
    mocks.open.mockResolvedValue("No application can open this file");
    await expect(api().openConfigFile()).rejects.toThrow("No application can open this file");
    await expect(api().revealFolder("relative/path")).rejects.toThrow("absolute path");expect(mocks.open).toHaveBeenCalledTimes(1);
  });
  it("awaits reload and reports failures instead of fake success", async () => {
    await expect(api().reloadDaemon()).resolves.toBeUndefined();expect(mocks.reload).toHaveBeenCalledTimes(1);
    mocks.reload.mockRejectedValueOnce(Error("TOML parse error at line 8: arbitrary-secret"));
    await expect(api().reloadDaemon()).rejects.toThrow("line 8");
    mocks.reload.mockRejectedValueOnce(Error("AgenC daemon is not connected"));
    await expect(api().reloadDaemon()).rejects.toThrow("not connected");
  });
  it("does not expose config values when saving defaults fails", async () => {
    mocks.save.mockRejectedValueOnce(Error("Invalid permissions.defaultMode: arbitrary-sensitive-value"));
    const message = await api().setDefaultModel("openai", "gpt-6-astra").catch((error: Error) => error.message);
    expect(message).toContain("Could not save defaults");expect(message).toContain("permissions.defaultMode");expect(message).not.toContain("arbitrary-sensitive-value");expect(mocks.reload).not.toHaveBeenCalled();
  });
});
