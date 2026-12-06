import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../src/vendor/agenc-sdk/index.js";

// Quitting right after launch: the app is still bringing up its daemon when
// the teardown runs. No Electron process, real daemon or filesystem write.
const mocks = vi.hoisted(() => ({ connect: vi.fn(), home: "/fixture/agenc-quit-during-start" }));
vi.mock("electron", () => ({ app: { getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
vi.mock("../src/main/providerEnvOverrides.js", async (importOriginal) => ({ ...await importOriginal<Record<string, unknown>>(), providerEnvOverrides: () => ({}) }));
vi.mock("../src/main/compactionEnvOverrides.js", () => ({ compactionEnvOverrides: () => ({}) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}), getProviderAuthState: () => ({}) }));
vi.mock("../src/main/daemon/cli.js", () => ({
  packagedWhisperEngineError: () => undefined, agencSpawnEnv: () => ({}), resolveAgencCommand: () => "/never-executed-core",
  createCliBridgeFields: () => ({}), providerStatus: async () => [],
  runCliLogin: async () => {}, invalidateAccountAccess: () => {},
  runAgencCli: () => { throw new Error("Unexpected CLI execution"); },
  resolveAgencCliCwd: () => "/fixture/project", spawnPathEnv: () => ({}),
}));
vi.mock("../src/main/daemon/plugins.js", () => ({ createPluginBridgeFields: () => ({ mcpAuthRuns: new Map() }), pluginStatus: async () => ({ errors: [] }) }));
vi.mock("../src/vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../src/vendor/agenc-sdk/index.js")>(),
  // No daemon-runtime.json there, so an autostarted daemon counts as the app's own.
  resolveAgencHome: () => mocks.home, resolveDaemonSocketPath: () => "/fixture/agenc/socket",
  connect: mocks.connect,
}));
import { DaemonBridge } from "../src/main/daemon.js";

function fakeClient(instanceId: string, request: ReturnType<typeof vi.fn>) {
  return {
    daemonIdentity: { instanceId, pid: 999_999 },
    request: (method: string, params?: JsonObject) => request(method, params),
    close: async () => {}, listAgents: async () => ({ agents: [] }), onNotification: () => () => {},
    onSessionNotification: () => () => {}, spawnAgent: vi.fn(), resumeSession: vi.fn(), attachAgent: vi.fn(),
  };
}

let bridge: DaemonBridge | undefined;
afterEach(async () => {
  await bridge?.stop();
  bridge = undefined;
  vi.resetAllMocks();
  mocks.home = "/fixture/agenc-quit-during-start";
});

describe("quitting while the daemon is starting", () => {
  it("shuts down the daemon this app was starting, once it is up", async () => {
    let finishStart: ((client: unknown) => void) | undefined;
    mocks.connect.mockImplementation(async ({ autostart }: { autostart: boolean }) => {
      if (!autostart) throw new Error("no daemon yet");
      return new Promise((resolve) => { finishStart = resolve; });
    });
    const request = vi.fn(async () => ({}));
    bridge = new DaemonBridge();
    bridge.setPush(() => {});

    const started = bridge.start();
    await vi.waitFor(() => expect(finishStart).toBeDefined());
    const inFlight = bridge.startInFlight;
    const stopped = bridge.stop();
    finishStart!(fakeClient("spawned-by-this-app", request));
    await Promise.all([started, stopped]);

    expect(request).toHaveBeenCalledWith("daemon.shutdown", { instanceId: "spawned-by-this-app" });
    // The app does not come up on a daemon it is closing.
    expect(request).not.toHaveBeenCalledWith("health.ready", undefined);
    // The quit path reads this to allow a starting daemon time to come up.
    expect(inFlight).toBe(true);
    expect(bridge.startInFlight).toBe(false);
  });

  it("leaves a daemon that was already running to its owner", async () => {
    let finishProbe: ((client: unknown) => void) | undefined;
    mocks.connect.mockImplementation(async ({ autostart }: { autostart: boolean }) => {
      if (autostart) throw new Error("unexpected autostart");
      return new Promise((resolve) => { finishProbe = resolve; });
    });
    const request = vi.fn(async () => ({}));
    bridge = new DaemonBridge();
    bridge.setPush(() => {});

    const started = bridge.start();
    await vi.waitFor(() => expect(finishProbe).toBeDefined());
    const stopped = bridge.stop();
    finishProbe!(fakeClient("started-elsewhere", request));
    await Promise.all([started, stopped]);

    expect(request).not.toHaveBeenCalledWith("daemon.shutdown", expect.anything());
  });

  it("starts nothing when a reconnect lands after stop()", async () => {
    bridge = new DaemonBridge();
    bridge.setPush(() => {});
    await bridge.stop();
    await bridge.reconnect();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("keeps ownership when it reconnects to the daemon it spawned", async () => {
    const request = vi.fn(async () => ({}));
    let probes = 0;
    mocks.connect.mockImplementation(async ({ autostart }: { autostart: boolean }) => {
      if (!autostart && probes++ === 0) throw new Error("no daemon yet");
      return fakeClient("spawned-by-this-app", request);
    });
    bridge = new DaemonBridge();
    bridge.setPush(() => {});
    await bridge.start();
    await bridge.reconnect();
    // The reconnect went through the probe, not the autostart.
    expect(mocks.connect.mock.calls.map(([options]) => (options as { autostart: boolean }).autostart))
      .toEqual([false, true, false]);
    await bridge.stop();
    expect(request).toHaveBeenCalledWith("daemon.shutdown", { instanceId: "spawned-by-this-app" });
  });

  it("stops the daemon it was starting when the quit deadline passes first", async () => {
    const home = mkdtempSync(join(tmpdir(), "agenc-quit-deadline-"));
    mocks.home = home;
    writeFileSync(join(home, "daemon-runtime.json"), JSON.stringify({ pid: 2, instanceId: "before" }));
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const exited = new Promise<NodeJS.Signals | null>((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
    try {
      mocks.connect.mockImplementation(async ({ autostart }: { autostart: boolean }) => {
        if (!autostart) throw new Error("no daemon yet");
        // The daemon comes up and records itself, but the start never finishes.
        writeFileSync(join(home, "daemon-runtime.json"), JSON.stringify({ pid: child.pid, instanceId: "spawned-by-this-app" }));
        return new Promise(() => {});
      });
      bridge = new DaemonBridge();
      bridge.setPush(() => {});
      void bridge.start();
      await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(2));
      expect(bridge.startInFlight).toBe(true);
      bridge.terminateStartingDaemon();
      expect(await exited).toBe("SIGTERM");
      bridge = undefined; // its start never settles; nothing left to stop
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("leaves a daemon alone when the runtime record shows the instance from before the start", async () => {
    const home = mkdtempSync(join(tmpdir(), "agenc-quit-deadline-"));
    mocks.home = home;
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      writeFileSync(join(home, "daemon-runtime.json"), JSON.stringify({ pid: child.pid, instanceId: "someone-elses" }));
      mocks.connect.mockImplementation(async ({ autostart }: { autostart: boolean }) => {
        if (!autostart) throw new Error("no daemon yet");
        return new Promise(() => {});
      });
      bridge = new DaemonBridge();
      bridge.setPush(() => {});
      void bridge.start();
      await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledTimes(2));
      bridge.terminateStartingDaemon();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
      bridge = undefined;
    } finally {
      child.kill("SIGKILL");
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("quitting waits for the app's own Core to exit", () => {
  // Core accepts daemon.shutdown at once and exits after closing its sessions.
  // A child process stands in for it; its pid is the one the daemon reports.
  function ownDaemon(pid: number | undefined, request: ReturnType<typeof vi.fn>): void {
    let probes = 0;
    mocks.connect.mockImplementation(async ({ autostart }: { autostart: boolean }) => {
      if (!autostart && probes++ === 0) throw new Error("no daemon yet");
      return { ...fakeClient("spawned-by-this-app", request), daemonIdentity: { instanceId: "spawned-by-this-app", pid } };
    });
  }

  it("returns only once the Core process that accepted shutdown is gone", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1200)"], { stdio: "ignore" });
    const request = vi.fn(async () => ({}));
    ownDaemon(child.pid, request);
    bridge = new DaemonBridge();
    bridge.setPush(() => {});
    await bridge.start();
    await bridge.stop();
    bridge = undefined;
    expect(request).toHaveBeenCalledWith("daemon.shutdown", { instanceId: "spawned-by-this-app" });
    expect(child.exitCode ?? child.signalCode).not.toBeNull();
  });

  it("stops waiting at its bound and never kills a Core that is still closing", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      ownDaemon(child.pid, vi.fn(async () => ({})));
      bridge = new DaemonBridge();
      bridge.daemonExitWaitMs = 300;
      bridge.setPush(() => {});
      await bridge.start();
      const startedStop = Date.now();
      await bridge.stop();
      bridge = undefined;
      const waited = Date.now() - startedStop;
      expect(waited).toBeGreaterThanOrEqual(250);
      expect(waited).toBeLessThan(3_000);
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
    } finally {
      child.kill("SIGKILL");
    }
  });
});

describe("quitting when Core does not take the shutdown request", () => {
  // SIGTERM does not exist on Windows: process.kill() there ends the process at
  // once and none of Core's cleanup runs. Linux and macOS keep the SIGTERM
  // fallback, which Core handles as a clean stop.
  function reportPlatform(value: NodeJS.Platform): () => void {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value });
    return () => Object.defineProperty(process, "platform", platform);
  }
  function coreProcess(script: string) {
    const child = spawn(process.execPath, ["-e", script], { stdio: "ignore" });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once("exit", (code, signal) => resolve({ code, signal })));
    return { child, exited };
  }
  /** Probe fails, autostart spawns `pid`, and any later connect is a fresh one. */
  function spawnedDaemon(pid: number | undefined, first: ReturnType<typeof vi.fn>, fresh: () => unknown): void {
    let connects = 0;
    mocks.connect.mockImplementation(async () => {
      connects += 1;
      if (connects === 1) throw new Error("no daemon yet");
      if (connects === 2) return { ...fakeClient("spawned-by-this-app", first), daemonIdentity: { instanceId: "spawned-by-this-app", pid } };
      return fresh();
    });
  }
  const refusesShutdown = () => vi.fn(async (method: string) => {
    if (method === "daemon.shutdown") throw new Error("AgenC daemon connection closed");
    return {};
  });

  it("on Windows asks again over a fresh connection instead of ending Core", async () => {
    const restorePlatform = reportPlatform("win32");
    const core = coreProcess("setTimeout(() => {}, 800)");
    try {
      const first = refusesShutdown();
      const second = vi.fn(async () => ({ shuttingDown: true }));
      spawnedDaemon(core.child.pid, first, () =>
        ({ ...fakeClient("spawned-by-this-app", second), daemonIdentity: { instanceId: "spawned-by-this-app", pid: core.child.pid } }));
      bridge = new DaemonBridge();
      bridge.daemonExitWaitMs = 5_000;
      bridge.setPush(() => {});
      await bridge.start();
      await bridge.stop();
      bridge = undefined;

      expect(first).toHaveBeenCalledWith("daemon.shutdown", { instanceId: "spawned-by-this-app" });
      expect(mocks.connect.mock.calls.at(-1)?.[0]).toMatchObject({ autostart: false });
      expect(second).toHaveBeenCalledWith("daemon.shutdown", { instanceId: "spawned-by-this-app" });
      // Core exited by itself: nothing ended it.
      expect(await core.exited).toEqual({ code: 0, signal: null });
    } finally {
      restorePlatform();
      core.child.kill("SIGKILL");
    }
  });

  it("on Windows sends nothing to a different instance on the fresh connection", async () => {
    const restorePlatform = reportPlatform("win32");
    const core = coreProcess("setTimeout(() => {}, 600)");
    try {
      const other = vi.fn(async () => ({}));
      spawnedDaemon(core.child.pid, refusesShutdown(), () => fakeClient("a-later-instance", other));
      bridge = new DaemonBridge();
      bridge.daemonExitWaitMs = 5_000;
      bridge.setPush(() => {});
      await bridge.start();
      await bridge.stop();
      bridge = undefined;

      expect(other).not.toHaveBeenCalledWith("daemon.shutdown", expect.anything());
      expect(await core.exited).toEqual({ code: 0, signal: null });
    } finally {
      restorePlatform();
      core.child.kill("SIGKILL");
    }
  });

  it("on Windows ends Core only after the wait, when no request was taken", async () => {
    const restorePlatform = reportPlatform("win32");
    const core = coreProcess("setInterval(() => {}, 1000)");
    try {
      spawnedDaemon(core.child.pid, refusesShutdown(), () => { throw new Error("connect ENOENT"); });
      bridge = new DaemonBridge();
      bridge.daemonExitWaitMs = 300;
      bridge.setPush(() => {});
      await bridge.start();
      const startedStop = Date.now();
      await bridge.stop();
      bridge = undefined;

      expect(Date.now() - startedStop).toBeGreaterThanOrEqual(250);
      expect((await core.exited).signal).not.toBeNull();
    } finally {
      restorePlatform();
      core.child.kill("SIGKILL");
    }
  });

  it("on Linux and macOS still sends SIGTERM at once, which Core handles as a clean stop", async () => {
    const restorePlatform = reportPlatform("linux");
    const core = coreProcess("setInterval(() => {}, 1000)");
    try {
      spawnedDaemon(core.child.pid, refusesShutdown(), () => { throw new Error("unexpected fresh connection"); });
      bridge = new DaemonBridge();
      bridge.daemonExitWaitMs = 5_000;
      bridge.setPush(() => {});
      await bridge.start();
      const startedStop = Date.now();
      await bridge.stop();
      bridge = undefined;

      expect(mocks.connect).toHaveBeenCalledTimes(2);
      expect(Date.now() - startedStop).toBeLessThan(2_000);
      expect(await core.exited).toEqual({ code: null, signal: "SIGTERM" });
    } finally {
      restorePlatform();
      core.child.kill("SIGKILL");
    }
  });
});
