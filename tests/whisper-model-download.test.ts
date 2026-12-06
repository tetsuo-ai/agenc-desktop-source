import { afterEach, describe, expect, it, vi } from "vitest";
import { WhisperController, type WhisperCaptureOptions } from "../src/renderer/src/whisperController.js";
import {
  WHISPER_DOWNLOAD_STALL_MS,
  formatWhisperDownload,
  formatWhisperSize,
  whisperDownloadFraction,
  whisperDownloadPhrase,
  whisperModelBytes,
  whisperModelInstalled,
} from "../src/renderer/src/whisperDownload.js";
import type { WhisperStatus } from "../src/shared/whisper.js";

// Core's published sizes (runtime/src/audio/whisper.ts).
const BASE_BYTES = 147_951_465;
const SMALL_BYTES = 487_601_967;
const MIB = 1024 * 1024;
const config = { model: "base", language: "auto", task: "transcribe", compute: "auto", prompt: "",
  silenceDelay: 1200, sensitivity: "normal", intensity: "balanced", pauseOnSilence: true, waveStyle: "aurora", showPanel: true } as const;
const status = (installed = false, bytes = BASE_BYTES): WhisperStatus => ({ available: true, engine: "whisper.cpp",
  models: [{ id: "base", installed, bytes }, { id: "small", installed: false, bytes: SMALL_BYTES }] });

/** A local engine whose install answers when the test says, and reports bytes on the side. */
function fakeCore(statusBytes = BASE_BYTES) {
  let installed = false;
  let listener: ((receivedBytes: number) => void) | null = null;
  let settle: { resolve: () => void; reject: (error: Error) => void } | null = null;
  const api = {
    status: vi.fn(async () => status(installed, statusBytes)),
    install: vi.fn(() => new Promise<WhisperStatus>((resolve, reject) => {
      settle = { resolve: () => { installed = true; resolve(status(true, statusBytes)); }, reject };
    })),
    onInstallProgress: vi.fn((next: (receivedBytes: number) => void) => {
      listener = next;
      return () => { if (listener === next) listener = null; };
    }),
    transcribe: vi.fn(async () => ({ text: "hello", model: "base", provider: "local" as const })),
    cancel: vi.fn(async () => ({ cancelled: true })),
  };
  const capture = vi.fn(async (_options: WhisperCaptureOptions) => ({ stop: vi.fn(async () => {}) }));
  const controller = new WhisperController({ api: () => api, capture, requestId: () => "request" }, config);
  controller.setTarget({ key: "chat-a", send: () => true });
  return {
    api, capture, controller,
    emit: (receivedBytes: number) => listener?.(receivedBytes),
    listening: () => listener !== null,
    finish: () => settle?.resolve(),
    fail: () => settle?.reject(new Error("Error invoking remote method 'agenc:whisper:install': Error: WHISPER_DOWNLOAD_FAILED: The Whisper model download failed. Check your connection and try again.")),
  };
}
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

afterEach(() => { vi.useRealTimers(); });

describe("voice without the speech model", () => {
  it("does not listen, does not raise an error, and says the model is missing", async () => {
    const core = fakeCore();
    await core.controller.start();
    expect(core.capture).not.toHaveBeenCalled();
    expect(core.api.install).not.toHaveBeenCalled();
    expect(core.controller.snapshot()).toMatchObject({
      enabled: false, starting: false, phase: "paused", error: null, modelNotice: "missing",
    });
  });

  it("answers before a chat is made for it: missing, ready, or why the engine cannot run", async () => {
    const core = fakeCore();
    await expect(core.controller.modelReady()).resolves.toBe(false);
    expect(core.controller.snapshot()).toMatchObject({ modelNotice: "missing", error: null });
    expect(core.api.install).not.toHaveBeenCalled();

    const ready = fakeCore();
    ready.api.status.mockResolvedValue(status(true));
    await expect(ready.controller.modelReady()).resolves.toBe(true);
    expect(ready.controller.snapshot().modelNotice).toBeNull();

    const old = fakeCore();
    old.api.status.mockResolvedValue({ available: false, reason: "Update Core", engine: "whisper.cpp", models: [] });
    await expect(old.controller.modelReady()).resolves.toBe(false);
    expect(old.controller.snapshot()).toMatchObject({ modelNotice: null, error: "Update Core" });
  });

  it("downloads only on request, then says the model is ready and still leaves the microphone off", async () => {
    const core = fakeCore();
    await core.controller.start();
    const done = core.controller.install();
    expect(core.api.install).toHaveBeenCalledExactlyOnceWith("base");
    core.finish();
    await done;
    expect(core.controller.snapshot()).toMatchObject({ modelNotice: "ready", installing: false, download: null, enabled: false });
    expect(core.capture).not.toHaveBeenCalled();
    // The person presses the microphone: now it listens, and the note goes.
    await core.controller.start();
    expect(core.capture).toHaveBeenCalledOnce();
    expect(core.controller.snapshot()).toMatchObject({ enabled: true, phase: "listening", modelNotice: null });
  });

  it("raises no ready note for a download started from Settings", async () => {
    const core = fakeCore();
    const done = core.controller.install();
    core.finish();
    await done;
    expect(core.controller.snapshot().modelNotice).toBeNull();
  });

  it("drops the note when another model is chosen", async () => {
    const core = fakeCore();
    await core.controller.start();
    core.controller.configure({ ...config, language: "es" });
    expect(core.controller.snapshot().modelNotice).toBe("missing");
    core.controller.configure({ ...config, model: "small" });
    expect(core.controller.snapshot().modelNotice).toBeNull();
    core.controller.dismissModelNotice();
    expect(core.controller.snapshot().modelNotice).toBeNull();
  });

  it("turns a model that left the disk mid-session into the same note, not a failed recording", async () => {
    const core = fakeCore();
    core.api.status.mockResolvedValue(status(true));
    await core.controller.start();
    expect(core.controller.snapshot().phase).toBe("listening");
    core.api.transcribe.mockRejectedValueOnce(new Error("Error invoking remote method 'agenc:whisper:transcribe': Error: WHISPER_MODEL_UNAVAILABLE: Download the selected Whisper model before starting dictation."));
    core.capture.mock.calls[0]![0].onUtterance("wav");
    await settle();
    expect(core.controller.snapshot()).toMatchObject({ enabled: false, phase: "paused", error: null, modelNotice: "missing" });
    // Any other failure is still said as one.
    await core.controller.start();
    core.api.transcribe.mockRejectedValueOnce(new Error("WHISPER_ENGINE_FAILED: Local Whisper could not transcribe this recording. Check its engine setup."));
    core.capture.mock.calls[1]![0].onUtterance("wav");
    await settle();
    expect(core.controller.snapshot().error).toBe("Local Whisper could not transcribe this recording. Check its engine setup.");
  });

  it("runs one download at a time", async () => {
    const core = fakeCore();
    const first = core.controller.install();
    await core.controller.install();
    expect(core.api.install).toHaveBeenCalledOnce();
    core.finish();
    await first;
  });
});

describe("speech model download progress", () => {
  it("counts the bytes Core has written against the size status reported", async () => {
    const core = fakeCore();
    await core.controller.refreshStatus();
    const done = core.controller.install();
    expect(core.controller.snapshot()).toMatchObject({ installing: true,
      download: { model: "base", receivedBytes: null, totalBytes: BASE_BYTES, stalled: false } });
    expect(core.listening()).toBe(true);
    core.emit(1_000_000);
    expect(core.controller.snapshot().download).toEqual({ model: "base", receivedBytes: 1_000_000, totalBytes: BASE_BYTES, stalled: false });
    core.emit(80_000_000);
    expect(core.controller.snapshot().download?.receivedBytes).toBe(80_000_000);
    core.finish();
    await done;
    expect(core.controller.snapshot()).toMatchObject({ installing: false, download: null, downloadError: null,
      status: { models: [{ id: "base", installed: true }, { id: "small", installed: false }] } });
    expect(core.listening()).toBe(false);
  });

  it("marks a stall only after bytes stop arriving, and clears it when they resume", async () => {
    vi.useFakeTimers();
    const core = fakeCore();
    await core.controller.refreshStatus();
    void core.controller.install();
    core.emit(5_000_000);
    await vi.advanceTimersByTimeAsync(WHISPER_DOWNLOAD_STALL_MS - 1);
    expect(core.controller.snapshot().download?.stalled).toBe(false);
    // The same count again is not progress.
    core.emit(5_000_000);
    await vi.advanceTimersByTimeAsync(1);
    expect(core.controller.snapshot().download).toMatchObject({ receivedBytes: 5_000_000, stalled: true });
    core.emit(6_000_000);
    expect(core.controller.snapshot().download).toMatchObject({ receivedBytes: 6_000_000, stalled: false });
    await vi.advanceTimersByTimeAsync(WHISPER_DOWNLOAD_STALL_MS - 1);
    expect(core.controller.snapshot().download?.stalled).toBe(false);
  });

  it("never claims a stall it has not measured", async () => {
    vi.useFakeTimers();
    const core = fakeCore();
    await core.controller.refreshStatus();
    void core.controller.install();
    // No measurement at all: the watcher may simply not see Core's file.
    await vi.advanceTimersByTimeAsync(WHISPER_DOWNLOAD_STALL_MS * 4);
    expect(core.controller.snapshot().download).toMatchObject({ receivedBytes: null, stalled: false });
    // Every byte is in: Core is checking the file, not waiting on the network.
    core.emit(BASE_BYTES);
    await vi.advanceTimersByTimeAsync(WHISPER_DOWNLOAD_STALL_MS * 4);
    expect(core.controller.snapshot().download?.stalled).toBe(false);
  });

  it("says a failed download plainly, keeps the note, and counts a retry from its own bytes", async () => {
    const core = fakeCore();
    await core.controller.start();
    const first = core.controller.install();
    core.emit(70_000_000);
    core.fail();
    await first;
    expect(core.controller.snapshot()).toMatchObject({ installing: false, download: null, modelNotice: "missing",
      downloadError: "The Whisper model download failed. Check your connection and try again.", error: null });
    expect(core.listening()).toBe(false);
    // A late sample from the failed attempt is not progress.
    core.emit(71_000_000);
    expect(core.controller.snapshot().download).toBeNull();
    const retry = core.controller.install();
    expect(core.controller.snapshot()).toMatchObject({ downloadError: null, download: { receivedBytes: null } });
    core.emit(2_000_000);
    expect(core.controller.snapshot().download?.receivedBytes).toBe(2_000_000);
    core.finish();
    await retry;
    expect(core.controller.snapshot()).toMatchObject({ modelNotice: "ready", downloadError: null });
    expect(core.api.install).toHaveBeenCalledTimes(2);
  });

  it("treats a missing model size as unknown rather than zero", async () => {
    const core = fakeCore(0);
    await core.controller.refreshStatus();
    void core.controller.install();
    core.emit(3_000_000);
    expect(core.controller.snapshot().download).toMatchObject({ receivedBytes: 3_000_000, totalBytes: null });
  });

  it("still downloads when the runtime offers no progress channel", async () => {
    const core = fakeCore();
    const api = { ...core.api, onInstallProgress: undefined };
    const controller = new WhisperController({ api: () => api as never, capture: core.capture, requestId: () => "r" }, config);
    const done = controller.install();
    core.finish();
    await done;
    await settle();
    expect(controller.snapshot()).toMatchObject({ installing: false, download: null, downloadError: null });
  });
});

describe("speech model sizes and download words", () => {
  it("names sizes in the same 2^20-byte MB everywhere", () => {
    expect(formatWhisperSize(BASE_BYTES)).toBe("141 MB");
    expect(formatWhisperSize(SMALL_BYTES)).toBe("465 MB");
    expect(whisperModelBytes(status(), "base")).toBe(BASE_BYTES);
    expect(whisperModelBytes(status(false, 0), "base")).toBeNull();
    expect(whisperModelBytes(null, "base")).toBeNull();
    expect(whisperModelInstalled(status(true), "base")).toBe(true);
    expect(whisperModelInstalled({ ...status(true), available: false }, "base")).toBe(false);
  });

  it("counts down, never up, and says MB without a total when Core gave none", () => {
    expect(formatWhisperDownload(BASE_BYTES / 4, BASE_BYTES)).toBe("35 of 141 MB");
    expect(formatWhisperDownload(BASE_BYTES - 1, BASE_BYTES)).toBe("141 of 141 MB");
    expect(formatWhisperDownload(BASE_BYTES, BASE_BYTES)).toBe("141 of 141 MB");
    expect(formatWhisperDownload(50 * MIB, null)).toBe("50 MB");
  });

  it("claims no fraction before a measurement or without a size", () => {
    const download = { model: "base" as const, receivedBytes: null, totalBytes: BASE_BYTES, stalled: false };
    expect(whisperDownloadFraction(download)).toBeNull();
    expect(whisperDownloadFraction({ ...download, receivedBytes: 10, totalBytes: null })).toBeNull();
    expect(whisperDownloadFraction({ ...download, receivedBytes: BASE_BYTES / 2 })).toBe(0.5);
  });

  it("says what the download is doing in the app's lowercase ticker words", () => {
    const download = { model: "base" as const, receivedBytes: 1, totalBytes: BASE_BYTES, stalled: false };
    expect(whisperDownloadPhrase(download)).toBe("downloading the speech model");
    expect(whisperDownloadPhrase({ ...download, stalled: true })).toBe("download stalled, still waiting");
    expect(whisperDownloadPhrase({ ...download, receivedBytes: BASE_BYTES })).toBe("checking the speech model");
    for (const phrase of ["downloading the speech model", "download stalled, still waiting", "checking the speech model"]) {
      expect(phrase).toBe(phrase.toLowerCase());
      expect(phrase).not.toMatch(/[–—]|\.{3}|…/u);
    }
  });
});
