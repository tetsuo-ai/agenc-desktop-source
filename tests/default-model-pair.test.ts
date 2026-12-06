import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock("node:child_process", () => ({ spawn: spawnMock }));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => ({}),
  listProviderKeys: () => [],
}));
vi.mock("electron", () => ({
  app: {
    getPath: () => "/tmp/agenc-desktop-default-model-test",
    getVersion: () => "test",
  },
  shell: { openExternal: vi.fn(async () => {}) },
}));

import { DaemonBridge } from "../src/main/daemon.js";

type ChildProcessMock = EventEmitter & {
  readonly stdin: PassThrough;
  readonly stdout: PassThrough;
  readonly stderr: PassThrough;
  readonly kill: ReturnType<typeof vi.fn>;
};

function childProcessMock(): ChildProcessMock {
  return Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  });
}

function finishChild(child: ChildProcessMock, output = "", code = 0): void {
  if (output.length > 0) child.stdout.emit("data", Buffer.from(output));
  child.emit("exit", code);
  child.emit("close", code);
}

/** The `config …` argv of every CLI spawn, in order. */
function configCalls(): string[][] {
  return spawnMock.mock.calls
    .map((call) => call[1] as string[])
    .filter((args) => args[0] === "config");
}

/**
 * Answer each spawn as it happens. The bridge awaits one child before
 * spawning the next, so the queue is drained by polling rather than primed
 * up front.
 */
async function drain(expected: number): Promise<void> {
  const seen = new Set<ChildProcessMock>();
  for (let i = 0; i < 200 && configCalls().length < expected; i += 1) {
    for (const result of spawnMock.mock.results) {
      const child = result.value as ChildProcessMock;
      if (seen.has(child)) continue;
      seen.add(child);
      finishChild(child);
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  for (const result of spawnMock.mock.results) {
    const child = result.value as ChildProcessMock;
    if (!seen.has(child)) finishChild(child);
  }
}

describe("daemon default model is written as a pair", () => {
  beforeEach(() => {
    vi.stubEnv("AGENC_BIN", "/bin/sh");
    spawnMock.mockReset();
    spawnMock.mockImplementation(() => childProcessMock());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("writes the model before the provider, never the provider alone", async () => {
    const bridge = new DaemonBridge();
    const done = bridge.setDefaultModel("grok", "grok-4.6");
    await drain(2);
    await done;

    const calls = configCalls();
    expect(calls).toEqual([
      ["config", "set", "model", "grok-4.6"],
      ["config", "set", "model_provider", "grok"],
    ]);
  });

  it("resolves an empty model rather than leaving the old one behind", async () => {
    // An empty default model is the ordinary case — it means "whatever this
    // provider serves". Writing only the provider used to leave the previous
    // provider's model under it: an OpenAI model beneath model_provider =
    // "grok", which fails every turn.
    const bridge = new DaemonBridge();
    const done = bridge.setDefaultModel("grok", "");
    // First spawn is the `config get providers.grok.default_model` lookup.
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    finishChild(spawnMock.mock.results[0]!.value as ChildProcessMock, "grok-4.6\n");
    await drain(3);
    await done;

    const calls = configCalls();
    expect(calls[0]).toEqual([
      "config",
      "get",
      "providers.grok.default_model",
    ]);
    expect(calls.slice(1)).toEqual([
      ["config", "set", "model", "grok-4.6"],
      ["config", "set", "model_provider", "grok"],
    ]);
  });

  it("writes nothing when no model can be resolved", async () => {
    // A config left alone is recoverable; a mismatched one is not.
    const bridge = new DaemonBridge();
    const done = bridge.setDefaultModel("grok", "");
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    finishChild(spawnMock.mock.results[0]!.value as ChildProcessMock, "\n");
    await done;

    expect(
      configCalls().filter((args) => args[1] === "set"),
    ).toEqual([]);
  });

  it("ignores an empty provider", async () => {
    const bridge = new DaemonBridge();
    await bridge.setDefaultModel("  ", "grok-4.6");
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
