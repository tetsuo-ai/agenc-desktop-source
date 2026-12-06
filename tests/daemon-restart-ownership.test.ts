import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// "Restart daemon" (Settings, the new-session rescue) restarts Core through
// `agenc daemon restart`. The reconnect then met an instance the app had not
// spawned and took it for someone else's, so quitting the app left Core
// running with nothing attached (Desktop review 2026-11-18, Core 0.19.37:
// pid 77631 outlived its window). The daemon is a fixture here: no Electron
// process, real Core or model is involved.
const mocks = vi.hoisted(() => ({
  home: "",
  running: null as string | null,
  started: 0,
  connect: vi.fn(),
  cli: vi.fn(),
  shutdowns: [] as string[],
}));
vi.mock("electron", () => ({ app: { getVersion: () => "test", getPath: () => "/unused/restart-ownership-test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: mocks.cli,
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => mocks.home,
  resolveDaemonSocketPath: () => join(mocks.home, "daemon.sock"),
  connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

/** No process has this pid, so the exit wait ends at once. */
const GONE_PID = 2_147_483_000;

function startCore(): void {
  mocks.started += 1;
  mocks.running = `inst-${mocks.started}`;
  writeFileSync(join(mocks.home, "daemon-runtime.json"), JSON.stringify({ pid: GONE_PID, instanceId: mocks.running }));
}

function client(instanceId: string) {
  return {
    request: async (method: string, params: Record<string, unknown> = {}) => {
      if (method === "daemon.shutdown") { mocks.shutdowns.push(String(params.instanceId)); return {}; }
      if (method === "health.ready") return { uptimeMs: 1 };
      if (method === "session.list") return { sessions: [] };
      if (method === "agent.list") return { agents: [] };
      throw new Error(`Unexpected RPC ${method}`);
    },
    close: async () => {},
    listAgents: async () => ({ agents: [] }),
    onNotification: () => () => {},
    onSessionNotification: () => () => {},
    serverProtocolVersion: "1.20.0",
    daemonIdentity: { pid: GONE_PID, instanceId },
  };
}

let bridge: DaemonBridge;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.home = mkdtempSync(join(tmpdir(), "agenc-restart-ownership-"));
  Object.assign(mocks, { running: null, started: 0, shutdowns: [] });
  // An autostart spawns Core when none runs; a probe only finds a running one.
  mocks.connect.mockImplementation(async (options: { autostart?: boolean }) => {
    if (mocks.running === null) {
      if (options.autostart !== true) throw Object.assign(new Error("connect ENOENT"), { code: "ENOENT" });
      startCore();
    }
    return client(mocks.running!);
  });
  mocks.cli.mockImplementation(async (args: readonly string[]) => {
    if (args.join(" ") !== "daemon restart") throw new Error(`Unexpected CLI ${args.join(" ")}`);
    startCore();
    return "";
  });
  bridge = new DaemonBridge();
  bridge.setPush(() => {});
  bridge.daemonExitWaitMs = 10;
});

afterEach(async () => {
  await bridge.stop().catch(() => {});
  rmSync(mocks.home, { recursive: true, force: true });
});

describe("restarting the app's own daemon", () => {
  it("stops the restarted Core when the app quits, as it would have stopped the first one", async () => {
    await bridge.start();
    expect(mocks.running).toBe("inst-1");
    await bridge.restartDaemon();
    expect(mocks.running).toBe("inst-2");
    await bridge.stop();
    expect(mocks.shutdowns).toEqual(["inst-2"]);
  });

  it("leaves a Core the app only connected to running, after a restart too", async () => {
    startCore();
    await bridge.start();
    await bridge.restartDaemon();
    expect(mocks.running).toBe("inst-2");
    await bridge.stop();
    expect(mocks.shutdowns).toEqual([]);
  });
});
