import { describe, expect, it, vi } from "vitest";

import { startDesktopRuntime } from "./runtimeStartup.js";

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe("desktop runtime startup", () => {
  it("does not advertise the logical HTTP identity as a TCP listener for private controls", async () => {
    const report = vi.fn();
    await startDesktopRuntime({
      browserMcp: { socketPath: "/private/socket", start: async () => "http://127.0.0.1:43117/mcp", registerWithDaemon: async () => {} },
      bridge: { start: async () => {} }, report,
    });
    expect(report).toHaveBeenCalledExactlyOnceWith("[browser-mcp] serving private Desktop socket");
  });

  it("waits for Browser MCP registration before starting the daemon", async () => {
    const events: string[] = [];
    const browserStartEntered = deferred();
    const browserStartRelease = deferred();
    const registrationEntered = deferred();
    const registrationRelease = deferred();
    const report = vi.fn();
    const browserMcp = {
      start: vi.fn(async () => {
        events.push("browser:start");
        browserStartEntered.resolve();
        await browserStartRelease.promise;
        return "http://127.0.0.1:43117/mcp";
      }),
      registerWithDaemon: vi.fn(async () => {
        events.push("browser:register");
        registrationEntered.resolve();
        await registrationRelease.promise;
      }),
    };
    const bridge = {
      start: vi.fn(async () => {
        events.push("daemon:start");
      }),
    };

    const startup = startDesktopRuntime({ browserMcp, bridge, report });
    await browserStartEntered.promise;

    expect(events).toEqual(["browser:start"]);
    expect(browserMcp.registerWithDaemon).not.toHaveBeenCalled();
    expect(bridge.start).not.toHaveBeenCalled();

    browserStartRelease.resolve();
    await registrationEntered.promise;

    expect(events).toEqual(["browser:start", "browser:register"]);
    expect(bridge.start).not.toHaveBeenCalled();

    registrationRelease.resolve();
    await startup;

    expect(events).toEqual([
      "browser:start",
      "browser:register",
      "daemon:start",
    ]);
    expect(report).toHaveBeenCalledWith(
      "[browser-mcp] serving http://127.0.0.1:43117/mcp",
    );
  });

  it.each(["server start", "registration"] as const)(
    "reports %s failure and still starts the daemon",
    async (failedPhase) => {
      const report = vi.fn();
      const bridge = { start: vi.fn(async () => {}) };
      const browserMcp = {
        start: vi.fn(async () => {
          if (failedPhase === "server start") {
            throw new Error("server start failed");
          }
          return "http://127.0.0.1:43117/mcp";
        }),
        registerWithDaemon: vi.fn(async () => {
          if (failedPhase === "registration") {
            throw new Error("registration failed");
          }
        }),
      };

      await expect(
        startDesktopRuntime({ browserMcp, bridge, report }),
      ).resolves.toBeUndefined();

      expect(report).toHaveBeenCalledWith(
        `[browser-mcp] unavailable: Error: ${failedPhase} failed`,
      );
      expect(bridge.start).toHaveBeenCalledOnce();
      expect(browserMcp.registerWithDaemon).toHaveBeenCalledTimes(
        failedPhase === "server start" ? 0 : 1,
      );
    },
  );

  it("starts the daemon even if status reporting fails", async () => {
    const bridge = { start: vi.fn(async () => {}) };

    await expect(
      startDesktopRuntime({
        browserMcp: {
          start: async () => "http://127.0.0.1:43117/mcp",
          registerWithDaemon: async () => {},
        },
        bridge,
        report: () => {
          throw new Error("reporter unavailable");
        },
      }),
    ).resolves.toBeUndefined();

    expect(bridge.start).toHaveBeenCalledOnce();
  });
});
