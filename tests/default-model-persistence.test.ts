import { describe, expect, it, vi } from "vitest";

import { persistDefaultModelAndEffort, persistReasoningEffort, providerCanBeDefault } from "../src/renderer/src/defaultModelPersistence.js";

describe("default model persistence", () => {
  it("retries an effort write before committing its in-memory value or reloading", async () => {
    let remembered = "ultra";
    const write = vi.fn().mockRejectedValueOnce(Error("write failed")).mockResolvedValue(undefined);
    const reloadDaemon = vi.fn(async () => {});
    const actions = { setDefaultModel: async () => {}, reloadDaemon,
      setReasoningEffort: async () => { if (remembered !== "high") await persistReasoningEffort("high", write, value => { remembered = value; }); } };
    await expect(persistDefaultModelAndEffort(actions)).rejects.toThrow("write failed");
    expect(remembered).toBe("ultra");
    expect(reloadDaemon).not.toHaveBeenCalled();
    await persistDefaultModelAndEffort(actions);
    expect(write).toHaveBeenCalledTimes(2);
    expect(remembered).toBe("high");
    expect(reloadDaemon).toHaveBeenCalledTimes(1);
  });
  it("writes model, then reasoning effort, then reloads exactly once", async () => {
    const calls: string[] = [];

    await persistDefaultModelAndEffort({
      setDefaultModel: vi.fn(async () => {
        calls.push("model");
      }),
      setReasoningEffort: vi.fn(async () => {
        calls.push("effort");
      }),
      reloadDaemon: vi.fn(async () => {
        calls.push("reload");
      }),
    });

    expect(calls).toEqual(["model", "effort", "reload"]);
  });

  it("does not reload a partially persisted selection", async () => {
    const reloadDaemon = vi.fn(async () => {});

    await expect(
      persistDefaultModelAndEffort({
        setDefaultModel: vi.fn(async () => {}),
        setReasoningEffort: vi.fn(async () => {
          throw new Error("write failed");
        }),
        reloadDaemon,
      }),
    ).rejects.toThrow("write failed");
    expect(reloadDaemon).not.toHaveBeenCalled();
  });
});

describe("a provider may only become the daemon default when it can be used", () => {
  const status = [
    { provider: "grok", usable: true },
    { provider: "cerebras", usable: false },
  ];

  it("refuses a provider the daemon reports as unusable", () => {
    // The soak's turns went out on cerebras/qwen because a failed attempt was
    // still written into config.toml for every session (#184).
    expect(providerCanBeDefault(status, "cerebras")).toBe(false);
  });

  it("allows a provider with a credential", () => {
    expect(providerCanBeDefault(status, "grok")).toBe(true);
  });

  it("allows a provider the status does not mention", () => {
    expect(providerCanBeDefault(status, "openai")).toBe(true);
  });

  it("allows anything when the status cannot be read", () => {
    // One failed IPC call must not make the app unable to set a default.
    expect(providerCanBeDefault(undefined, "cerebras")).toBe(true);
  });
});
