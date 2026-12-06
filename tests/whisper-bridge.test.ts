import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { WhisperBridge, parseWhisperRequest, type WhisperClient } from "../src/main/whisperBridge.js";
import { createWhisperApi, unavailableWhisperApi, WHISPER_INSTALL_PROGRESS_CHANNEL, WHISPER_LANGUAGES, WHISPER_MAX_AUDIO_BYTES } from "../src/shared/whisper.js";
import { WHISPER_CORE_UPGRADE_REQUIRED } from "../src/shared/whisperSetup.js";

function wav(samples = 16): Buffer {
  const data = Buffer.alloc(44 + samples * 2);
  data.write("RIFF", 0); data.writeUInt32LE(data.length - 8, 4); data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(16_000, 24); data.writeUInt32LE(32_000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write("data", 36); data.writeUInt32LE(samples * 2, 40); return data;
}
const input = (requestId = "voice-1") => ({ requestId, data: wav().toString("base64"), model: "base", language: "auto" });
const status = { available: true, engine: "whisper.cpp", models: [{ id: "base", installed: true, bytes: 147_951_465 }, { id: "small", installed: false, bytes: 0 }] };
const result = { text: "sample speech", model: "base", provider: "local" };
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function fixture() {
  const clients: Array<WhisperClient & { request: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }> = [];
  const connect = vi.fn(async () => { const client = { request: vi.fn(async (method: string) => method.endsWith("transcribe") ? result : status), close: vi.fn(async () => {}) }; clients.push(client); return client; });
  return { bridge: new WhisperBridge(connect), connect, clients, owner: {} };
}
afterEach(() => vi.useRealTimers());

describe("packaged Whisper engine diagnostics", () => {
  it("blocks only speech RPCs before connecting when the included engine is invalid", async () => {
    const connect = vi.fn();
    const reason = "The included Whisper engine could not be verified. Reinstall AgenC Desktop.";
    const bridge = new WhisperBridge(connect, { packaged: true, engineError: () => reason });
    expect(await bridge.status({})).toEqual({ available: false, engine: "whisper.cpp", models: [], reason });
    await expect(bridge.install({}, "base")).rejects.toThrow(reason);
    await expect(bridge.transcribe({}, input())).rejects.toThrow(reason);
    expect(connect).not.toHaveBeenCalled();
    bridge.close();
  });
  it("does not tell packaged users to install Homebrew for an existing incompatible Core", async () => {
    const client = { request: vi.fn(async () => ({ ...status, available: false,
      reason: "Install whisper.cpp on this computer, or configure AGENC_WHISPER_CLI on the host." })), close: vi.fn(async () => {}) };
    const bridge = new WhisperBridge(async () => client, { packaged: true });
    const state = await bridge.status({});
    expect(state.reason).toContain("Desktop's bundled Core");
    expect(state.reason).not.toContain("AGENC_WHISPER_CLI");
    client.request.mockRejectedValueOnce(new Error("WHISPER_ENGINE_UNAVAILABLE: private host path"));
    await expect(bridge.install({}, "base")).rejects.toThrow("Desktop's bundled Core");
    expect(client.close).toHaveBeenCalledTimes(2);
    bridge.close();
  });
});

describe("local Whisper native byte boundary", () => {
  it("accepts only canonical PCM16 mono 16k WAV, including exactly 30 seconds", () => {
    expect(parseWhisperRequest(input())).toEqual(input());
    const max = wav(480_000); expect(max.length).toBe(WHISPER_MAX_AUDIO_BYTES);
    expect(parseWhisperRequest({ ...input(), data: max.toString("base64"), language: "es", model: "small" }).model).toBe("small");
  });
  it.each([
    null, {}, { ...input(), path: "/private/audio.wav" }, { ...input(), url: "https://example.test" },
    { ...input(), model: "large" }, { ...input(), language: "invalid-language" }, { ...input(), requestId: "../voice" },
    { ...input(), requestId: "x".repeat(129) }, { ...input(), data: "data:audio/wav;base64,AAAA" },
    { ...input(), data: input().data + "\n" }, { ...input(), data: "AAAA" },
    { ...input(), data: wav(0).toString("base64") }, { ...input(), data: wav(480_001).toString("base64") },
    { ...input(), task: "translate-to-spanish" }, { ...input(), task: true },
    { ...input(), compute: "cuda:0" }, { ...input(), compute: 2 },
    { ...input(), prompt: "x".repeat(501) }, { ...input(), prompt: null },
    { ...input(), prompt: "line\nbreak" }, { ...input(), prompt: "zero\u0000byte" },
    { ...input(), prompt: "control\u007fbyte" }, { ...input(), threads: 999 },
    { ...input(), provider: "grok" }, { ...input(), args: ["--file", "/private/input"] },
  ])("rejects invalid or authority-expanding payload %# before connecting", async value => {
    const f = fixture(); await expect(f.bridge.transcribe(f.owner, value)).rejects.toThrow("WHISPER_INVALID_REQUEST"); expect(f.connect).not.toHaveBeenCalled();
  });
  it.each([0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40])("rejects a corrupt canonical WAV field at byte %s", offset => {
    const bytes = wav(); bytes[offset] = bytes[offset]! ^ 1;
    expect(() => parseWhisperRequest({ ...input(), data: bytes.toString("base64") })).toThrow("WHISPER_INVALID_REQUEST");
  });
  it("rejects noncanonical base64 pad bits", () => {
    const bytes = wav(1), encoded = bytes.toString("base64"), alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const changed = encoded.slice(0, -3) + alphabet[alphabet.indexOf(encoded.at(-3)!) + 1] + "==";
    expect(Buffer.from(changed, "base64")).toEqual(bytes);
    expect(() => parseWhisperRequest({ ...input(), data: changed })).toThrow("WHISPER_INVALID_REQUEST");
  });
  it.each(WHISPER_LANGUAGES)("accepts supported source language %s", language => {
    expect(parseWhisperRequest({ ...input(), language }).language).toBe(language);
  });
  it("bounds vocabulary hints without interpreting them as command arguments", () => {
    const prompt = "AgenC, whisper.cpp; --file=/not/a/path $(not-a-command)";
    expect(parseWhisperRequest({ ...input(), prompt: `  ${prompt}  ` }).prompt).toBe(prompt);
    expect(parseWhisperRequest({ ...input(), prompt: "文".repeat(500) }).prompt).toHaveLength(500);
    expect(parseWhisperRequest({ ...input(), prompt: "  " }).prompt).toBe("");
  });
});

describe("isolated Whisper connections", () => {
  it("preserves the explicit options capability without inventing it for older Core", async () => {
    const request = vi.fn().mockResolvedValue(status);
    const bridge = new WhisperBridge(async () => ({ request, close: async () => {} }));
    expect((await bridge.status({})).optionsVersion).toBeUndefined();
    request.mockResolvedValue({ ...status, optionsVersion: 1 });
    expect((await bridge.status({})).optionsVersion).toBe(1);
    expect((await bridge.install({}, "base")).optionsVersion).toBe(1);
    request.mockResolvedValue({ ...status, optionsVersion: 2 });
    expect(await bridge.status({})).toMatchObject({ available: false, models: [] });
  });
  it("forwards transcription options only to the local Whisper request", async () => {
    const f = fixture();
    await f.bridge.transcribe(f.owner, { ...input(), language: "fr", task: "translate", compute: "cpu", prompt: "  AgenC, PostgreSQL  " });
    expect(f.clients[0]!.request).toHaveBeenCalledExactlyOnceWith("audio.whisper.transcribe", {
      audio: { data: input().data, mimeType: "audio/wav" }, model: "base", language: "fr",
      task: "translate", compute: "cpu", prompt: "AgenC, PostgreSQL",
    });
    expect(f.clients[0]!.close).toHaveBeenCalledOnce();
  });
  it("passes only the closed local RPC contract and closes every connection", async () => {
    const f = fixture(); expect(await f.bridge.status(f.owner)).toEqual(status);
    expect(await f.bridge.install(f.owner, "small")).toEqual(status);
    expect(await f.bridge.transcribe(f.owner, input())).toEqual(result);
    expect(f.connect.mock.calls).toEqual([[10_000], [630_000], [120_000]]);
    expect(f.clients.map(client => client.request.mock.calls)).toEqual([
      [["audio.whisper.status", {}]], [["audio.whisper.install", { model: "small" }]],
      [["audio.whisper.transcribe", { audio: { data: input().data, mimeType: "audio/wav" }, model: "base", language: "auto" }]],
    ]);
    for (const client of f.clients) expect(client.close).toHaveBeenCalledOnce();
  });
  it("retains silence as empty text without inventing a transcript", async () => {
    const client = { request: vi.fn(async () => ({ ...result, text: "" })), close: vi.fn(async () => {}) };
    expect(await new WhisperBridge(async () => client).transcribe({}, input())).toMatchObject({ text: "" });
  });
  it.each(["WHISPER_ENGINE_UNAVAILABLE", "WHISPER_MODEL_UNAVAILABLE", "WHISPER_BUSY", "WHISPER_INVALID_ARGUMENT", "WHISPER_STORAGE_UNSAFE", "WHISPER_MODEL_INTEGRITY", "WHISPER_DOWNLOAD_FAILED", "WHISPER_TIMEOUT", "WHISPER_OUTPUT_LIMIT", "WHISPER_ENGINE_FAILED", "REQUEST_CANCELLED"])("preserves only sanitized stable Core code %s", async code => {
    const error = Object.assign(new Error("/private/fixture-secret with engine stderr"), { data: { code } });
    const bridge = new WhisperBridge(async () => ({ request: async () => { throw error; }, close: async () => {} }));
    const failure = await bridge.transcribe({}, input()).catch(value => value as Error);
    expect(failure.message).toContain(code === "REQUEST_CANCELLED" ? "WHISPER_CANCELLED" : code); expect(failure.message).not.toMatch(/fixture-secret|stderr/u);
  });
  it("keeps the known missing-engine setup message and rejects private model labels", async () => {
    const reason = "Install whisper.cpp on this computer, or configure AGENC_WHISPER_CLI on the host.";
    const request = vi.fn().mockResolvedValue({ ...status, available: false, reason }), bridge = new WhisperBridge(async () => ({ request, close: async () => {} }));
    expect((await bridge.status({})).reason).toBe(reason);
    request.mockResolvedValue({ ...result, model: "/private/fixture-secret" });
    await expect(bridge.transcribe({}, input())).rejects.toThrow("WHISPER_FAILED");
  });
  it("reports a missing Whisper RPC as a runtime upgrade without leaking diagnostics", async () => {
    const request = vi.fn().mockRejectedValue(Object.assign(new Error("unknown daemon method: /private/fixture-secret"), { code: -32601 }));
    const bridge = new WhisperBridge(async () => ({ request, close: async () => {} }));
    expect(await bridge.status({})).toEqual({ available: false, models: [], engine: "whisper.cpp", reason: WHISPER_CORE_UPGRADE_REQUIRED });
  });
  it("returns honest unavailable status on an older Core and hides unknown host diagnostics", async () => {
    const client = { request: vi.fn().mockRejectedValue(new Error("Method not found: /private/fixture-secret")), close: vi.fn(async () => {}) };
    const bridge = new WhisperBridge(async () => client);
    expect(await bridge.status({})).toMatchObject({ available: false, models: [], engine: "whisper.cpp" });
    await expect(bridge.transcribe({}, input())).rejects.toThrow("WHISPER_FAILED");
    client.request.mockResolvedValue({ ...status, available: false, reason: "/private/fixture-secret" });
    expect(JSON.stringify(await bridge.status({}))).not.toContain("fixture-secret");
    client.request.mockResolvedValue({ ...result, provider: "openai" });
    await expect(bridge.transcribe({}, input())).rejects.toThrow("WHISPER_FAILED");
  });
  it("keeps status/install independent while a transcription is busy, never queues a second voice request", async () => {
    const voice = deferred<unknown>(), clients: WhisperClient[] = [];
    const bridge = new WhisperBridge(async () => { const client = { request: vi.fn(async (method: string) => method.endsWith("transcribe") ? voice.promise : status), close: vi.fn(async () => {}) }; clients.push(client); return client; });
    const owner = {}, pending = bridge.transcribe(owner, input());
    await expect(bridge.transcribe(owner, input("voice-2"))).rejects.toThrow("WHISPER_BUSY");
    expect(await bridge.status(owner)).toEqual(status); expect(await bridge.install(owner, "base")).toEqual(status);
    expect(clients).toHaveLength(3); voice.resolve(result); await pending;
  });
  it("cancels only the same owner's exact active request, including a late result", async () => {
    const pending = deferred<unknown>(), close = vi.fn(async () => {});
    const bridge = new WhisperBridge(async () => ({ request: () => pending.promise, close }));
    const owner = {}, other = {}, request = bridge.transcribe(owner, input());
    await Promise.resolve();
    expect(bridge.cancel(other, "voice-1")).toEqual({ cancelled: false });
    expect(bridge.cancel(owner, "different")).toEqual({ cancelled: false }); expect(close).not.toHaveBeenCalled();
    expect(bridge.cancel(owner, "voice-1")).toEqual({ cancelled: true });
    expect(bridge.cancel(owner, "voice-1")).toEqual({ cancelled: false });
    pending.resolve(result); await expect(request).rejects.toThrow("WHISPER_CANCELLED"); expect(close).toHaveBeenCalled();
  });
  it("does not dispatch audio when cancelled during connection setup", async () => {
    const connection = deferred<WhisperClient>(), request = vi.fn(), close = vi.fn(async () => {});
    const bridge = new WhisperBridge(() => connection.promise), owner = {};
    const pending = bridge.transcribe(owner, input()); bridge.cancel(owner, "voice-1");
    await expect(pending).rejects.toThrow("WHISPER_CANCELLED");
    connection.resolve({ request, close }); await Promise.resolve(); await Promise.resolve();
    expect(request).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
  });
  it("keeps cancelled unresolved connects within the global bound", async () => {
    const connection = deferred<WhisperClient>(), connect = vi.fn(() => connection.promise), bridge = new WhisperBridge(connect), owner = {};
    for (let index = 0; index < 8; index += 1) { const pending = bridge.transcribe(owner, input()); bridge.cancel(owner, "voice-1"); await expect(pending).rejects.toThrow("WHISPER_CANCELLED"); }
    await expect(bridge.transcribe(owner, input())).rejects.toThrow("WHISPER_BUSY"); expect(connect).toHaveBeenCalledTimes(8);
    connection.reject(new Error("fixture closed"));
  });
  it("releases all owner's lanes without touching other owners and fences late cleanup", async () => {
    const f = fixture(), old = deferred<unknown>(); f.connect.mockImplementationOnce(async () => ({ request: vi.fn(() => old.promise), close: vi.fn(async () => {}) }));
    const pending = f.bridge.transcribe(f.owner, input()); await Promise.resolve(); f.bridge.releaseOwner(f.owner);
    await expect(pending).rejects.toThrow("WHISPER_CANCELLED");
    const next = f.bridge.transcribe(f.owner, input("voice-2")); old.resolve(result); expect(await next).toEqual(result);
    expect(await f.bridge.status({})).toEqual(status); f.bridge.close();
    await expect(f.bridge.install({}, "base")).rejects.toThrow("WHISPER_UNAVAILABLE");
  });
  it("times out and closes without replaying audio", async () => {
    vi.useFakeTimers(); const pending = deferred<unknown>(), close = vi.fn(async () => {}), request = vi.fn(() => pending.promise);
    const bridge = new WhisperBridge(async () => ({ request, close }));
    const assertion = expect(bridge.transcribe({}, input())).rejects.toThrow("WHISPER_TIMEOUT");
    await vi.advanceTimersByTimeAsync(120_000); await assertion; expect(request).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalled(); pending.resolve(result);
  });
  it("keeps status at its unchanged 10 s timeout, folded into the unavailable reason", async () => {
    vi.useFakeTimers(); const pending = deferred<unknown>(), close = vi.fn(async () => {}), request = vi.fn(() => pending.promise), connect = vi.fn(async () => ({ request, close }));
    const bridge = new WhisperBridge(connect);
    const result = bridge.status({});
    await vi.advanceTimersByTimeAsync(9_999); expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const resolved = await result;
    expect(resolved).toMatchObject({ available: false, engine: "whisper.cpp", models: [] });
    expect(resolved.reason).toContain("WHISPER_UNAVAILABLE");
    expect(connect).toHaveBeenCalledExactlyOnceWith(10_000); expect(close).toHaveBeenCalled(); pending.resolve(status);
  });
  it("never accepts arbitrary install models", async () => { const f = fixture(); await expect(f.bridge.install({}, "../../model")).rejects.toThrow("WHISPER_INVALID_REQUEST"); expect(f.connect).not.toHaveBeenCalled(); });
  it("uses only dedicated autostart-disabled clients and no Desktop audio filesystem/subprocess", () => {
    const source = readFileSync(new URL("../src/main/daemon.ts", import.meta.url), "utf8");
    const block = source.slice(source.indexOf("readonly whisper ="), source.indexOf("#telegramStartedHere"));
    expect(block).toContain("autostart: false"); expect(block).toContain("clientName: \"agenc-desktop-local-whisper\""); expect(block).not.toContain("#requireClient");
    const bridge = readFileSync(new URL("../src/main/whisperBridge.ts", import.meta.url), "utf8");
    expect(bridge).not.toMatch(/node:(fs|child_process)|fetch\(|writeFile|execFile|spawn\(/u);
  });
});

describe("model install progress", () => {
  function progressFixture() {
    const pending = deferred<unknown>();
    const client = { request: vi.fn(() => pending.promise), close: vi.fn(async () => {}) };
    const connect = vi.fn(async () => client);
    let report: ((receivedBytes: number) => void) | undefined;
    const stop = vi.fn();
    const watchInstall = vi.fn((onBytes: (receivedBytes: number) => void) => { report = onBytes; return stop; });
    const bridge = new WhisperBridge(connect, { watchInstall });
    return { pending, client, connect, watchInstall, stop, bridge, report: (bytes: number) => report?.(bytes) };
  }
  it("watches Core's download from before the request and reports only a byte count", async () => {
    const f = progressFixture(), progress = vi.fn();
    const install = f.bridge.install({}, "base", progress);
    expect(f.watchInstall).toHaveBeenCalledOnce();
    expect(f.watchInstall.mock.invocationCallOrder[0]).toBeLessThan(f.connect.mock.invocationCallOrder[0]!);
    f.report(1_234);
    f.report(-1); f.report(Number.NaN); f.report(1.5);
    expect(progress.mock.calls).toEqual([[1_234]]);
    expect(f.stop).not.toHaveBeenCalled();
    f.pending.resolve(status);
    await install;
    expect(f.stop).toHaveBeenCalledOnce();
    f.report(9_999);
    expect(progress).toHaveBeenCalledTimes(1);
  });
  it("stops watching when the install fails", async () => {
    const f = progressFixture(), progress = vi.fn();
    const install = f.bridge.install({}, "base", progress);
    f.pending.reject(Object.assign(new Error("private"), { data: { code: "WHISPER_DOWNLOAD_FAILED" } }));
    await expect(install).rejects.toThrow("WHISPER_DOWNLOAD_FAILED");
    expect(f.stop).toHaveBeenCalledOnce();
  });
  it("watches installs even without a progress listener, but only for a model it will install", async () => {
    const f = progressFixture();
    await expect(f.bridge.install({}, "../model", vi.fn())).rejects.toThrow("WHISPER_INVALID_REQUEST");
    expect(f.watchInstall).not.toHaveBeenCalled();
    // No onProgress: the internal idle-reset watch still starts, so a quiet
    // caller still gets the extended-by-progress deadline below.
    const quiet = f.bridge.install({}, "base");
    f.pending.resolve(status);
    await quiet;
    expect(f.watchInstall).toHaveBeenCalledOnce();
    expect(f.stop).toHaveBeenCalledOnce();
    const heard = f.bridge.install({}, "base", vi.fn());
    await heard;
    expect(f.watchInstall).toHaveBeenCalledTimes(2);
    expect(f.stop).toHaveBeenCalledTimes(2);
  });
  it("stops watching the moment its window is released, even if the connection never closes", async () => {
    const request = vi.fn(() => new Promise<never>(() => {}));
    const close = vi.fn(() => new Promise<void>(() => {}));
    const stop = vi.fn();
    let report: ((receivedBytes: number) => void) | undefined;
    const bridge = new WhisperBridge(async () => ({ request, close }), { watchInstall: onBytes => { report = onBytes; return stop; } });
    const owner = {}, progress = vi.fn();
    void bridge.install(owner, "base", progress).catch(() => {});
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    report?.(64);
    bridge.releaseOwner(owner);
    expect(stop).toHaveBeenCalledOnce();
    report?.(128);
    expect(progress.mock.calls).toEqual([[64]]);
  });
  it("stops watching when the install times out, even if the connection never closes", async () => {
    vi.useFakeTimers();
    const request = vi.fn(() => new Promise<never>(() => {}));
    const close = vi.fn(() => new Promise<void>(() => {}));
    const stop = vi.fn();
    const bridge = new WhisperBridge(async () => ({ request, close }), { watchInstall: () => stop });
    void bridge.install({}, "base", vi.fn()).catch(() => {});
    await vi.advanceTimersByTimeAsync(629_999);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledOnce();
  });
  it("still fails at the original 630 s limit, with the install message, when the watcher never reports", async () => {
    vi.useFakeTimers();
    const f = progressFixture();
    const install = f.bridge.install({}, "base", vi.fn());
    const assertion = expect(install).rejects.toThrow("WHISPER_INSTALL_TIMEOUT: The Whisper model download stalled. Check your connection and try again.");
    await vi.advanceTimersByTimeAsync(629_999);
    expect(f.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(f.client.close).toHaveBeenCalled();
    expect(f.stop).toHaveBeenCalledOnce();
  });
  it("keeps a slow but steadily progressing install alive past the original 630 s limit", async () => {
    vi.useFakeTimers();
    const f = progressFixture();
    const install = f.bridge.install({}, "base", vi.fn());
    // Every 100s is well under the new 120s idle limit, so this never lets the
    // deadline lapse even though the total run time passes the old 630s cutoff.
    for (let tick = 1; tick <= 8; tick += 1) { await vi.advanceTimersByTimeAsync(100_000); f.report(tick * 1_000); }
    f.pending.resolve(status);
    await expect(install).resolves.toEqual(status);
    expect(f.connect).toHaveBeenCalledTimes(1);
    expect(f.stop).toHaveBeenCalledOnce();
  });
  it("fails with its own message after 120 s of no progress following a report", async () => {
    vi.useFakeTimers();
    const f = progressFixture();
    const install = f.bridge.install({}, "base", vi.fn());
    await vi.advanceTimersByTimeAsync(600_000);
    f.report(1_000);
    const assertion = expect(install).rejects.toThrow("WHISPER_INSTALL_TIMEOUT: The Whisper model download stalled. Check your connection and try again.");
    await vi.advanceTimersByTimeAsync(119_999);
    expect(f.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(f.client.close).toHaveBeenCalled();
    expect(f.stop).toHaveBeenCalledOnce();
  });
  it("stops a runaway install at the 6 h ceiling despite continuous progress", async () => {
    vi.useFakeTimers();
    const f = progressFixture();
    const install = f.bridge.install({}, "base", vi.fn());
    const assertion = expect(install).rejects.toThrow("WHISPER_INSTALL_TIMEOUT: The Whisper model download stalled. Check your connection and try again.");
    // Report every 100s, under the 120s idle limit, all the way to just short
    // of the ceiling: an idle deadline alone would never end this install, so
    // only the ceiling can be what stops it below.
    for (let elapsed = 100_000; elapsed <= 21_500_000; elapsed += 100_000) { await vi.advanceTimersByTimeAsync(100_000); f.report(elapsed); }
    await vi.advanceTimersByTimeAsync(99_999);
    expect(f.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(f.client.close).toHaveBeenCalled();
    expect(f.stop).toHaveBeenCalledOnce();
  });
  it("extends the deadline from Core's own progress even when the caller passes no listener", async () => {
    vi.useFakeTimers();
    const f = progressFixture();
    const install = f.bridge.install({}, "base");
    expect(f.watchInstall).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(600_000);
    f.report(1_000);
    // Past the old 630s cutoff, but within 120s of the report just made.
    await vi.advanceTimersByTimeAsync(100_000);
    f.pending.resolve(status);
    await expect(install).resolves.toEqual(status);
  });
  it("still installs when the watcher cannot start or its listener throws", async () => {
    const client = { request: vi.fn(async () => status), close: vi.fn(async () => {}) };
    const failing = vi.fn(() => { throw new Error("EACCES"); });
    await expect(new WhisperBridge(async () => client, { watchInstall: failing }).install({}, "base", vi.fn()))
      .resolves.toMatchObject({ available: true });
    expect(failing).toHaveBeenCalledOnce();
    const pending = deferred<unknown>();
    let report: ((receivedBytes: number) => void) | undefined;
    const bridge = new WhisperBridge(async () => ({ request: vi.fn(() => pending.promise), close: vi.fn(async () => {}) }),
      { watchInstall: onBytes => { report = onBytes; return () => {}; } });
    const listener = vi.fn(() => { throw new Error("window closed"); });
    const install = bridge.install({}, "base", listener);
    expect(() => report?.(10)).not.toThrow();
    expect(listener).toHaveBeenCalledOnce();
    pending.resolve(status);
    await expect(install).resolves.toMatchObject({ available: true });
  });
});

it("exposes exact preload channels and explicit unavailable browser namespace", async () => {
  const invoke = vi.fn(async () => undefined), api = createWhisperApi(invoke);
  await api.status(); await api.install("base"); await api.transcribe(input() as Parameters<typeof api.transcribe>[0]); await api.cancel("voice-1");
  expect(invoke.mock.calls.map(call => call[0])).toEqual(["agenc:whisper:status", "agenc:whisper:install", "agenc:whisper:transcribe", "agenc:whisper:cancel"]);
  // Progress arrives on one channel as a bare byte count; nothing else reaches the listener.
  let deliver: ((payload: unknown) => void) | undefined;
  const release = vi.fn();
  const subscribe = vi.fn((_channel: string, listener: (payload: unknown) => void) => { deliver = listener; return release; });
  const progress = vi.fn(), unsubscribe = createWhisperApi(invoke, subscribe).onInstallProgress(progress);
  expect(subscribe).toHaveBeenCalledWith(WHISPER_INSTALL_PROGRESS_CHANNEL, expect.any(Function));
  expect(WHISPER_INSTALL_PROGRESS_CHANNEL).toBe("agenc:whisper:installProgress");
  for (const payload of [null, "12", -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, { receivedBytes: 42 },
    { model: "base", receivedBytes: 42 }, [42]]) deliver!(payload);
  deliver!(42);
  expect(progress.mock.calls).toEqual([[42]]);
  unsubscribe(); expect(release).toHaveBeenCalledOnce();
  expect(() => api.onInstallProgress(progress)()).not.toThrow();
  const unavailable = unavailableWhisperApi("Only on your computer.");
  expect(() => unavailable.onInstallProgress(progress)()).not.toThrow();
  expect(await unavailable.status()).toMatchObject({ available: false });
  await expect(unavailable.install("base")).rejects.toThrow("Only on your computer"); await expect(unavailable.transcribe(input() as Parameters<typeof api.transcribe>[0])).rejects.toThrow("Only on your computer");
  expect(await unavailable.cancel("voice-1")).toEqual({ cancelled: false });
});

