import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  coreCommand: process.platform === "win32" ? process.execPath : "/bundled-core/agenc",
  coreBin: process.platform === "win32" ? "C:\\bundled-core\\bin" : "/bundled-core/bin",
  packaged: true, engine: vi.fn(), run: vi.fn(), stored: {} as Record<string, string>,
}));
vi.mock("electron", () => ({ app: { get isPackaged() { return state.packaged; }, getPath: () => "/unused-whisper-profile" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => state.stored, listProviderKeys: () => Object.keys(state.stored) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({ OPENAI_AUTH_MODE: "api-key", GROK_AUTH_MODE: "oauth" }) }));
vi.mock("../src/main/privateCoreRuntime.js", () => ({ resolvePrivateCoreRuntime: () => ({ agencCommand: state.coreCommand, pathEntries: [state.coreBin] }) }));
vi.mock("../src/main/whisperEngine.js", async original => ({
  ...await original<typeof import("../src/main/whisperEngine.js")>(), resolvePackagedWhisperEngine: state.engine,
}));
vi.mock("../src/main/fileBackedCommand.js", () => ({ runFileBackedCommand: state.run }));

const roots: string[] = [];
beforeEach(() => {
  vi.resetModules(); state.packaged = true; state.stored = { XAI_API_KEY: "fixture-provider-key" };
  state.engine.mockReset().mockReturnValue({ executable: "/bundle/agenc-whisper/bin/whisper-cli", version: "1.9.2" });
  state.run.mockReset().mockResolvedValue({ code: 0, stdout: "ok", stderr: "", timedOut: false, outputExceeded: false });
  vi.stubEnv("AGENC_BIN", process.execPath);
  vi.stubEnv("AGENC_WHISPER_CLI", "/host/untrusted-whisper-cli");
  // A provider endpoint in the developer's shell would hold the stored key back.
  for (const name of Object.keys(process.env)) if (/_BASE_URL$|_API_BASE$/.test(name)) vi.stubEnv(name, "");
});
afterEach(() => { vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("packaged engine Core launch routing", () => {
  it("overrides inherited and stored paths only for Core, preserving provider and home scope", async () => {
    const cli = await import("../src/main/daemon/cli.js");
    vi.stubEnv("AGENC_HOME", "/fixture/private-core-home");
    state.stored.AGENC_WHISPER_CLI = "/stored/untrusted-cli";
    const env = cli.agencSpawnEnv();
    expect(env).toMatchObject({ AGENC_WHISPER_CLI: "/bundle/agenc-whisper/bin/whisper-cli", AGENC_HOME: "/fixture/private-core-home", XAI_API_KEY: "fixture-provider-key", GROK_AUTH_MODE: "oauth" });
    expect(env.PATH?.split(delimiter)[0]).toBe(state.coreBin);
    expect(process.env.AGENC_WHISPER_CLI).toBe("/host/untrusted-whisper-cli");
    expect(cli.spawnPathEnv().AGENC_WHISPER_CLI).toBe("/host/untrusted-whisper-cli");
    expect(cli.packagedWhisperEngineError()).toBeUndefined();
    expect(state.engine).toHaveBeenCalledExactlyOnceWith();
  });

  it("forwards the verified path through SDK autostart without spawning a real daemon", async () => {
    const cli = await import("../src/main/daemon/cli.js");
    const { connect } = await import("../src/vendor/agenc-sdk/index.js");
    const home = mkdtempSync(join(tmpdir(), "agenc-whisper-routing-test-")); roots.push(home);
    const env = { ...cli.agencSpawnEnv(), AGENC_HOME: home };
    const spawn = vi.fn(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("error", new Error("fixture launch stopped")));
      return child;
    });
    await expect(connect({ env, agencCommand: cli.resolveAgencCommand(env), autostart: true, spawn })).rejects.toThrow("fixture launch stopped");
    expect(spawn).toHaveBeenCalledWith(state.coreCommand, ["daemon", "start"], expect.objectContaining({ env: expect.objectContaining({ AGENC_WHISPER_CLI: "/bundle/agenc-whisper/bin/whisper-cli", AGENC_HOME: home }) }));
  });

  it.each([false, true])("forwards the verified path through CLI daemon startup (provider keys %s)", async includeProviderKeys => {
    const cli = await import("../src/main/daemon/cli.js");
    await expect(cli.runAgencCli(["daemon", "start"], { includeProviderKeys, fileBackedOutput: true })).resolves.toBe("ok");
    const command = state.run.mock.calls[0][0];
    expect(command).toMatchObject({ command: state.coreCommand, args: ["daemon", "start"], env: { AGENC_WHISPER_CLI: "/bundle/agenc-whisper/bin/whisper-cli" } });
    expect(command.env.XAI_API_KEY).toBe(includeProviderKeys ? "fixture-provider-key" : undefined);
  });

  it("fails closed for Whisper but keeps Core/chat launches available on a damaged bundle", async () => {
    state.engine.mockImplementation(() => { throw new Error("private corrupt resource path"); });
    const cli = await import("../src/main/daemon/cli.js");
    const { DISABLED_PACKAGED_WHISPER_ENGINE, PACKAGED_WHISPER_ENGINE_REPAIR } = await import("../src/main/whisperEngine.js");
    expect(cli.agencSpawnEnv()).toMatchObject({ AGENC_WHISPER_CLI: DISABLED_PACKAGED_WHISPER_ENGINE, XAI_API_KEY: "fixture-provider-key" });
    expect(cli.packagedWhisperEngineError()).toBe(PACKAGED_WHISPER_ENGINE_REPAIR);
    await expect(cli.runAgencCli(["daemon", "start"], { fileBackedOutput: true })).resolves.toBe("ok");
    expect(state.run.mock.calls[0][0].env.AGENC_WHISPER_CLI).toBe(DISABLED_PACKAGED_WHISPER_ENGINE);
    expect(state.engine).toHaveBeenCalledTimes(1);
    expect(process.env.AGENC_WHISPER_CLI).toBe("/host/untrusted-whisper-cli");
  });

  it("preserves existing host configuration in development and never resolves bundled resources", async () => {
    state.packaged = false;
    const cli = await import("../src/main/daemon/cli.js");
    expect(cli.agencSpawnEnv().AGENC_WHISPER_CLI).toBe("/host/untrusted-whisper-cli");
    expect(cli.packagedWhisperEngineError()).toBeUndefined();
    await cli.runAgencCli(["daemon", "start"], { fileBackedOutput: true });
    expect(state.run.mock.calls[0][0].env.AGENC_WHISPER_CLI).toBe("/host/untrusted-whisper-cli");
    expect(state.engine).not.toHaveBeenCalled();
  });
});
