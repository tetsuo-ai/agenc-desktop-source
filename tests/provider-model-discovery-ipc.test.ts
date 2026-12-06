import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import { CEREBRAS_API_BASE_URL } from "../src/shared/cerebrasProvider.js";
import { META_API_BASE_URL } from "../src/shared/metaProvider.js";
import { QWEN_API_BASE_URL, QWEN_TOKEN_PLAN_API_BASE_URL } from "../src/shared/qwenProvider.js";
import { ZAI_API_BASE_URL, ZAI_CODING_PLAN_API_BASE_URL } from "../src/shared/zaiProvider.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  getKey: vi.fn(),
  decryptKeys: vi.fn(),
  fetch: vi.fn(),
  openaiAuthStatus: vi.fn(),
  openaiModels: vi.fn(),
  configGet: vi.fn(),
  kimiModels: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/unused/provider-model-discovery", getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({
  getProviderKey: mocks.getKey,
  decryptProviderKeys: mocks.decryptKeys,
  listProviderKeys: () => [], setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));

import { registerIpc } from "../src/main/ipc.js";

function probe(provider = "meta", url = "https://api.meta.ai/v1", env = "MODEL_API_KEY"): Promise<unknown> {
  const handler = mocks.handlers.get("agenc:probeLocalModels");
  if (!handler) throw Error("Model discovery IPC handler missing");
  return Promise.resolve(handler({}, provider, url, env));
}

describe("provider model discovery credentials and timeout", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.kimiModels.mockReset();
    mocks.configGet.mockReset().mockResolvedValue("https://api.venice.ai/api/v1");
    mocks.getKey.mockReset(); mocks.decryptKeys.mockReset(); mocks.fetch.mockReset();
    mocks.openaiAuthStatus.mockReset(); mocks.openaiModels.mockReset();
    vi.stubGlobal("fetch", mocks.fetch);
    // No endpoint variable from the developer's shell may decide where a key goes.
    for (const name of Object.keys(process.env)) if (/_BASE_URL$|_API_BASE$/.test(name)) vi.stubEnv(name, "");
    vi.stubEnv("MODEL_API_KEY", "synthetic-launch-key");
    registerIpc({
      kimiModels: mocks.kimiModels, configGet: mocks.configGet, setPush: vi.fn(), openaiAuthStatus: mocks.openaiAuthStatus, openaiModels: mocks.openaiModels,
    } as unknown as DaemonBridge, {} as BrowserPane);
  });
  afterEach(() => {
    vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });

  it("rejects retired GitHub Models discovery before reading a Copilot token", async () => {
    expect(await probe("github", "https://models.github.ai", "GITHUB_TOKEN")).toEqual({
      ok: false, models: [], error: "Provider does not support model discovery",
    });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("discovers Venice text models through its fixed endpoint and shared credential", async () => {
    mocks.getKey.mockReturnValue("synthetic-venice-key");
    mocks.fetch.mockResolvedValue(Response.json({ object: "list", type: "text", data: [
      { id: "llama-3.2-3b", object: "model", type: "text", model_spec: { availableContextTokens: 131072 } },
      { id: "text-audio-capable", type: "text" },
      { id: "flux", type: "image" }, { id: "voice", type: "tts" },
      { id: "vector", type: "embedding" }, { id: "unknown" },
      { id: "", type: "text" }, { id: 42, type: "text" }, null,
      { id: "llama-3.2-3b", type: "text" },
    ] }));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY"))
      .toEqual({ ok: true, models: ["llama-3.2-3b", "text-audio-capable"] });
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("OPENAI_COMPATIBLE_API_KEY");
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("https://api.venice.ai/api/v1/models?type=text", expect.objectContaining({
      headers: { Authorization: "Bearer synthetic-venice-key" }, redirect: "error",
    }));
  });

  it("does not send another Custom endpoint's key to an inactive Venice preset", async () => {
    mocks.configGet.mockResolvedValue("https://example.invalid/v1");
    expect(await probe("venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY"))
      .toMatchObject({ ok: false, models: [], error: "Activate the Venice endpoint before refreshing models." });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([
    { url: "https://example.invalid/api/v1", env: "OPENAI_COMPATIBLE_API_KEY", error: "Hosted model discovery endpoint is not allowed" },
    { url: "https://api.venice.ai/api/v1", env: "OPENAI_API_KEY", error: "Hosted model discovery credential is not allowed" },
  ])("rejects a substituted Venice host or credential before reading the shared key: %j", async ({ url, env, error }) => {
    expect(await probe("venice", url, env)).toEqual({ ok: false, models: [], error });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([{ data: [] }, { data: "invalid" }])("handles empty or malformed Venice listings: %j", async listing => {
    mocks.fetch.mockResolvedValue(Response.json(listing));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY"))
      .toEqual(Array.isArray(listing.data) ? { ok: true, models: [] } : { ok: false, models: [], error: "Invalid Venice model listing" });
  });

  it.each(["failure", "non-string"])("fails closed when the Venice setting cannot be read: %s", async kind => {
    if (kind === "failure") mocks.configGet.mockRejectedValue(Error("private CLI diagnostics"));
    else mocks.configGet.mockResolvedValue(null);
    expect(await probe("venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY"))
      .toEqual({ ok: false, models: [], error: "Could not read the Custom endpoint setting." });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("excludes explicitly tool-less Venice models and keeps unspecified capabilities", async () => {
    mocks.fetch.mockResolvedValue(Response.json({ data: [
      { id: "no-tools", type: "text", model_spec: { capabilities: { supportsFunctionCalling: false } } },
      { id: "tools", type: "text", model_spec: { capabilities: { supportsFunctionCalling: true } } },
      { id: "unspecified", type: "text", model_spec: { capabilities: {} } },
      { id: "legacy", type: "text" },
    ] }));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY"))
      .toEqual({ ok: true, models: ["tools", "unspecified", "legacy"] });
  });

  it("reports Venice HTTP 401 without returning models", async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 401 }));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY"))
      .toEqual({ ok: false, models: [], error: "HTTP 401" });
  });

  it.each([Error("unexpected redirect"), { message: "unexpected redirect" }])("explains a refused Venice redirect: %j", async cause => {
    mocks.fetch.mockRejectedValue(new TypeError("fetch failed", { cause }));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY"))
      .toEqual({ ok: false, models: [], error: "Venice redirected the model listing and the request was refused." });
  });

  it("preserves other providers' redirect behavior", async () => {
    mocks.fetch.mockRejectedValue(new TypeError("fetch failed", { cause: Error("unexpected redirect") }));
    expect(await probe()).toEqual({ ok: false, models: [], error: "fetch failed" });
    expect(mocks.fetch.mock.calls[0]?.[1]).not.toHaveProperty("redirect");
  });

  it.each([{ models: ["kimi-k3"] }, { models: [] }])("delegates Kimi discovery to Core without reading a Desktop key: %j", async ({ models }) => {
    mocks.kimiModels.mockResolvedValue(models);
    mocks.getKey.mockImplementation(() => { throw Error("unused Desktop key"); });
    expect(await probe("kimi", "https://api.moonshot.ai/v1", "MOONSHOT_API_KEY"))
      .toEqual({ ok: true, models });
    expect(mocks.kimiModels).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("reads only the selected saved key and gives it precedence over the launch environment", async () => {
    mocks.getKey.mockReturnValue("synthetic-saved-key");
    mocks.fetch.mockResolvedValue(Response.json({ data: [{ id: "muse-spark-1.3" }] }));

    expect(await probe()).toEqual({ ok: true, models: ["muse-spark-1.3"] });
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("MODEL_API_KEY");
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("https://api.meta.ai/v1/models", expect.objectContaining({
      headers: { Authorization: "Bearer synthetic-saved-key" },
    }));
  });

  it("uses a launch-time key only when no saved key exists", async () => {
    mocks.getKey.mockReturnValue(undefined);
    mocks.fetch.mockResolvedValue(Response.json({ data: [] }));

    expect(await probe()).toEqual({ ok: true, models: [] });
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("https://api.meta.ai/v1/models", expect.objectContaining({
      headers: { Authorization: "Bearer synthetic-launch-key" },
    }));
  });

  it("fails closed without fetching or reflecting diagnostics when a saved key is unreadable", async () => {
    mocks.getKey.mockImplementation(() => { throw Error("sensitive storage diagnostics"); });

    expect(await probe()).toEqual({
      ok: false, models: [], error: "The saved provider key could not be read from secure storage",
    });
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("does not read a credential for unauthenticated local discovery", async () => {
    mocks.fetch.mockResolvedValue(Response.json({ data: [{ id: "local-chat" }] }));

    expect(await probe("lmstudio", "http://127.0.0.1:1234/v1", "")).toMatchObject({
      ok: true, models: ["local-chat"],
    });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch.mock.calls[0]?.[1]).not.toHaveProperty("headers");
  });

  it("keeps Core-owned OpenAI OAuth independent of an unreadable saved BYOK key", async () => {
    mocks.getKey.mockImplementation(() => { throw Error("locked unused BYOK key"); });
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: true, authMode: "chatgpt" });
    mocks.openaiModels.mockResolvedValue({ authMode: "chatgpt", models: ["gpt-5.4"] });

    expect(await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY")).toEqual({
      ok: true, models: ["gpt-5.4"],
    });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("reports unreadable OpenAI BYOK storage when Core confirms no sign-in", async () => {
    mocks.getKey.mockImplementation(() => { throw Error("sensitive storage diagnostics"); });
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: false });
    vi.stubEnv("OPENAI_API_KEY", "synthetic-launch-key");

    expect(await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY")).toEqual({
      ok: false, models: [], error: "The saved provider key could not be read from secure storage",
    });
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("OPENAI_API_KEY");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  const pointedElsewhere = (variable: string) => `Models are not listed while ${variable} points this provider to another server.`;
  const hostedListings = [
    ["venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY", "OPENAI_COMPATIBLE_BASE_URL"],
    ["venice", "https://api.venice.ai/api/v1", "OPENAI_COMPATIBLE_API_KEY", "OPENAI_BASE_URL"],
    ["anthropic", "https://api.anthropic.com/v1", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"],
    ["grok", "https://api.x.ai/v1", "XAI_API_KEY", "XAI_BASE_URL"],
    ["grok", "https://api.x.ai/v1", "XAI_API_KEY", "GROK_BASE_URL"],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta", "GEMINI_API_KEY", "GEMINI_BASE_URL"],
    ["meta", META_API_BASE_URL, "MODEL_API_KEY", "META_BASE_URL"],
    ["qwen", QWEN_API_BASE_URL, "DASHSCOPE_API_KEY", "QWEN_BASE_URL"],
    ["qwen-token-plan", QWEN_TOKEN_PLAN_API_BASE_URL, "QWEN_TOKEN_PLAN_API_KEY", "DASHSCOPE_TOKEN_PLAN_BASE_URL"],
    ["cerebras", CEREBRAS_API_BASE_URL, "CEREBRAS_API_KEY", "CEREBRAS_BASE_URL"],
    ["zai", ZAI_API_BASE_URL, "ZAI_API_KEY", "ZAI_BASE_URL"],
    ["zai-coding-plan", ZAI_CODING_PLAN_API_BASE_URL, "ZAI_CODING_PLAN_API_KEY", "ZAI_CODING_PLAN_BASE_URL"],
    ["openrouter", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY", "OPENROUTER_BASE_URL"],
    ["deepseek", "https://api.deepseek.com/v1", "DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL"],
    ["groq", "https://api.groq.com/openai/v1", "GROQ_API_KEY", "GROQ_BASE_URL"],
    ["mistral", "https://api.mistral.ai/v1", "MISTRAL_API_KEY", "MISTRAL_BASE_URL"],
    ["minimax", "https://api.minimax.io/v1", "MINIMAX_API_KEY", "MINIMAX_BASE_URL"],
    ["nvidia-nim", "https://integrate.api.nvidia.com/v1", "NVIDIA_API_KEY", "NVIDIA_BASE_URL"],
  ] as const;

  it.each(hostedListings)("keeps the launch %s key off %s: %s goes with %s", async (provider, url, key, variable) => {
    mocks.getKey.mockReturnValue(undefined);
    vi.stubEnv(key, "synthetic-endpoint-owned-key");
    vi.stubEnv(variable, "http://127.0.0.1:8801/v1");
    const result = await probe(provider, url, key);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, models: [], error: pointedElsewhere(variable) });
    expect(JSON.stringify(result)).not.toContain("synthetic-endpoint-owned-key");
  });

  it.each(hostedListings)("keeps the saved %s key off %s too: %s is held back by %s", async (provider, url, key, variable) => {
    mocks.getKey.mockReturnValue("synthetic-saved-key");
    vi.stubEnv(variable, "http://127.0.0.1:8801/v1");
    const result = await probe(provider, url, key);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, models: [], error: pointedElsewhere(variable) });
  });

  it("lets Core list OpenAI models for an endpoint it pairs itself, but never lists them from the public endpoint", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-endpoint-owned-key");
    vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:8801/v1");
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: false, effectiveMode: "api-key" });
    mocks.openaiModels.mockResolvedValue({ authMode: "api-key", models: ["gpt-6-luna"] });
    expect(await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY")).toEqual({ ok: true, models: ["gpt-6-luna"] });
    // An older Core leaves BYOK listing to Desktop, which only knows the public endpoint.
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: false });
    expect(await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY")).toEqual({
      ok: false, models: [], error: pointedElsewhere("OPENAI_BASE_URL"),
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("keeps OPENAI_API_KEY off the public OpenAI listing while the compatible base URL it belongs to is set (Codex review P1)", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-compatible-endpoint-key");
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "http://127.0.0.1:8801/v1");
    mocks.getKey.mockReturnValue(undefined);
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: false });
    const result = await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, models: [], error: "Models are not listed because OPENAI_API_KEY is not used." });
    expect(JSON.stringify(result)).not.toContain("synthetic-compatible-endpoint-key");
  });

  it("does not list models with an alias key held back from another key's base URL (Codex review P1)", async () => {
    vi.stubEnv("XAI_API_KEY", "synthetic-public-key");
    vi.stubEnv("GROK_API_KEY", "synthetic-proxy-key");
    vi.stubEnv("GROK_BASE_URL", "http://127.0.0.1:8801/v1");
    mocks.getKey.mockReturnValue(undefined);
    expect(await probe("grok", "https://api.x.ai/v1", "XAI_API_KEY")).toEqual({
      ok: false, models: [], error: "Models are not listed because XAI_API_KEY is not used.",
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("still lists fixed-endpoint providers whatever endpoint variables are set", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:8801/v1");
    vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:11435");
    mocks.kimiModels.mockResolvedValue(["kimi-k3"]);
    expect(await probe("kimi", "https://api.moonshot.ai/v1", "MOONSHOT_API_KEY")).toEqual({ ok: true, models: ["kimi-k3"] });
  });

  it("rejects a changed hosted destination before reading any key", async () => {
    expect(await probe("meta", "https://example.invalid/v1")).toMatchObject({ ok: false, models: [] });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("reports the actual six-second deadline for a stalled model listing", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    mocks.fetch.mockImplementation((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
      signal = options.signal ?? undefined;
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));

    const pending = probe();
    await vi.advanceTimersByTimeAsync(5_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({
      ok: false, models: [], error: "The server did not answer within 6 seconds.",
    });
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
