/**
 * The seam that dropped a download's progress.
 *
 * The version inlined in the component was `install: (tag) => install(tag)`,
 * which silently discards the flow's progress callback. TypeScript allows it,
 * because a function of fewer parameters is assignable to one of more, so
 * nothing caught it and a three and a half gigabyte download ran with an
 * empty screen. These are the assertions that would have.
 */
import { describe, expect, it, vi } from "vitest";

import { installWithProgress, type InstallApi } from "../src/renderer/src/localModelInstall.js";
import type { LocalModelInstallProgress } from "../src/shared/localModels.js";

function api(over: Partial<InstallApi> = {}): {
  readonly api: InstallApi;
  emit: (progress: LocalModelInstallProgress) => void;
  listeners: () => number;
} {
  const listeners = new Set<(progress: LocalModelInstallProgress) => void>();
  return {
    api: {
      localModelsInstall: async (tag) => ({ ok: true as const, tag }),
      onLocalModelProgress: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ...over,
    },
    emit: (progress) => {
      for (const listener of listeners) listener(progress);
    },
    listeners: () => listeners.size,
  };
}

const progress = (fraction: number): LocalModelInstallProgress => ({
  tag: "qwen2.5-coder:7b",
  fraction,
  status: "downloading",
});

describe("installing with progress", () => {
  it("delivers progress to the caller while the pull runs", async () => {
    const seen: number[] = [];
    const harness = api();
    let finish: (value: { ok: true; tag: string }) => void = () => {};
    const gated = api({
      localModelsInstall: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      onLocalModelProgress: harness.api.onLocalModelProgress,
    });

    const running = installWithProgress(gated.api, "qwen2.5-coder:7b", (p) => {
      seen.push(p.fraction ?? -1);
    });
    harness.emit(progress(0.25));
    harness.emit(progress(0.5));
    finish({ ok: true, tag: "qwen2.5-coder:7b" });
    await running;

    expect(seen).toEqual([0.25, 0.5]);
  });

  it("returns what the install returned", async () => {
    const harness = api();
    await expect(
      installWithProgress(harness.api, "qwen2.5-coder:7b", () => {}),
    ).resolves.toEqual({ ok: true, tag: "qwen2.5-coder:7b" });
  });

  it("unsubscribes when the pull finishes", async () => {
    const harness = api();
    await installWithProgress(harness.api, "x:7b", () => {});
    expect(harness.listeners()).toBe(0);
  });

  it("unsubscribes when the pull fails, and when it is cancelled", async () => {
    // A listener that outlives its download writes another download's
    // percentages into a finished flow.
    for (const outcome of [
      { ok: false as const, reason: "no space left on device" },
      { ok: false as const, reason: "cancelled" },
    ]) {
      const harness = api({ localModelsInstall: async () => outcome });
      await installWithProgress(harness.api, "x:7b", () => {});
      expect(harness.listeners()).toBe(0);
    }
  });

  it("unsubscribes even when the install throws", async () => {
    const harness = api({
      localModelsInstall: async () => {
        throw new Error("bridge gone");
      },
    });
    await expect(
      installWithProgress(harness.api, "x:7b", () => {}),
    ).rejects.toThrow(/bridge gone/);
    expect(harness.listeners()).toBe(0);
  });

  it("subscribes before the install starts, not after", async () => {
    // ollama reports the first bytes immediately; subscribing afterwards
    // loses the opening of every download.
    const order: string[] = [];
    const harness = api({
      localModelsInstall: async (tag) => {
        order.push("install");
        return { ok: true as const, tag };
      },
      onLocalModelProgress: (listener) => {
        order.push("subscribe");
        void listener;
        return () => order.push("unsubscribe");
      },
    });
    await installWithProgress(harness.api, "x:7b", () => {});
    expect(order).toEqual(["subscribe", "install", "unsubscribe"]);
  });
});
