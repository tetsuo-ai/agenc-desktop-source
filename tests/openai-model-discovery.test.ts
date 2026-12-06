import { describe, expect, it, vi } from "vitest";

import {
  CredentialScopedSingleFlight,
  discoverOpenAiModels,
  openAiAuthModeFromCore,
  parseOpenAiAuthStatus,
  parseOpenAiModels,
  safeOpenAiError,
  type OpenAiCoreBridge,
} from "../src/main/openai-model-discovery.js";

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function coreBridge(
  overrides: Partial<OpenAiCoreBridge> = {},
): OpenAiCoreBridge {
  return {
    openaiAuthStatus: vi.fn(async () => ({ signedIn: false })),
    openaiModels: vi.fn(async () => ({ models: [], authMode: "apiKey" as const })),
    ...overrides,
  };
}

describe("OpenAI model discovery boundary", () => {
  it("uses Core's explicit API selection rather than stored OAuth status", async () => {
    const status = parseOpenAiAuthStatus(JSON.stringify({ ok: true, signedIn: true, authMode: "chatgpt", authSelection: { version: 1, preference: "api-key", effectiveMode: "api-key" } }));
    expect(status).toMatchObject({ authMode: "chatgpt", effectiveMode: "apiKey" });
    const core = coreBridge({ openaiAuthStatus: vi.fn(async () => status), openaiModels: vi.fn(async () => ({ models: ["gpt-5.4"], authMode: "apiKey" })) });
    const listByokModels = vi.fn();
    await expect(discoverOpenAiModels({ core, apiKey: "key", listByokModels })).resolves.toEqual({ ok: true, models: ["gpt-5.4"] });
    await expect(openAiAuthModeFromCore(core)).resolves.toBe("apiKey");
    expect(listByokModels).not.toHaveBeenCalled();
  });

  it("fails closed when explicit auth is unavailable or discovery returns another billing mode", async () => {
    const listByokModels = vi.fn();
    const missing = coreBridge({ openaiAuthStatus: vi.fn(async () => ({ signedIn: true, effectiveMode: null })) });
    expect((await discoverOpenAiModels({ core: missing, apiKey: "paid-key", listByokModels })).ok).toBe(false);
    expect(missing.openaiModels).not.toHaveBeenCalled();
    const mismatch = coreBridge({ openaiAuthStatus: vi.fn(async () => ({ signedIn: true, effectiveMode: "apiKey" })), openaiModels: vi.fn(async () => ({ models: ["wrong-billing"], authMode: "chatgpt" })) });
    expect((await discoverOpenAiModels({ core: mismatch, apiKey: "paid-key", listByokModels })).ok).toBe(false);
    expect(listByokModels).not.toHaveBeenCalled();
  });

  it("does not reuse or clear a flight from an older credential generation", async () => {
    const flights = new CredentialScopedSingleFlight<string>();
    const oldRequest = deferred<string>();
    const newRequest = deferred<string>();
    const oldWork = vi.fn(() => oldRequest.promise);
    const newWork = vi.fn(() => newRequest.promise);

    const oldResult = flights.run(oldWork);
    expect(flights.run(oldWork)).toBe(oldResult);
    expect(oldWork).toHaveBeenCalledOnce();

    flights.invalidate();
    const newResult = flights.run(newWork);
    expect(newResult).not.toBe(oldResult);
    expect(newWork).toHaveBeenCalledOnce();

    oldRequest.resolve("old");
    await expect(oldResult).resolves.toBe("old");
    expect(flights.run(newWork)).toBe(newResult);
    expect(newWork).toHaveBeenCalledOnce();

    newRequest.resolve("new");
    await expect(newResult).resolves.toBe("new");
  });

  it("delegates a Core-owned OAuth sign-in even with no Desktop key or credential file", async () => {
    const openaiModels = vi.fn(async () => ({
      models: ["gpt-5.2-codex", "text-embedding-3-large", "gpt-5.3-codex"],
      authMode: "chatgpt" as const,
    }));
    const listByokModels = vi.fn(async () => ["must-not-be-used"]);
    const result = await discoverOpenAiModels({
      core: coreBridge({
        openaiAuthStatus: vi.fn(async () => ({
          signedIn: true,
          authMode: "chatgpt" as const,
        })),
        openaiModels,
      }),
      apiKey: null,
      listByokModels,
    });

    expect(result).toEqual({
      ok: true,
      models: ["gpt-5.2-codex", "gpt-5.3-codex"],
    });
    expect(openaiModels).toHaveBeenCalledOnce();
    expect(listByokModels).not.toHaveBeenCalled();
  });

  it("uses Desktop BYOK only when Core reports no sign-in", async () => {
    const openaiModels = vi.fn(async () => ({
      models: ["must-not-be-used"],
      authMode: "chatgpt" as const,
    }));
    const listByokModels = vi.fn(async () => ["gpt-4.1"]);
    const result = await discoverOpenAiModels({
      core: coreBridge({ openaiModels }),
      apiKey: "desktop-api-key",
      listByokModels,
    });

    expect(result).toEqual({ ok: true, models: ["gpt-4.1"] });
    expect(openaiModels).not.toHaveBeenCalled();
    expect(listByokModels).toHaveBeenCalledOnce();
  });

  it("does not make an unauthenticated models request", async () => {
    const listByokModels = vi.fn(async () => ["must-not-be-used"]);
    const result = await discoverOpenAiModels({
      core: coreBridge(),
      apiKey: null,
      listByokModels,
    });

    expect(result).toEqual({
      ok: false,
      models: [],
      error:
        "Add an OpenAI API key before refreshing models.",
    });
    expect(listByokModels).not.toHaveBeenCalled();
  });

  it("gets authMode from Core rather than Desktop storage", async () => {
    const core = coreBridge({
      openaiAuthStatus: vi.fn(async () => ({
        signedIn: true,
        authMode: "chatgpt" as const,
      })),
    });

    await expect(openAiAuthModeFromCore(core)).resolves.toBe("chatgpt");
    expect(core.openaiAuthStatus).toHaveBeenCalledOnce();
  });

  it("does not turn an unknown Core auth state into signed-out mode", async () => {
    const core = coreBridge({
      openaiAuthStatus: vi.fn(async () => {
        throw new Error("Core status unavailable");
      }),
    });

    await expect(openAiAuthModeFromCore(core)).rejects.toThrow(
      "Core status unavailable",
    );
  });

  it("keeps an old Core sign-in capability unknown instead of treating it as signed out", async () => {
    const core = coreBridge({
      openaiAuthStatus: vi.fn(async () => ({ signedIn: true })),
    });

    await expect(openAiAuthModeFromCore(core)).rejects.toThrow(
      /update AgenC Core/i,
    );
  });

  it("keeps Core's useful error while redacting credential shapes", async () => {
    const listByokModels = vi.fn(async () => ["must-not-be-used"]);
    const result = await discoverOpenAiModels({
      core: coreBridge({
        openaiAuthStatus: vi.fn(async () => ({
          signedIn: true,
          authMode: "chatgpt" as const,
        })),
        openaiModels: vi.fn(async () => {
          throw new Error(
            "OpenAI rejected Bearer oauth-secret-value for sk-secret12345678",
          );
        }),
      }),
      apiKey: null,
      listByokModels,
    });

    expect(result).toEqual({
      ok: false,
      models: [],
      error: "OpenAI rejected Bearer [redacted] for [redacted]",
    });
    expect(listByokModels).not.toHaveBeenCalled();
  });

  it("does not invoke openai-models on a Core without the authMode capability", async () => {
    const openaiModels = vi.fn(async () => ({
      models: ["must-not-be-used"],
      authMode: "chatgpt" as const,
    }));
    const result = await discoverOpenAiModels({
      core: coreBridge({
        openaiAuthStatus: vi.fn(async () => ({
          signedIn: true,
          // Older status responses legitimately omit authMode.
        })),
        openaiModels,
      }),
      apiKey: "ignored-while-signed-in",
      listByokModels: vi.fn(async () => ["must-not-be-used"]),
    });

    expect(result).toEqual({
      ok: false,
      models: [],
      error:
        "This AgenC Core does not support OpenAI model discovery yet. Update AgenC Core and try again.",
    });
    expect(openaiModels).not.toHaveBeenCalled();
  });

  it("fails closed when Core auth status is unavailable, even with BYOK", async () => {
    const listByokModels = vi.fn(async () => ["must-not-be-used"]);
    const result = await discoverOpenAiModels({
      core: coreBridge({
        openaiAuthStatus: vi.fn(async () => {
          throw new Error("AgenC Core auth status is unavailable");
        }),
      }),
      apiKey: "desktop-api-key",
      listByokModels,
    });

    expect(result).toEqual({
      ok: false,
      models: [],
      error: "AgenC Core auth status is unavailable",
    });
    expect(listByokModels).not.toHaveBeenCalled();
  });
});

describe("OpenAI Core JSON contracts", () => {
  it("parses progress followed by auth and model verdicts", () => {
    expect(
      parseOpenAiAuthStatus(
        'starting\n{"ok":true,"signedIn":true,"account":"account","authMode":"apiKey"}\n',
      ),
    ).toEqual({ signedIn: true, account: "account", authMode: "apiKey" });
    expect(
      parseOpenAiModels(
        '{"ok":true,"models":[" gpt-4.1 ","gpt-4.1",""],"authMode":"apiKey"}',
      ),
    ).toEqual({ models: ["gpt-4.1"], authMode: "apiKey" });
  });

  it("rejects malformed successful responses instead of changing auth path", () => {
    expect(() =>
      parseOpenAiAuthStatus('{"ok":true,"signedIn":"yes"}'),
    ).toThrow(/invalid OpenAI auth response/i);
    expect(() =>
      parseOpenAiModels('{"ok":true,"models":[],"authMode":"other"}'),
    ).toThrow(/invalid OpenAI models response/i);
  });

  it("recognizes old-Core errors without exposing the raw command response", () => {
    expect(safeOpenAiError("unrecognized subcommand 'openai-models'")).toMatch(
      /update AgenC Core/i,
    );
  });
});
