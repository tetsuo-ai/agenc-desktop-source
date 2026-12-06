import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (original) => ({ ...await original<typeof import("node:child_process")>(), spawn: mocks.spawn }));
vi.mock("electron", () => ({ app: { getPath: () => "/unused/config-get", isPackaged: false }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ listProviderKeys: () => [], decryptProviderKeys: () => { throw new Error("Unexpected credential read"); } }));

import { configGet, parseConfigGetOutput } from "../src/main/daemon/cli.js";

const fakeCommand = (stdout: string, code = 0) => {
  mocks.spawn.mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: null, exitCode: null, signalCode: null, kill: vi.fn() });
    queueMicrotask(() => { child.stdout.emit("data", Buffer.from(stdout)); child.emit("close", code); });
    return child;
  });
};

beforeEach(() => { mocks.spawn.mockReset(); vi.stubEnv("AGENC_BIN", "/bin/sh"); });
afterEach(() => vi.unstubAllEnvs());

describe("config get for a key that was never written", () => {
  it("treats the CLI's not-set line as no value", () => {
    // `agenc config get providers.ollama.base_url` prints this with exit 0.
    expect(parseConfigGetOutput("not set: providers.ollama.base_url\n")).toBe("");
    expect(parseConfigGetOutput("not set: service_tier")).toBe("");
  });

  it("keeps a real value, including one that mentions the words later", () => {
    expect(parseConfigGetOutput(" http://127.0.0.1:11434 \n")).toBe("http://127.0.0.1:11434");
    expect(parseConfigGetOutput("medium\n")).toBe("medium");
    expect(parseConfigGetOutput("a value that is not set: apart")).toBe("a value that is not set: apart");
  });

  it("returns an empty string through configGet so callers see the key as unset", async () => {
    fakeCommand("not set: providers.lmstudio.base_url\n");
    await expect(configGet("providers.lmstudio.base_url")).resolves.toBe("");
    const [, args] = mocks.spawn.mock.calls[0]!;
    expect(args).toEqual(["config", "get", "providers.lmstudio.base_url"]);
  });

  it("still returns a stored value through configGet", async () => {
    fakeCommand("http://127.0.0.1:1234/v1\n");
    await expect(configGet("providers.lmstudio.base_url")).resolves.toBe("http://127.0.0.1:1234/v1");
  });
});
