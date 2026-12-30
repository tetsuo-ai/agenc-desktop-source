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

  const timeout = "Sign-in took too long. Try again and finish in your browser.";
  const refused = "X did not approve the sign-in. Try again or use another account.";
  const unreachable = "Could not reach X. Check your internet connection and try again.";
  const fallback = "Could not sign in with X. Try again.";
  const storage = "signed in, but storing tokens failed: Native secure storage is unavailable; xAI OAuth credentials were not saved.";

  it.each([
    ["darwin", storage, "X accepted your sign-in, but your Mac could not save it. Unlock or set up your default keychain in Keychain Access."],
    ["linux", storage, "X accepted your sign-in, but this computer could not save it. Set up or unlock your desktop keyring."],
    ["win32", storage, "X accepted your sign-in, but this computer could not save it. Check your password storage settings."],
    ["linux", "Timed out waiting for the browser sign-in.", timeout],
    ["linux", "Timed out waiting for the browser sign-in", timeout],
    ["linux", "Timed out waiting for xAI device authorization.", timeout],
    ["linux", "xAI OAuth error expired_token: expired", timeout],
    ["linux", "xAI sign-in was cancelled.", "Sign-in was canceled. Try again when you’re ready."],
    ["linux", "xAI sign-in was not completed: access_denied", refused],
    ["linux", "xAI OAuth error access_denied: refused", refused],
    ["linux", "xAI OAuth error invalid_grant", refused],
    ["linux", "xAI token response had no refresh_token: the offline_access scope was rejected; sign in again and approve all requested permissions",
      "AgenC needs permission to keep you signed in. Sign in again and allow the requested access."],
    ["linux", "fetch failed", unreachable],
    ["linux", "xAI device authorization endpoint unavailable", unreachable],
    ["linux", "xAI token endpoint returned non-JSON response (HTTP 403)", fallback],
    ["linux", "xAI device code request failed: 500 fetch failed, access_denied", fallback],
  ])("explains the sign-in failure on %s for %s", async (platform, reason, expected) => {
    const error = new Error(`Error invoking remote method 'agenc:grokOauthLogin': Error: ${reason}`);
    vi.stubGlobal("window", { agenc: { platform, grokOauthLogin: async () => { throw error; } } });
    const state = await import("../src/renderer/src/settingsData.js");
    await expect(state.startGrokOauthLogin()).rejects.toBe(error);
    expect(state.settingsCache.grokError).toBe(expected);
  });

  it("clears progress on failure and the message on a later success", async () => {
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
        grokOauthLogin: vi.fn().mockReturnValueOnce(login.promise).mockResolvedValue("account"),
        providerStatus: async () => [],
        configGet: async () => "",
        providerKeys: async () => [],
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
    expect(state.settingsCache.grokError).toBe(refused);
    expect(state.settingsCache.grokBusy).toBe(false);
    expect(state.settingsCache.grokProgress).toBeNull();

    await expect(state.startGrokOauthLogin()).resolves.toBe("account");
    expect(state.settingsCache.grokError).toBeNull();
  });
});
