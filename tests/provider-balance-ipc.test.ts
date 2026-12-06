import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  exposed: { value: null as unknown },
  invoke: vi.fn(),
  getKey: vi.fn(),
  decryptKeys: vi.fn(),
  listKeys: vi.fn((): string[] => []),
  fetch: vi.fn(),
  authState: vi.fn(),
  authMode: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/unused/provider-balance-ipc", getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  ipcRenderer: { on: vi.fn(), invoke: mocks.invoke },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.exposed.value = api; } },
  webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({
  getProviderKey: mocks.getKey,
  decryptProviderKeys: mocks.decryptKeys,
  listProviderKeys: mocks.listKeys, setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));

import { registerIpc } from "../src/main/ipc.js";
import "../src/preload/index.js";

function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  return Promise.resolve().then(() => {
    const handler = mocks.handlers.get(channel);
    if (!handler) throw Error("IPC handler missing");
    return handler({}, ...args);
  });
}
const state = {
  provider: "openai", preference: "oauth", effectiveMode: "oauth",
  available: { oauth: true, apiKey: true }, appliesTo: "new-sessions",
};

describe("provider balance and authentication IPC", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.fetch.mockReset(); mocks.getKey.mockReset(); mocks.decryptKeys.mockReset();
    mocks.authState.mockReset(); mocks.authMode.mockReset(); mocks.invoke.mockReset();
    mocks.listKeys.mockReset().mockReturnValue([]);
    // Only this explicit mock can receive the synthetic test credential.
    vi.stubGlobal("fetch", mocks.fetch);
    // No endpoint variable from the developer's shell may decide where a key goes.
    for (const name of Object.keys(process.env)) if (/_BASE_URL$|_API_BASE$/.test(name)) vi.stubEnv(name, "");
    mocks.getKey.mockReturnValue("synthetic-balance-key");
    mocks.authState.mockResolvedValue(state);
    mocks.authMode.mockResolvedValue(state);
    mocks.invoke.mockImplementation(invoke);
    registerIpc({
      setPush: vi.fn(), providerAuthState: mocks.authState, setProviderAuthMode: mocks.authMode,
    } as unknown as DaemonBridge, {} as BrowserPane);
  });

  it("does not read any key or request any balance during registration", () => {
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("forwards only the provider ID through preload and uses the fixed main endpoint/key", async () => {
    mocks.fetch.mockResolvedValue(Response.json({
      is_available: true,
      balance_infos: [{ currency: "USD", total_balance: "12.5", granted_balance: "2.5", topped_up_balance: "10" }],
    }));
    const api = mocks.exposed.value as AgencPreloadApi;
    const result = await api.providerBalance("deepseek");
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("agenc:providerBalance", "deepseek");
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("DEEPSEEK_API_KEY");
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("https://api.deepseek.com/user/balance", expect.objectContaining({
      method: "GET", redirect: "error", credentials: "omit",
      headers: expect.objectContaining({ Authorization: "Bearer synthetic-balance-key" }),
    }));
    expect(result).toMatchObject({ providerId: "deepseek", status: "available", balances: [{ currency: "USD", available: 12.5 }] });
    expect(JSON.stringify(result)).not.toContain("synthetic-balance-key");
    expect(Object.keys(api)).not.toContain("getProviderKey");
    expect(Object.keys(api)).not.toContain("decryptProviderKeys");
  });

  it("reports unsupported providers without decrypting credentials or fetching", async () => {
    const result = await (mocks.exposed.value as AgencPreloadApi).providerBalance("meta");
    expect(result).toMatchObject({ providerId: "meta", status: "unavailable", refreshSupported: false, balances: [], checkedAt: null });
    expect(mocks.getKey).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([null, undefined, 12, [], {}, "__proto__", "toString", "OPENROUTER_API_KEY", "https://example.invalid/", "deepseek\n", "DEEPSEEK"])("rejects invalid balance requests without reflecting input: %s", async (value) => {
    await expect(invoke("agenc:providerBalance", value)).rejects.toThrow("Unsupported balance provider.");
    expect(mocks.getKey).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("ignores extra arguments instead of accepting renderer-supplied endpoints or keys", async () => {
    mocks.fetch.mockResolvedValue(Response.json({ data: { limit: null, limit_remaining: null } }));
    const result = await invoke("agenc:providerBalance", "openrouter", "https://example.invalid", "attacker-key");
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("OPENROUTER_API_KEY");
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe("https://openrouter.ai/api/v1/key");
    expect(result).toMatchObject({ kind: "key_allowance", status: "unavailable", balances: [] });
  });

  it.each([["deepseek", "DEEPSEEK_BASE_URL"], ["openrouter", "OPENROUTER_BASE_URL"]] as const)(
    "does not send the saved %s key to its public balance endpoint while %s points the provider elsewhere", async (provider, variable) => {
    vi.stubEnv(variable, "http://127.0.0.1:8802/v1");
    const result = await (mocks.exposed.value as AgencPreloadApi).providerBalance(provider);
    expect(result).toMatchObject({ providerId: provider, status: "error", errorCode: "custom_endpoint", balances: [] });
    expect(JSON.stringify(result)).not.toContain("synthetic-balance-key");
    expect(mocks.getKey).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("names the saved keys an endpoint variable holds back, without reading any key", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:8802/v1");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-launch-key");
    mocks.listKeys.mockReturnValue(["OPENAI_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_BASE_URL"]);
    const result = await (mocks.exposed.value as AgencPreloadApi).withheldProviderKeys();
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("agenc:withheldProviderKeys");
    expect(result).toEqual([{ key: "OPENAI_API_KEY", providers: ["openai", "openai-compatible"], reason: "saved", variable: "OPENAI_BASE_URL" }]);
    expect(JSON.stringify(result)).not.toContain("synthetic");
    expect(mocks.getKey).not.toHaveBeenCalled(); expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("turns a secure-storage failure into fixed, secret-free UI copy", async () => {
    mocks.getKey.mockImplementation(() => { throw Error("sensitive keychain diagnostics"); });
    const result = await invoke("agenc:providerBalance", "kimi");
    expect(result).toMatchObject({ status: "error", errorCode: "secure_storage", balances: [] });
    expect(JSON.stringify(result)).not.toContain("sensitive");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each(["openai", "grok"] as const)("forwards %s authentication state via preload without accessing balance keys", async (provider) => {
    const api = mocks.exposed.value as AgencPreloadApi;
    expect(await api.providerAuthState(provider)).toEqual(state);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("agenc:providerAuthState", provider);
    expect(mocks.authState).toHaveBeenCalledExactlyOnceWith(provider);
    expect(mocks.getKey).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each(["auto", "oauth", "api-key"] as const)("forwards %s preference without session/model/daemon mutation", async (mode) => {
    const api = mocks.exposed.value as AgencPreloadApi;
    expect(await api.setProviderAuthMode("openai", mode)).toEqual(state);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("agenc:setProviderAuthMode", "openai", mode);
    expect(mocks.authMode).toHaveBeenCalledExactlyOnceWith("openai", mode);
    // The fixture has no reconnect/setModel/create/stop method: any accidental call fails.
    expect(mocks.getKey).not.toHaveBeenCalled(); expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([undefined, null, "meta", {}, "openai\n", "https://example.invalid/"])("rejects unsupported authentication providers: %s", async (value) => {
    await expect(invoke("agenc:providerAuthState", value)).rejects.toThrow("Unsupported authentication provider.");
    await expect(invoke("agenc:setProviderAuthMode", value, "oauth")).rejects.toThrow("Invalid authentication selection.");
    expect(mocks.authState).not.toHaveBeenCalled(); expect(mocks.authMode).not.toHaveBeenCalled();
  });

  it.each([undefined, null, {}, "apiKey", "chatgpt", "automatic", "oauth\n"])("rejects unsupported authentication modes: %s", async (value) => {
    await expect(invoke("agenc:setProviderAuthMode", "grok", value)).rejects.toThrow("Invalid authentication selection.");
    expect(mocks.authMode).not.toHaveBeenCalled();
  });
});
