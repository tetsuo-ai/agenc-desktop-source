/**
 * A launch used to start about 30 Core processes in its first seconds: the
 * bridge's hydration, the settings prefetch and the window's first render each
 * asked Core for the same inventories, and the window rewrote the default
 * model pair config.toml already held, which also made every later read ask
 * Core again. The bridge now shares those answers (daemon/cliReadCache.ts).
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cliMock = vi.hoisted(() => ({
  providerStatus: vi.fn(async () => [{ provider: "deepseek", usable: true }]),
  configGet: vi.fn(async (key: string) => `value of ${key}`),
  configSet: vi.fn(async () => {}),
  setDefaultModel: vi.fn(async () => {}),
  grokOauthStatus: vi.fn(async () => false),
}));
const pluginsMock = vi.hoisted(() => ({
  pluginStatus: vi.fn(async () => ({ errors: [] })),
  pluginInstall: vi.fn(async () => {}),
}));

vi.mock("../src/main/daemon/cli.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/main/daemon/cli.js")>()),
  ...cliMock,
}));
vi.mock("../src/main/daemon/plugins.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/main/daemon/plugins.js")>()),
  ...pluginsMock,
}));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => ({}),
  listProviderKeys: () => [],
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/agenc-desktop-cli-read-cache-test", getVersion: () => "test" },
  shell: { openExternal: vi.fn(async () => {}) },
}));

import { DaemonBridge } from "../src/main/daemon.js";

let home = "";
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "agenc-cli-read-cache-"));
  vi.stubEnv("AGENC_HOME", home);
  for (const mock of [...Object.values(cliMock), ...Object.values(pluginsMock)]) mock.mockClear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("the bridge's read-only Core CLI answers", () => {
  it("starts one Core process for asks that arrive together", async () => {
    const bridge = new DaemonBridge();
    await Promise.all([bridge.providerStatus(), bridge.providerStatus(), bridge.providerStatus()]);
    await Promise.all([bridge.pluginStatus(), bridge.pluginStatus()]);
    await Promise.all([bridge.configGet("service_tier"), bridge.configGet("service_tier"), bridge.configGet("reasoning_effort")]);
    expect(cliMock.providerStatus).toHaveBeenCalledTimes(1);
    expect(pluginsMock.pluginStatus).toHaveBeenCalledTimes(1);
    expect(cliMock.configGet).toHaveBeenCalledTimes(2);
  });

  it("asks Core again for config and providers after a config write, but keeps the plugin inventory", async () => {
    const bridge = new DaemonBridge();
    await bridge.providerStatus();
    await bridge.pluginStatus();
    await bridge.configGet("service_tier");
    await bridge.configSet("service_tier", "priority");
    await bridge.providerStatus();
    await bridge.pluginStatus();
    await bridge.configGet("service_tier");
    expect(cliMock.providerStatus).toHaveBeenCalledTimes(2);
    expect(cliMock.configGet).toHaveBeenCalledTimes(2);
    expect(pluginsMock.pluginStatus).toHaveBeenCalledTimes(1);
  });

  it("asks Core again for everything after a plugin change or a new key", async () => {
    const bridge = new DaemonBridge();
    await bridge.providerStatus();
    await bridge.pluginStatus();
    await bridge.pluginInstall("iot-builder@agenc-plugins");
    await bridge.pluginStatus();
    await bridge.providerStatus();
    bridge.invalidateCliReads();
    await bridge.providerStatus();
    expect(pluginsMock.pluginStatus).toHaveBeenCalledTimes(2);
    expect(cliMock.providerStatus).toHaveBeenCalledTimes(3);
  });

  it("always reads the Plugins page catalog from Core", async () => {
    const bridge = new DaemonBridge();
    await bridge.pluginStatus({ catalog: true });
    await bridge.pluginStatus({ catalog: true });
    expect(pluginsMock.pluginStatus).toHaveBeenCalledTimes(2);
  });

  it("does not rewrite a default model pair config.toml already names", async () => {
    await writeFile(join(home, "config.toml"), 'config_version = 2\nmodel_provider = "deepseek"\nmodel = "deepseek-flash"\n');
    const bridge = new DaemonBridge();
    await bridge.setDefaultModel("deepseek", "deepseek-flash");
    expect(cliMock.setDefaultModel).not.toHaveBeenCalled();
    await bridge.setDefaultModel("deepseek", "deepseek-v4-pro");
    await bridge.setDefaultModel("openrouter", "deepseek-flash");
    expect(cliMock.setDefaultModel).toHaveBeenCalledTimes(2);
  });

  it("still writes an empty model, which Core resolves to the provider's default", async () => {
    await writeFile(join(home, "config.toml"), 'config_version = 2\nmodel_provider = "deepseek"\nmodel = "deepseek-flash"\n');
    const bridge = new DaemonBridge();
    await bridge.setDefaultModel("deepseek", "");
    expect(cliMock.setDefaultModel).toHaveBeenCalledTimes(1);
  });

  it("writes the pair when config.toml cannot be read", async () => {
    const bridge = new DaemonBridge();
    await bridge.setDefaultModel("deepseek", "deepseek-flash");
    expect(cliMock.setDefaultModel).toHaveBeenCalledTimes(1);
  });
});
