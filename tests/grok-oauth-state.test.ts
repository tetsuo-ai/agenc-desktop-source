import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GrokOauthProgress } from "../src/shared/types.js";

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("shared Grok OAuth renderer state", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("shares one flight and clears progress on new and terminal states", async () => {
    const login = deferred<string>();
    let progressListener: ((progress: GrokOauthProgress) => void) | null = null;
    const grokOauthLogin = vi.fn(() => login.promise);
    vi.stubGlobal("window", {
      agenc: {
        onGrokOauthProgress: (
          listener: (progress: GrokOauthProgress) => void,
        ) => {
          progressListener = listener;
          return () => {
            progressListener = null;
          };
        },
        grokOauthLogin,
        providerStatus: async () => [],
        configGet: async () => "",
        providerKeys: async () => [],
      },
    });
    const state = await import("../src/renderer/src/settingsData.js");
    const changed = vi.fn();
    state.subscribeGrokOauthProgress(changed);
    const emitProgress = (progress: GrokOauthProgress): void => {
      const listener = progressListener as
        | ((value: GrokOauthProgress) => void)
        | null;
      if (listener === null) throw new Error("progress listener not installed");
      listener(progress);
    };

    emitProgress({ stage: "authorize", url: "https://x.ai/auth" });
    expect(state.settingsCache.grokProgress?.stage).toBe("authorize");

    const first = state.startGrokOauthLogin();
    const duplicate = state.startGrokOauthLogin();
    expect(duplicate).toBe(first);
    expect(grokOauthLogin).toHaveBeenCalledOnce();
    expect(state.settingsCache.grokBusy).toBe(true);
    expect(state.settingsCache.grokProgress).toBeNull();

    emitProgress({
      stage: "device_authorize",
      url: "https://x.ai/device",
      userCode: "ABCD-EFGH",
    });
    expect(state.settingsCache.grokProgress?.userCode).toBe("ABCD-EFGH");

    login.resolve("acid@x.com");
    await expect(first).resolves.toBe("acid@x.com");
    expect(state.settingsCache.grokAccount).toBe("acid@x.com");
    expect(state.settingsCache.grokBusy).toBe(false);
    expect(state.settingsCache.grokProgress).toBeNull();
    expect(changed).toHaveBeenCalled();
  });

  it("retains a cleaned terminal error while clearing progress", async () => {
    const login = deferred<string>();
    let progressListener: ((progress: GrokOauthProgress) => void) | null = null;
    vi.stubGlobal("window", {
      agenc: {
        onGrokOauthProgress: (
          listener: (progress: GrokOauthProgress) => void,
        ) => {
          progressListener = listener;
          return () => {
            progressListener = null;
          };
        },
        grokOauthLogin: () => login.promise,
      },
    });
    const state = await import("../src/renderer/src/settingsData.js");
    state.subscribeGrokOauthProgress(() => {});
    const run = state.startGrokOauthLogin();
    const emit = progressListener as
      | ((value: GrokOauthProgress) => void)
      | null;
    if (emit === null) throw new Error("progress listener not installed");
    emit({ stage: "exchanging_code" });

    login.reject(
      new Error(
        "Error invoking remote method 'agenc:grokOauthLogin': Error: access denied",
      ),
    );
    await expect(run).rejects.toThrow("access denied");
    expect(state.settingsCache.grokError).toBe("access denied");
    expect(state.settingsCache.grokBusy).toBe(false);
    expect(state.settingsCache.grokProgress).toBeNull();
  });
});
