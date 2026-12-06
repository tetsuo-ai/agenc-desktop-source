import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const STORAGE_KEY = "agenc-desktop:whisper-preview-config:v1";
const configDefaults = {
  model: "base", language: "en", task: "transcribe", compute: "auto", prompt: "",
  silenceDelay: 1200, sensitivity: "normal", intensity: "balanced", pauseOnSilence: true,
  waveStyle: "aurora", showPanel: true,
};

function previewWindow(raw: string | null = null, search = "?whisperPreview=1") {
  const localStorage = { getItem: vi.fn(() => raw), setItem: vi.fn() };
  vi.stubGlobal("window", { location: { search }, localStorage });
  return localStorage;
}

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Whisper design preview state", () => {
  describe.each(["native", "preview"] as const)("%s wave defaults", mode => {
    it.each([
      { saved: "fresh", raw: null, waveStyle: "aurora" },
      { saved: "missing wave", raw: JSON.stringify({ language: "es" }), waveStyle: "aurora" },
      { saved: "invalid wave", raw: JSON.stringify({ waveStyle: "unknown" }), waveStyle: "aurora" },
      { saved: "explicit Tide", raw: JSON.stringify({ waveStyle: "tide" }), waveStyle: "tide" },
      { saved: "explicit Signal", raw: JSON.stringify({ waveStyle: "signal" }), waveStyle: "signal" },
    ])("uses the expected wave for $saved preferences without rewriting on load", async ({ raw, waveStyle }) => {
      const localStorage = previewWindow(raw, mode === "preview" ? "?whisperPreview=1" : "");
      if (mode === "native") Object.assign(window, { agenc: { platform: "darwin", whisper: {} } });
      const store = await import("../src/renderer/src/whisperMode.js");
      expect(localStorage.setItem).not.toHaveBeenCalled();
      if (mode === "preview") expect(store.getWhisperPreviewSnapshot()).toMatchObject({
        enabled: false, phase: "paused", config: { waveStyle },
      });
      store.updateWhisperConfig({ language: "de" });
      const key = mode === "preview" ? STORAGE_KEY : "agenc-desktop:whisper-config:v1";
      expect(localStorage.setItem).toHaveBeenCalledExactlyOnceWith(key, JSON.stringify({
        ...configDefaults, language: "de", waveStyle,
      }));
    });
  });

  it("restores validated preferences without restoring active/listening state", async () => {
    const localStorage = previewWindow(JSON.stringify({
      model: "small", language: "es", intensity: "subtle", pauseOnSilence: false,
      enabled: true, phase: "listening", provider: "external",
    }));
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(store.getWhisperPreviewSnapshot()).toEqual({
      enabled: false, phase: "paused",
      config: { ...configDefaults, model: "small", language: "es", intensity: "subtle", pauseOnSilence: false },
    });
    expect(localStorage.getItem).toHaveBeenCalledWith(STORAGE_KEY);
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it.each([null, "invalid JSON", "null", "[]", "42", '"small"'])("uses defaults for malformed storage %s", async (raw) => {
    previewWindow(raw);
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(store.getWhisperPreviewSnapshot().config).toEqual(configDefaults);
  });

  it("validates each persisted field without discarding valid fields", async () => {
    previewWindow(JSON.stringify({ model: "large", language: "es", intensity: 12, pauseOnSilence: "false" }));
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(store.getWhisperPreviewSnapshot().config).toEqual({
      ...configDefaults, language: "es",
    });
  });

  it.each(["aurora", "tide", "ember", "prism", "signal"])("restores the %s wave without enabling Whisper", async (waveStyle) => {
    const localStorage = previewWindow(JSON.stringify({ waveStyle, enabled: true }));
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(store.getWhisperPreviewSnapshot()).toMatchObject({ enabled: false, config: { waveStyle } });
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it("defaults unknown wave styles and persists only validated style changes", async () => {
    const localStorage = previewWindow(JSON.stringify({ waveStyle: "unknown", language: "es" }));
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(store.getWhisperPreviewSnapshot().config).toEqual({ ...configDefaults, language: "es" });
    store.updateWhisperConfig({ waveStyle: "signal" });
    expect(localStorage.setItem).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY, JSON.stringify({
      ...configDefaults, language: "es", waveStyle: "signal",
    }));
    const current = store.getWhisperPreviewSnapshot();
    store.updateWhisperConfig({ waveStyle: "url(https://invalid.example)" } as never);
    expect(store.getWhisperPreviewSnapshot()).toBe(current);
  });

  it("persists only preferences and keeps enable/phase changes in memory", async () => {
    const localStorage = previewWindow();
    const store = await import("../src/renderer/src/whisperMode.js");
    store.setWhisperPhase("listening");
    expect(store.getWhisperPreviewSnapshot().phase).toBe("paused");
    store.setWhisperEnabled(true);
    expect(store.getWhisperPreviewSnapshot()).toMatchObject({ enabled: true, phase: "listening" });
    store.setWhisperPhase("processing");
    store.updateWhisperConfig({ model: "small", pauseOnSilence: false });
    expect(localStorage.setItem).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY, JSON.stringify({
      ...configDefaults, model: "small", pauseOnSilence: false,
    }));
    store.setWhisperEnabled(false);
    expect(store.getWhisperPreviewSnapshot()).toMatchObject({ enabled: false, phase: "paused" });
    store.setWhisperEnabled(true);
    expect(store.getWhisperPreviewSnapshot().phase).toBe("listening");
    expect(localStorage.setItem).toHaveBeenCalledTimes(1);
  });

  it("keeps snapshots stable for no-op and invalid updates", async () => {
    const localStorage = previewWindow();
    const store = await import("../src/renderer/src/whisperMode.js");
    const initial = store.getWhisperPreviewSnapshot();
    store.setWhisperEnabled(false);
    store.updateWhisperConfig({ model: "base" });
    store.updateWhisperConfig({ model: "large", language: false, enabled: true } as never);
    store.setWhisperPhase("unknown" as never);
    expect(store.getWhisperPreviewSnapshot()).toBe(initial);
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it("works when storage reads and writes fail", async () => {
    const localStorage = previewWindow();
    localStorage.getItem.mockImplementation(() => { throw Error("Unavailable"); });
    localStorage.setItem.mockImplementation(() => { throw Error("Full"); });
    const store = await import("../src/renderer/src/whisperMode.js");
    store.updateWhisperConfig({ language: "fr" });
    expect(store.getWhisperPreviewSnapshot().config.language).toBe("fr");
    store.setWhisperEnabled(true);
    expect(store.getWhisperPreviewSnapshot().enabled).toBe(true);
  });

  it("migrates legacy native preferences in memory without activating capture or writing on load", async () => {
    const localStorage = previewWindow(JSON.stringify({ model: "small", language: "es", intensity: "subtle", pauseOnSilence: false }), "");
    Object.assign(window, { agenc: { platform: "darwin", whisper: {} } });
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(localStorage.setItem).not.toHaveBeenCalled();
    store.updateWhisperConfig({ language: "de" });
    expect(localStorage.setItem).toHaveBeenCalledExactlyOnceWith("agenc-desktop:whisper-config:v1", JSON.stringify({
      ...configDefaults, model: "small", language: "de", intensity: "subtle", pauseOnSilence: false,
    }));
  });

  it("keeps an explicit hidden panel, language and waveform across reloads", async () => {
    const localStorage = previewWindow(JSON.stringify({ showPanel: false, language: "auto", waveStyle: "aurora", enabled: true }));
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(store.getWhisperPreviewSnapshot()).toMatchObject({
      enabled: false, phase: "paused", config: { showPanel: false, language: "auto", waveStyle: "aurora" },
    });
    store.updateWhisperConfig({ showPanel: true });
    expect(store.getWhisperPreviewSnapshot().enabled).toBe(false);
    expect(localStorage.setItem).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY, JSON.stringify({
      ...configDefaults, language: "auto", waveStyle: "aurora", showPanel: true,
    }));
  });

  it("persists supported transcription and capture options after validating them", async () => {
    const localStorage = previewWindow();
    const store = await import("../src/renderer/src/whisperMode.js");
    store.updateWhisperConfig({ language: "ja", task: "translate", compute: "cpu", prompt: "  AgenC\nTetsuo\u007f  ", silenceDelay: 2000, sensitivity: "high" });
    const expected = { ...configDefaults, language: "ja", task: "translate", compute: "cpu", prompt: "AgenC Tetsuo", silenceDelay: 2000, sensitivity: "high" };
    expect(store.getWhisperPreviewSnapshot().config).toEqual(expected);
    expect(localStorage.setItem).toHaveBeenCalledExactlyOnceWith(STORAGE_KEY, JSON.stringify(expected));
    const current = store.getWhisperPreviewSnapshot();
    store.updateWhisperConfig({ language: "xx", task: "summarize", compute: "gpu", prompt: 7, silenceDelay: 25, sensitivity: "maximum" } as never);
    expect(store.getWhisperPreviewSnapshot()).toBe(current);
  });

  it("sanitizes stored vocabulary hints and defaults invalid new preferences", async () => {
    previewWindow(JSON.stringify({ prompt: `\u0000  ${"a".repeat(600)}\u001f`, task: "other", compute: "gpu", silenceDelay: "800", sensitivity: 3 }));
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(store.getWhisperPreviewSnapshot().config).toEqual({ ...configDefaults, prompt: "a".repeat(500) });
    expect(store.sanitizeWhisperPrompt("  ")).toBe("");
    expect(store.sanitizeWhisperPrompt(`${"a".repeat(499)}😀`)).toBe("a".repeat(499));
  });

  it.each(["", "?whisperPreview=0", "?whisperPreview=true", "?preview=1"])("requires the exact preview URL flag: %s", async (search) => {
    const localStorage = previewWindow(null, search);
    const store = await import("../src/renderer/src/whisperMode.js");
    expect(store.isWhisperPreview()).toBe(false);
    store.setWhisperEnabled(true);
    store.updateWhisperConfig({ model: "small" });
    expect(store.getWhisperPreviewSnapshot()).toMatchObject({ enabled: false, config: { model: "base" } });
    expect(localStorage.getItem).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });
});
