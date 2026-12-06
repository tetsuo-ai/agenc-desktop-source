import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { getPath: () => tmpdir(), getVersion: () => "fixture", isPackaged: false }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
import { runCommand } from "../src/main/daemon/cli.js";

describe("cancellable MCP CLI subprocesses", () => {
  it.each([false, true])("stops a pending process and releases output resources (file-backed=%s)", async (fileBackedOutput) => {
    const controller = new AbortController();
    const command = runCommand(process.execPath, ["-e", "setInterval(()=>{},1000)"], { AGENC_WORKSPACE: tmpdir() }, undefined, { signal: controller.signal, timeoutMs: 5000, fileBackedOutput });
    const check = expect(command).rejects.toThrow(/cancelled|aborted/i);
    const timer = setTimeout(() => controller.abort(), 120);
    try { await check; } finally { clearTimeout(timer); }
  });
  it("does not spawn when already cancelled", async () => {
    const controller = new AbortController();controller.abort();
    await expect(runCommand("/not-a-real-command", [], {}, undefined, { signal: controller.signal })).rejects.toThrow(/aborted/i);
  });
});
