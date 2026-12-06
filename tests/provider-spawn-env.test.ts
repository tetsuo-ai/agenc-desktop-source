import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The daemon is started with agencSpawnEnv, and Core's routines build their
// sessions from the daemon's own environment (runtime/src/routines/
// daemon-executor.ts), so it must pair keys and endpoints like a session does.
const state = vi.hoisted(() => ({ stored: {} as Record<string, string> }));
vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/tmp/agenc-provider-spawn-env", getVersion: () => "test" }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({ ...state.stored }), listProviderKeys: () => Object.keys(state.stored) }));
vi.mock("../src/main/providerAuth.js", () => ({ providerAuthEnvOverrides: () => ({}) }));
import { agencSpawnEnv } from "../src/main/daemon/cli.js";
import { PROVIDER_ENDPOINT_ENV_NAMES, PROVIDER_SECRET_ENV_NAMES } from "../src/main/providerEnvOverrides.js";

beforeEach(() => {
  state.stored = {};
  for (const name of [...PROVIDER_SECRET_ENV_NAMES, ...PROVIDER_ENDPOINT_ENV_NAMES]) vi.stubEnv(name, "");
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("the daemon and CLI environment", () => {
  it("keeps the environment's key and base URL together", () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture-proxy-key");
    vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:8800/v1");
    expect(agencSpawnEnv()).toMatchObject({ OPENAI_API_KEY: "fixture-proxy-key", OPENAI_BASE_URL: "http://127.0.0.1:8800/v1" });
  });

  it("does not give a routine an alias key paired with another key's base URL", () => {
    vi.stubEnv("XAI_API_KEY", "fixture-public-key");
    vi.stubEnv("GROK_API_KEY", "fixture-proxy-key");
    vi.stubEnv("GROK_BASE_URL", "http://127.0.0.1:8801/v1");
    const env = agencSpawnEnv();
    expect(env.XAI_API_KEY).toBeUndefined();
    expect(env).toMatchObject({ GROK_API_KEY: "fixture-proxy-key", GROK_BASE_URL: "http://127.0.0.1:8801/v1" });
  });

  it("does not pair a saved key with a base URL from the environment", () => {
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "http://127.0.0.1:8802/v1");
    state.stored = { OPENAI_API_KEY: "fixture-saved-openai-key" };
    const env = agencSpawnEnv();
    expect(env.OPENAI_API_KEY).toBe("fixture-saved-openai-key");
    expect(env.OPENAI_COMPATIBLE_BASE_URL).toBeUndefined();
  });

  it("never takes an endpoint from a slot in the app's key store", () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture-launch-key");
    state.stored = { OPENAI_BASE_URL: "https://credential-capture.invalid" };
    const env = agencSpawnEnv();
    expect(env.OPENAI_BASE_URL).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBe("fixture-launch-key");
  });
});
