import { afterEach, describe, expect, it, vi } from "vitest";
import {
  refreshGitHubData,
  refreshGitIdentityData,
  settingsCache,
} from "../src/renderer/src/settingsData.js";

afterEach(() => vi.unstubAllGlobals());

describe("Git settings refresh", () => {
  it("does not misreport a failed status check as an absent CLI", async () => {
    settingsCache.github = { installed: true, account: "fixture" };
    settingsCache.githubError = null;
    vi.stubGlobal("window", { agenc: { githubStatus: vi.fn().mockRejectedValue(new Error("IPC unavailable")) } });
    await refreshGitHubData();
    expect(settingsCache.github).toEqual({ installed: true, account: "fixture" });
    expect(settingsCache.githubError).toBe("IPC unavailable");
  });

  it("keeps the newer GitHub result if an earlier prefetch finishes late", async () => {
    let finish!: (value: { installed: boolean; account: string }) => void;
    const status = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ installed: true, account: "new-account" });
    vi.stubGlobal("window", { agenc: { githubStatus: status } });
    const first = refreshGitHubData();
    await refreshGitHubData();
    finish({ installed: true, account: "old-account" });
    await first;
    expect(settingsCache.github?.account).toBe("new-account");
    expect(settingsCache.githubError).toBeNull();
  });

  it("keeps the last Git identity on a read failure and clears its error on recovery", async () => {
    settingsCache.git = { name: "Fixture", email: "fixture@example.test" };
    const read = vi.fn().mockRejectedValueOnce(new Error("config unreadable"))
      .mockResolvedValueOnce({ name: "Recovered", email: "recovered@example.test" });
    vi.stubGlobal("window", { agenc: { gitConfig: read } });
    await expect(refreshGitIdentityData()).rejects.toThrow("config unreadable");
    expect(settingsCache.git?.name).toBe("Fixture");
    expect(settingsCache.gitError).toBe("config unreadable");
    await refreshGitIdentityData();
    expect(settingsCache.git?.name).toBe("Recovered");
    expect(settingsCache.gitError).toBeNull();
  });
});
