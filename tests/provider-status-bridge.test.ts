import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runFileBackedCommandMock } = vi.hoisted(() => ({
  runFileBackedCommandMock: vi.fn(),
}));

vi.mock("../src/main/fileBackedCommand.js", () => ({
  runFileBackedCommand: runFileBackedCommandMock,
}));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => ({}),
  listProviderKeys: () => [],
}));
vi.mock("electron", () => ({
  app: {
    getPath: () => "/tmp/agenc-desktop-provider-status-test",
    getVersion: () => "test",
  },
  shell: { openExternal: vi.fn(async () => {}) },
}));

import { DaemonBridge } from "../src/main/daemon.js";

describe("daemon provider status", () => {
  beforeEach(() => {
    vi.stubEnv("AGENC_BIN", "/bin/sh");
    vi.stubEnv("AGENC_HOME", "/tmp/agenc-desktop-provider-status-test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses file-backed capture for provider JSON larger than a pipe buffer", async () => {
    const entries = Array.from({ length: 180 }, (_, index) => ({
      provider: `provider-${index}`,
      usable: index % 2 === 0,
      detail: "provider inventory metadata ".repeat(3),
    }));
    const output = JSON.stringify({ entries });
    expect(Buffer.byteLength(output)).toBeGreaterThan(8 * 1024);
    runFileBackedCommandMock.mockResolvedValueOnce({
      code: 0,
      stdout: output,
      stderr: "",
      timedOut: false,
      outputExceeded: false,
    });

    const bridge = new DaemonBridge();
    await expect(bridge.providerStatus()).resolves.toEqual(entries);

    expect(runFileBackedCommandMock).toHaveBeenCalledOnce();
    expect(runFileBackedCommandMock).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "/bin/sh",
        args: ["providers", "--json"],
        timeoutMs: 30_000,
        maxOutputBytes: 4 * 1024 * 1024,
      }),
    );
  });
});
