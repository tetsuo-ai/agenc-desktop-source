import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runFileBackedCommandMock, storedKeys } = vi.hoisted(() => ({
  runFileBackedCommandMock: vi.fn(),
  storedKeys: { MOONSHOT_API_KEY: "stored-moonshot-secret" },
}));

vi.mock("../src/main/fileBackedCommand.js", () => ({
  runFileBackedCommand: runFileBackedCommandMock,
}));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => ({ ...storedKeys }),
  listProviderKeys: () => Object.keys(storedKeys),
}));
vi.mock("electron", () => ({
  app: {
    getPath: () => "/tmp/agenc-desktop-kimi-models-test",
    getVersion: () => "test",
  },
  shell: { openExternal: vi.fn(async () => {}) },
}));

import { DaemonBridge } from "../src/main/daemon.js";
import { parseKimiModels } from "../src/main/daemon/cli.js";
import { discoverKimiModelsFromCore } from "../src/main/ipc.js";

const HELP_WITH_KIMI =
  "Usage:\n       agenc kimi-models [--json]\nCommands:\n  kimi-models  List Kimi models\n";

function commandResult(
  stdout: string,
  code = 0,
  stderr = "",
): {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: false;
  readonly outputExceeded: false;
} {
  return { code, stdout, stderr, timedOut: false, outputExceeded: false };
}

function supportCommand(): void {
  runFileBackedCommandMock.mockResolvedValueOnce(commandResult(HELP_WITH_KIMI));
}

describe("Kimi model discovery bridge", () => {
  beforeEach(() => {
    vi.stubEnv("AGENC_BIN", "/bin/sh");
    vi.stubEnv("AGENC_HOME", "/tmp/agenc-desktop-kimi-models-test");
    runFileBackedCommandMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the bundled Core command with a fixed argv and provider-key environment", async () => {
    supportCommand();
    runFileBackedCommandMock.mockResolvedValueOnce(
      commandResult(
        JSON.stringify({
          ok: true,
          models: [
            "kimi-k3",
            "kimi-k2.7-code",
            "kimi-k2.7-code-highspeed",
            "kimi-k2.6",
          ],
        }),
      ),
    );

    const bridge = new DaemonBridge();
    await expect(bridge.kimiModels()).resolves.toEqual([
      "kimi-k3",
      "kimi-k2.7-code",
      "kimi-k2.7-code-highspeed",
      "kimi-k2.6",
    ]);

    expect(runFileBackedCommandMock).toHaveBeenCalledTimes(2);
    const capability = runFileBackedCommandMock.mock.calls[0]?.[0];
    expect(capability).toEqual(
      expect.objectContaining({
        command: "/bin/sh",
        args: ["--help"],
        timeoutMs: 10_000,
        maxOutputBytes: 4 * 1024 * 1024,
      }),
    );
    expect(capability.env.MOONSHOT_API_KEY).toBeUndefined();

    const discovery = runFileBackedCommandMock.mock.calls[1]?.[0];
    expect(discovery).toEqual(
      expect.objectContaining({
        command: "/bin/sh",
        args: ["kimi-models", "--json"],
        timeoutMs: 45_000,
        maxOutputBytes: 4 * 1024 * 1024,
      }),
    );
    expect(discovery.env.MOONSHOT_API_KEY).toBe("stored-moonshot-secret");
    expect(discovery.args.join(" ")).not.toContain("stored-moonshot-secret");
    expect(discovery.args).not.toContain("https://api.moonshot.ai/v1");
  });

  it("preserves a valid empty account listing without a curated fallback", async () => {
    supportCommand();
    runFileBackedCommandMock.mockResolvedValueOnce(
      commandResult('{"ok":true,"models":[]}'),
    );

    const bridge = new DaemonBridge();
    await expect(bridge.kimiModels()).resolves.toEqual([]);
    await expect(
      discoverKimiModelsFromCore({ kimiModels: async () => [] }),
    ).resolves.toEqual({ ok: true, models: [] });
  });

  it.each([
    "not-json",
    '{"ok":true,"models":"kimi-k3"}',
    '{"ok":true,"models":["kimi-k3",7]}',
    '{"ok":true,"models":["unknown-kimi"]}',
    '{"ok":true,"models":["kimi-k2.6","kimi-k3"]}',
    '{"ok":true,"models":["kimi-k3"],"token":"must-not-pass"}',
  ])("rejects a malformed or contract-breaking Core response: %s", async (output) => {
    supportCommand();
    runFileBackedCommandMock.mockResolvedValueOnce(commandResult(output));

    const bridge = new DaemonBridge();
    await expect(bridge.kimiModels()).rejects.toThrow(
      "AgenC Core returned an invalid Kimi models response.",
    );
  });

  it("surfaces Core's structured error while redacting a leaked credential", async () => {
    supportCommand();
    runFileBackedCommandMock.mockResolvedValueOnce(
      commandResult(
        '{"ok":false,"error":"Moonshot refused Bearer sk-secret-value (HTTP 401)"}',
        1,
      ),
    );

    const bridge = new DaemonBridge();
    const error = await bridge.kimiModels().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("Moonshot refused Bearer [redacted]");
    expect((error as Error).message).not.toContain("sk-secret-value");
  });

  it("keeps a missing-key diagnosis and returns it through the IPC result", async () => {
    supportCommand();
    runFileBackedCommandMock.mockResolvedValueOnce(
      commandResult(
        '{"ok":false,"error":"Add MOONSHOT_API_KEY before refreshing Kimi models."}',
        1,
      ),
    );

    const bridge = new DaemonBridge();
    await expect(discoverKimiModelsFromCore(bridge)).resolves.toEqual({
      ok: false,
      models: [],
      error: "Add MOONSHOT_API_KEY before refreshing Kimi models.",
    });
  });

  it("fails safely on an older Core without invoking an unknown command", async () => {
    runFileBackedCommandMock.mockResolvedValueOnce(
      commandResult("Usage:\n       agenc providers [--json]\n"),
    );

    const bridge = new DaemonBridge();
    await expect(bridge.kimiModels()).rejects.toThrow(
      /does not support Kimi model discovery.*Update AgenC Core/i,
    );
    expect(runFileBackedCommandMock).toHaveBeenCalledOnce();
    expect(runFileBackedCommandMock.mock.calls[0]?.[0].args).toEqual(["--help"]);
  });

  it("parses only the exact canonical Core success shape", () => {
    expect(parseKimiModels('{"ok":true,"models":["kimi-k3"]}\n')).toEqual([
      "kimi-k3",
    ]);
    expect(() => parseKimiModels('{"ok":false,"error":"network down"}')).toThrow(
      "network down",
    );
  });
});
