import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  env: { OPENAI_AUTH_MODE: "api-key", GROK_AUTH_MODE: "oauth" } as Record<string, string>,
  stored: {} as Record<string, string>, storedNames: [] as string[],
  set: vi.fn(), get: vi.fn(), run: vi.fn(),
}));
vi.mock("electron", () => ({ app: { getPath: () => "/tmp/agenc-provider-auth-bridge", getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => state.stored, listProviderKeys: () => state.storedNames }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({ ...state.env }), getProviderAuthState: state.get, setProviderAuthPreference: state.set }));
vi.mock("../src/main/fileBackedCommand.js", () => ({ runFileBackedCommand: state.run }));
import { agencSpawnEnv, providerStatus } from "../src/main/daemon/cli.js";
import { DaemonBridge } from "../src/main/daemon.js";

// A provider endpoint in the developer's shell would change which key is used.
beforeEach(() => { for (const name of Object.keys(process.env)) if (/_BASE_URL$|_API_BASE$/.test(name)) vi.stubEnv(name, ""); });
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); state.stored = {}; state.storedNames = []; });
describe("authentication preference bridge wiring", () => {
  it("forwards selected modes to provider inventory, overriding ambient preferences", async () => {
    vi.stubEnv("AGENC_BIN", "/bin/sh");
    vi.stubEnv("AGENC_HOME", "/tmp/agenc-provider-auth-bridge");
    vi.stubEnv("OPENAI_AUTH_MODE", "oauth");
    state.run.mockResolvedValueOnce({ code: 0, stdout: '{"entries":[]}', stderr: "", timedOut: false, outputExceeded: false });
    await providerStatus();
    expect(state.run).toHaveBeenCalledWith(expect.objectContaining({ args: ["providers", "--json"], env: expect.objectContaining(state.env) }));
  });

  it("does not claim a launch-time key is available when the stored key cannot be read", () => {
    vi.stubEnv("OPENAI_API_KEY", "wrong-older-account");
    state.storedNames = ["OPENAI_API_KEY"];
    expect(agencSpawnEnv().OPENAI_API_KEY).toBeUndefined();
  });

  it("changes a preference without requiring or calling a live daemon connection", async () => {
    const expected = { provider: "openai", preference: "api-key", effectiveMode: "api-key", available: { oauth: true, apiKey: true }, appliesTo: "new-sessions" };
    state.set.mockResolvedValueOnce(expected);
    state.get.mockResolvedValueOnce(expected);
    const bridge = new DaemonBridge();
    await expect(bridge.setProviderAuthMode("openai", "api-key")).resolves.toEqual(expected);
    await expect(bridge.providerAuthState("openai")).resolves.toEqual(expected);
    expect(state.set).toHaveBeenCalledWith("openai", "api-key");
    expect(state.run).not.toHaveBeenCalled();
  });
});
