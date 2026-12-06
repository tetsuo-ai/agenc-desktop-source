/**
 * The second launch of an app whose model is local.
 *
 * The first-run flow starts `ollama serve` itself, so the user never learns
 * that something has to be running. After a reboot nothing is, and every
 * message waited out Core's outage retries ("ollama unavailable after 6
 * attempt(s) ... 30 min of waiting left") with nothing starting it.
 */
import { describe, expect, it } from "vitest";

import { startLocalRuntimeShared } from "../src/main/localModels.js";
import {
  startLocalRuntimeForDefault,
  type LocalRuntimeAutostartApi,
} from "../src/renderer/src/localRuntimeAutostart.js";
import type { LocalRuntimeStatus } from "../src/shared/localModels.js";

function api(
  runtime: LocalRuntimeStatus,
  over: Partial<LocalRuntimeAutostartApi> = {},
): LocalRuntimeAutostartApi & { readonly starts: () => number } {
  let starts = 0;
  return {
    configGet: async () => "http://127.0.0.1:11434",
    localModelsAvailability: async () => ({ runtime }),
    localModelsStartRuntime: async () => {
      starts += 1;
      return { kind: "ready", version: "0.32.5" };
    },
    starts: () => starts,
    ...over,
  };
}

describe("starting the local runtime the default model needs", () => {
  it("starts an installed Ollama that is not running", async () => {
    const bridge = api({ kind: "installed-not-running" });
    expect(await startLocalRuntimeForDefault("ollama", bridge)).toBe("started");
    expect(bridge.starts()).toBe(1);
  });

  it("also starts it when no server address was ever written", async () => {
    const bridge = api({ kind: "installed-not-running" }, { configGet: async () => "" });
    expect(await startLocalRuntimeForDefault("ollama", bridge)).toBe("started");
  });

  it("leaves everything alone when the default model is not local", async () => {
    const bridge = api({ kind: "installed-not-running" });
    expect(await startLocalRuntimeForDefault("grok", bridge)).toBe("not-local");
    expect(await startLocalRuntimeForDefault("", bridge)).toBe("not-local");
    expect(bridge.starts()).toBe(0);
  });

  it("does not start a local server for Ollama running on another machine", async () => {
    const bridge = api(
      { kind: "installed-not-running" },
      { configGet: async () => "http://192.168.1.20:11434" },
    );
    expect(await startLocalRuntimeForDefault("ollama", bridge)).toBe("elsewhere");
    expect(bridge.starts()).toBe(0);
  });

  it("does not start one on the default port when another local port was chosen", async () => {
    // The runtime tools start `ollama serve` on 11434. A server the user put
    // on another port is theirs to run.
    const bridge = api(
      { kind: "installed-not-running" },
      { configGet: async () => "http://127.0.0.1:11500" },
    );
    expect(await startLocalRuntimeForDefault("ollama", bridge)).toBe("elsewhere");
    expect(bridge.starts()).toBe(0);
  });

  it("does not start a server when the saved address could not be read", async () => {
    const bridge = api({ kind: "installed-not-running" }, {
      configGet: async () => { throw new Error("daemon unavailable"); },
    });
    expect(await startLocalRuntimeForDefault("ollama", bridge)).toBe("failed");
    expect(bridge.starts()).toBe(0);
  });

  it("treats an explicit localhost URL without a port as port 80", async () => {
    const bridge = api({ kind: "installed-not-running" }, {
      configGet: async () => "http://localhost",
    });
    expect(await startLocalRuntimeForDefault("ollama", bridge)).toBe("elsewhere");
    expect(bridge.starts()).toBe(0);
  });

  it("does nothing when it is already running or not installed", async () => {
    const running = api({ kind: "ready", version: "0.32.5" });
    expect(await startLocalRuntimeForDefault("ollama", running)).toBe("already-running");
    const missing = api({ kind: "missing" });
    expect(await startLocalRuntimeForDefault("ollama", missing)).toBe("not-installed");
    expect(running.starts() + missing.starts()).toBe(0);
  });

  it("reports a start that did not take", async () => {
    const bridge = api(
      { kind: "installed-not-running" },
      { localModelsStartRuntime: async () => ({ kind: "installed-not-running" }) },
    );
    expect(await startLocalRuntimeForDefault("ollama", bridge)).toBe("did-not-start");
  });

  it("never throws into app start", async () => {
    const bridge = api(
      { kind: "installed-not-running" },
      {
        localModelsAvailability: async () => {
          throw new Error("Error invoking remote method 'agenc:localModels:availability': boom");
        },
      },
    );
    expect(await startLocalRuntimeForDefault("ollama", bridge)).toBe("failed");
  });
});

describe("two callers starting the runtime at once", () => {
  it("starts it once and gives both the same answer", async () => {
    // The launch start and the local-model flow can both ask while the first
    // `ollama serve` is still binding. A second one loses the port race.
    let starts = 0;
    let finish: (status: LocalRuntimeStatus) => void = () => {};
    const start = (): Promise<LocalRuntimeStatus> => {
      starts += 1;
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    const first = startLocalRuntimeShared(start);
    const second = startLocalRuntimeShared(start);
    finish({ kind: "ready", version: "0.32.5" });
    expect(await first).toEqual({ kind: "ready", version: "0.32.5" });
    expect(await second).toEqual({ kind: "ready", version: "0.32.5" });
    expect(starts).toBe(1);
  });

  it("starts again after the previous start has settled", async () => {
    let starts = 0;
    const start = async (): Promise<LocalRuntimeStatus> => {
      starts += 1;
      return { kind: "installed-not-running" };
    };
    await startLocalRuntimeShared(start);
    await startLocalRuntimeShared(start);
    expect(starts).toBe(2);
  });
});
