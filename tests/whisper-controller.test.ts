import { describe, it, expect, vi } from "vitest";
import { WhisperController, type WhisperCaptureOptions } from "../src/renderer/src/whisperController.js";
import type { WhisperStatus } from "../src/shared/whisper.js";

const config = { model: "base", language: "auto", task: "transcribe", compute: "auto", prompt: "",
  silenceDelay: 1200, sensitivity: "normal", intensity: "balanced", pauseOnSilence: true, waveStyle: "aurora", showPanel: true } as const;
const ready: WhisperStatus = { engine: "whisper.cpp", available: true,
  models: [{ id: "base", installed: true, bytes: 148000000 }, { id: "small", installed: false, bytes: 488000000 }] };
const result = { text: "Hello from voice", model: "base", provider: "local" as const };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

function setup() {
  let options!: WhisperCaptureOptions;
  let id = 0;
  const api = { status: vi.fn(async () => ready), install: vi.fn(async () => ready),
    transcribe: vi.fn(async () => result), cancel: vi.fn(async () => ({ cancelled: true })) };
  const stop = vi.fn(async () => {});
  const capture = vi.fn(async (input: WhisperCaptureOptions) => { options = input; return { stop }; });
  const send = vi.fn(() => true);
  const now = vi.fn(() => 100);
  const controller = new WhisperController({ api: () => api, capture, requestId: () => `request-${++id}`, now }, config);
  controller.setTarget({ key: "session-a", send });
  return { controller, api, capture, stop, send, now, options: () => options };
}

describe("Whisper conversation-bound automatic dictation", () => {
  it("starts off and does not touch the microphone or engine until explicitly activated", () => {
    const h = setup();
    expect(h.controller.snapshot()).toMatchObject({ enabled: false, phase: "paused" });
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.api.status).not.toHaveBeenCalled();
  });
  it("leaves the panel ready and capture off after installing the model", async () => {
    const h = setup();
    h.controller.configure({ ...config, language: "en", waveStyle: "signal", showPanel: true });
    await h.controller.install();
    expect(h.api.install).toHaveBeenCalledExactlyOnceWith("base");
    expect(h.controller.snapshot()).toMatchObject({
      enabled: false, phase: "paused", installing: false, status: ready,
      config: { language: "en", waveStyle: "signal", showPanel: true },
    });
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.api.transcribe).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
  });
  it("blocks capture on start and resume without a ready chat provider", async () => {
    const h = setup();
    const prepare = vi.fn(async () => { throw new Error("Set up a chat model first."); });
    h.controller.setTarget({ key: "session-a", send: h.send, prepare });
    await h.controller.start();
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.api.status).not.toHaveBeenCalled();
    expect(h.controller.snapshot()).toMatchObject({ enabled: false, phase: "paused", error: "Set up a chat model first." });
    prepare.mockResolvedValueOnce(undefined);
    await h.controller.start();
    expect(h.capture).toHaveBeenCalledTimes(1);
    h.controller.pause();
    await h.controller.start();
    expect(h.capture).toHaveBeenCalledTimes(1);
    expect(h.controller.snapshot().enabled).toBe(false);
  });
  it("cannot start capture after cancellation during provider verification", async () => {
    const h = setup();
    const gate = deferred<void>();
    h.controller.setTarget({ key: "session-a", send: h.send, prepare: () => gate.promise });
    const start = h.controller.start();
    h.controller.stop();
    gate.resolve();
    await start;
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.api.status).not.toHaveBeenCalled();
  });
  it("sends a completed utterance exactly once through normal admission", async () => {
    const h = setup();
    await h.controller.start();
    h.options().onLevel(0.3);
    expect(h.controller.getLevel()).toBe(0.3);
    h.options().onUtterance("bounded-fixture-wav");
    await settle();
    expect(h.api.transcribe).toHaveBeenCalledExactlyOnceWith({ requestId: "request-1", data: "bounded-fixture-wav", model: "base", language: "auto" });
    expect(h.send).toHaveBeenCalledExactlyOnceWith("Hello from voice");
    expect(h.controller.snapshot()).toMatchObject({ enabled: true, phase: "listening", unsentText: null });
    expect(h.options()).toMatchObject({ pauseMs: 1200, sensitivity: "normal" });
  });
  it("exposes capture VAD without inferring speech from levels or publishing React state", async () => {
    const h = setup();
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(h.controller.getLastSpeechAt()).toBeNull();
    await h.controller.start();
    const publish = vi.fn();
    const unsubscribe = h.controller.subscribe(publish);
    const snapshot = h.controller.snapshot();
    h.options().onLevel(0.9);
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(h.controller.getLastSpeechAt()).toBeNull();
    h.options().onSpeechActivity?.(true);
    expect(h.controller.getSpeechActive()).toBe(true);
    h.options().onSpeechActivity?.(false);
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(publish).not.toHaveBeenCalled();
    expect(h.controller.snapshot()).toBe(snapshot);
    unsubscribe();
  });
  it("retains VAD speech that starts and ends within one native audio callback", async () => {
    const h = setup();
    await h.controller.start();
    const publish = vi.fn();
    const unsubscribe = h.controller.subscribe(publish);
    const snapshot = h.controller.snapshot();
    h.now.mockReturnValue(480);
    // A native worklet chunk contains several 10ms VAD frames. The renderer
    // observes only after this synchronous callback has processed all of them.
    h.options().onSpeechActivity?.(true);
    h.options().onSpeechActivity?.(false);
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(h.controller.getLastSpeechAt()).toBe(480);
    h.now.mockReturnValue(600);
    h.options().onLevel(0.8);
    h.options().onSpeechActivity?.(false);
    expect(h.controller.getLastSpeechAt()).toBe(480);
    h.options().onSpeechActivity?.(true);
    h.options().onSpeechActivity?.(false);
    expect(h.controller.getLastSpeechAt()).toBe(600);
    expect(publish).not.toHaveBeenCalled();
    expect(h.controller.snapshot()).toBe(snapshot);
    unsubscribe();
  });
  it.each(["stop", "pause", "error", "target"] as const)("clears speech activity on %s and rejects old capture callbacks after restart", async action => {
    const h = setup();
    await h.controller.start();
    const old = h.options();
    old.onSpeechActivity?.(true);
    expect(h.controller.getSpeechActive()).toBe(true);
    expect(h.controller.getLastSpeechAt()).toBe(100);
    if (action === "error") old.onError(new Error("Capture failed"));
    else if (action === "target") h.controller.setTarget({ key: "session-b", send: h.send });
    else h.controller[action]();
    expect(old.signal.aborted).toBe(true);
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(h.controller.getLastSpeechAt()).toBeNull();
    old.onSpeechActivity?.(true);
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(h.controller.getLastSpeechAt()).toBeNull();
    await h.controller.start();
    expect(h.controller.getLastSpeechAt()).toBeNull();
    const current = h.options();
    expect(current).not.toBe(old);
    h.now.mockReturnValue(300);
    current.onSpeechActivity?.(true);
    expect(h.controller.getSpeechActive()).toBe(true);
    expect(h.controller.getLastSpeechAt()).toBe(300);
    h.now.mockReturnValue(500);
    old.onSpeechActivity?.(true);
    old.onSpeechActivity?.(false);
    expect(h.controller.getSpeechActive()).toBe(true);
    expect(h.controller.getLastSpeechAt()).toBe(300);
    current.onSpeechActivity?.(false);
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(h.controller.getLastSpeechAt()).toBe(300);
  });
  it("keeps speech activity independent from in-flight transcription and clears it when that fails", async () => {
    const h = setup();
    const transcription = deferred<typeof result>();
    h.api.transcribe.mockReturnValueOnce(transcription.promise);
    await h.controller.start();
    h.options().onUtterance("completed-utterance");
    expect(h.controller.snapshot().phase).toBe("processing");
    expect(h.controller.getSpeechActive()).toBe(false);
    h.options().onSpeechActivity?.(true);
    expect(h.controller.getSpeechActive()).toBe(true);
    expect(h.controller.snapshot().phase).toBe("processing");
    transcription.reject(new Error("Engine unavailable"));
    await settle();
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(h.controller.getLastSpeechAt()).toBeNull();
    h.options().onSpeechActivity?.(true);
    expect(h.controller.getSpeechActive()).toBe(false);
    expect(h.controller.getLastSpeechAt()).toBeNull();
  });
  it("forwards supported inference options and local capture preferences", async () => {
    const h = setup();
    h.api.status.mockResolvedValue({ ...ready, optionsVersion: 1 });
    h.controller.configure({ ...config, language: "de", task: "translate", compute: "cpu", prompt: "AgenC", silenceDelay: 2000, sensitivity: "high" });
    await h.controller.start();
    expect(h.options()).toMatchObject({ pauseMs: 2000, sensitivity: "high" });
    h.options().onUtterance("wav");
    await settle();
    expect(h.api.transcribe).toHaveBeenCalledExactlyOnceWith({ requestId: "request-1", data: "wav", model: "base", language: "de", task: "translate", compute: "cpu", prompt: "AgenC" });
    expect(h.send).toHaveBeenCalledExactlyOnceWith(result.text);
  });
  it("sends default task and compute to a capable engine without adding an empty prompt", async () => {
    const h = setup();
    h.api.status.mockResolvedValue({ ...ready, optionsVersion: 1 });
    await h.controller.start(); h.options().onUtterance("wav"); await settle();
    expect(h.api.transcribe).toHaveBeenCalledExactlyOnceWith({ requestId: "request-1", data: "wav", model: "base", language: "auto", task: "transcribe", compute: "auto" });
  });
  it.each([
    { language: "fr" }, { language: "ja" }, { task: "translate" }, { compute: "cpu" }, { prompt: "AgenC" },
  ] as const)("rejects unsupported saved inference options before requesting a microphone: %j", async patch => {
    const h = setup();
    h.controller.configure({ ...config, ...patch });
    await h.controller.start();
    expect(h.capture).not.toHaveBeenCalled();
    expect(h.api.transcribe).not.toHaveBeenCalled();
    expect(h.controller.snapshot().error).toContain("Update Core");
  });
  it("allows local microphone options with older Core while preserving the legacy request shape", async () => {
    const h = setup();
    h.controller.configure({ ...config, silenceDelay: 800, sensitivity: "low" });
    await h.controller.start(); h.options().onUtterance("wav"); await settle();
    expect(h.options()).toMatchObject({ pauseMs: 800, sensitivity: "low" });
    expect(h.api.transcribe).toHaveBeenCalledExactlyOnceWith({ requestId: "request-1", data: "wav", model: "base", language: "auto" });
  });
  it("stops on conversation switch and never delivers a stale transcript", async () => {
    const h = setup();
    const task = deferred<typeof result>();
    h.api.transcribe.mockReturnValueOnce(task.promise);
    await h.controller.start();
    h.options().onUtterance("wav");
    const nextSend = vi.fn(() => true);
    h.controller.setTarget({ key: "session-b", send: nextSend });
    task.resolve(result);
    await settle();
    expect(h.send).not.toHaveBeenCalled();
    expect(nextSend).not.toHaveBeenCalled();
    expect(h.stop).toHaveBeenCalledOnce();
    expect(h.api.cancel).toHaveBeenCalledExactlyOnceWith("request-1");
    expect(h.controller.snapshot().enabled).toBe(false);
  });
  it("does not dispatch audio if a state subscriber stops capture before transcription", async () => {
    const h = setup();
    await h.controller.start();
    h.controller.subscribe(() => {
      if (h.controller.snapshot().phase === "processing") h.controller.stop();
    });
    h.options().onUtterance("wav");
    await settle();
    expect(h.api.transcribe).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.controller.snapshot()).toMatchObject({ enabled: false, phase: "paused" });
  });
  it("never sends to a replacement target selected while publishing the completed transcript", async () => {
    const h = setup();
    const nextSend = vi.fn(() => true);
    await h.controller.start();
    let switched = false;
    h.controller.subscribe(() => {
      if (!switched && h.controller.snapshot().unsentText !== null) {
        switched = true;
        h.controller.setTarget({ key: "session-b", send: nextSend });
      }
    });
    h.options().onUtterance("wav");
    await settle();
    expect(h.send).not.toHaveBeenCalled();
    expect(nextSend).not.toHaveBeenCalled();
    expect(h.controller.snapshot()).toMatchObject({ enabled: false, unsentText: result.text });
  });
  it("uses a fresh admission callback for the same conversation without restarting capture", async () => {
    const h = setup(); await h.controller.start();
    const latest = vi.fn(() => true);
    h.controller.setTarget({ key: "session-a", send: latest });
    h.options().onUtterance("wav"); await settle();
    expect(latest).toHaveBeenCalledOnce();
    expect(h.send).not.toHaveBeenCalled(); expect(h.stop).not.toHaveBeenCalled();
  });
  it.each(["pause", "stop"] as const)("discards buffered and in-flight audio on %s", async action => {
    const h = setup(); const task = deferred<typeof result>();
    h.api.transcribe.mockReturnValueOnce(task.promise);
    await h.controller.start(); const old = h.options();
    old.onUtterance("one"); old.onUtterance("two");
    h.controller[action](); task.resolve(result); old.onUtterance("late"); await settle();
    expect(h.send).not.toHaveBeenCalled(); expect(h.api.transcribe).toHaveBeenCalledOnce();
    expect(old.signal.aborted).toBe(true); expect(h.controller.getLevel()).toBe(0);
    expect(h.controller.snapshot().enabled).toBe(action === "pause");
  });
  it("cleans up a late microphone permission result after being disabled", async () => {
    const h = setup(); const opening = deferred<{ stop(): Promise<void> }>();
    h.capture.mockImplementationOnce(input => { expect(input.signal.aborted).toBe(false); return opening.promise; });
    const start = h.controller.start(); await settle(); h.controller.stop();
    opening.resolve({ stop: h.stop }); await start;
    expect(h.stop).toHaveBeenCalledOnce(); expect(h.controller.snapshot().enabled).toBe(false);
  });
  it("does not open a microphone if stopped during the engine readiness check", async () => {
    const h = setup(); const status = deferred<WhisperStatus>(); h.api.status.mockReturnValueOnce(status.promise);
    const start = h.controller.start(); h.controller.stop(); status.resolve(ready); await start;
    expect(h.capture).not.toHaveBeenCalled();
  });
  it("preserves FIFO order with only one transcription active", async () => {
    const h = setup(); const first = deferred<typeof result>(); h.api.transcribe.mockReturnValueOnce(first.promise);
    await h.controller.start(); h.options().onUtterance("one"); h.options().onUtterance("two");
    expect(h.api.transcribe).toHaveBeenCalledOnce(); first.resolve({ ...result, text: "First" }); await settle();
    expect(h.send.mock.calls).toEqual([["First"], ["Hello from voice"]]);
  });
  it("pauses on backpressure instead of recording unbounded audio", async () => {
    const h = setup(); const first = deferred<typeof result>(); h.api.transcribe.mockReturnValueOnce(first.promise);
    await h.controller.start(); for (let i = 0; i < 5; i++) h.options().onUtterance("wav");
    first.resolve(result); await settle(); expect(h.send).not.toHaveBeenCalled();
    expect(h.controller.snapshot()).toMatchObject({ phase: "paused", error: expect.stringContaining("could not keep up") });
    expect(h.stop).toHaveBeenCalledOnce();
  });
  it("keeps rejected text for recovery, never retries it or overwrites it on resume", async () => {
    const h = setup(); h.send.mockReturnValue(false); await h.controller.start();
    h.options().onUtterance("wav"); await settle(); await h.controller.start();
    expect(h.send).toHaveBeenCalledOnce(); expect(h.capture).toHaveBeenCalledOnce();
    expect(h.controller.snapshot().unsentText).toBe(result.text);
    h.controller.discardUnsent(); await h.controller.start(); expect(h.capture).toHaveBeenCalledTimes(2);
  });
  it("retries a known refusal explicitly once without restarting the microphone", async () => {
    const h = setup(); h.send.mockReturnValueOnce(false); await h.controller.start();
    h.options().onUtterance("wav"); await settle();
    expect(h.controller.snapshot()).toMatchObject({ unsentText: result.text, canRetryUnsent: true, phase: "paused" });
    expect(h.controller.retryUnsent()).toBe(true);
    expect(h.controller.retryUnsent()).toBe(false);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.controller.snapshot()).toMatchObject({ unsentText: null, canRetryUnsent: false, error: null, phase: "paused" });
    expect(h.capture).toHaveBeenCalledOnce();
  });
  it("retains repeated refusals until the original chat accepts them", async () => {
    const h = setup(); h.send.mockReturnValue(false); await h.controller.start();
    h.options().onUtterance("wav"); await settle();
    expect(h.controller.retryUnsent()).toBe(false);
    expect(h.controller.snapshot()).toMatchObject({ unsentText: result.text, canRetryUnsent: true });
    h.send.mockReturnValue(true);
    expect(h.controller.retryUnsent()).toBe(true);
    expect(h.send).toHaveBeenCalledTimes(3);
  });
  it("never retries into another session or connection generation", async () => {
    const h = setup(); h.send.mockReturnValueOnce(false); await h.controller.start();
    h.options().onUtterance("wav"); await settle();
    const replacement = vi.fn(() => true);
    for (const key of ["session-b", "session-a-new-connection"]) {
      h.controller.setTarget({ key, send: replacement });
      expect(h.controller.snapshot().canRetryUnsent).toBe(false);
      expect(h.controller.retryUnsent()).toBe(false);
    }
    expect(replacement).not.toHaveBeenCalled();
    h.controller.setTarget({ key: "session-a", send: h.send });
    expect(h.controller.retryUnsent()).toBe(true);
  });
  it.each(["discard", "navigate", "stop"])("cancels retry if a synchronous subscriber requests %s", async action => {
    const h = setup(); h.send.mockReturnValueOnce(false); await h.controller.start();
    h.options().onUtterance("wav"); await settle();
    let fired = false;
    h.controller.subscribe(() => {
      if (fired || h.controller.snapshot().canRetryUnsent) return;
      fired = true;
      if (action === "discard") h.controller.discardUnsent();
      else if (action === "navigate") h.controller.setTarget({ key: "another-chat", send: h.send });
      else h.controller.stop();
    });
    expect(h.controller.retryUnsent()).toBe(false);
    expect(h.send).toHaveBeenCalledOnce();
    expect(h.controller.snapshot().unsentText).toBe(action === "discard" ? null : result.text);
  });
  it("invalidates the previous target before navigation publishes stop", async () => {
    const h = setup(); h.send.mockReturnValueOnce(false); await h.controller.start();
    h.options().onUtterance("wav"); await settle();
    h.controller.subscribe(() => { h.controller.retryUnsent(); });
    h.controller.setTarget({ key: "another-chat", send: vi.fn(() => true) });
    expect(h.send).toHaveBeenCalledOnce();
    expect(h.controller.snapshot()).toMatchObject({ canRetryUnsent: false, unsentText: result.text });
  });
  it("ignores reentrant retry clicks and clears accepted text even when sending navigates", async () => {
    const h = setup(); h.send.mockReturnValueOnce(false); await h.controller.start();
    h.options().onUtterance("wav"); await settle();
    h.controller.subscribe(() => { if (!h.controller.snapshot().canRetryUnsent) h.controller.retryUnsent(); });
    h.send.mockImplementationOnce(() => {
      h.controller.setTarget({ key: "another-chat", send: h.send });
      return true;
    });
    expect(h.controller.retryUnsent()).toBe(true);
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.controller.snapshot().unsentText).toBe(null);
  });
  it.each(["initial", "retry"])("never retries an ambiguous %s handoff", async stage => {
    const h = setup();
    if (stage === "retry") h.send.mockReturnValueOnce(false);
    h.send.mockImplementationOnce(() => { throw new Error("Unknown delivery"); });
    await h.controller.start(); h.options().onUtterance("wav"); await settle();
    if (stage === "retry") expect(h.controller.retryUnsent()).toBe(false);
    expect(h.controller.snapshot()).toMatchObject({ unsentText: result.text, canRetryUnsent: false, unsentDeliveryUncertain: true });
    expect(h.controller.retryUnsent()).toBe(false);
    expect(h.send).toHaveBeenCalledTimes(stage === "retry" ? 2 : 1);
  });
  it("dismisses an error without discarding its retained text or sending it", async () => {
    const h = setup(); h.send.mockReturnValue(false); await h.controller.start();
    h.options().onUtterance("wav"); await settle(); h.controller.dismissError();
    expect(h.controller.snapshot()).toMatchObject({ error: null, unsentText: result.text, canRetryUnsent: true });
    expect(h.send).toHaveBeenCalledOnce();
  });
  it("never sends an empty transcription", async () => {
    const h = setup(); h.api.transcribe.mockResolvedValue({ ...result, text: "  " });
    await h.controller.start(); h.options().onUtterance("silence"); await settle(); expect(h.send).not.toHaveBeenCalled();
  });
  it("requires a target chat and an installed model before touching the mic", async () => {
    const h = setup(); h.controller.setTarget(null); await h.controller.start();
    expect(h.capture).not.toHaveBeenCalled(); expect(h.api.status).not.toHaveBeenCalled();
    h.controller.setTarget({ key: "a", send: h.send }); h.controller.configure({ ...config, model: "small" });
    await h.controller.start(); expect(h.capture).not.toHaveBeenCalled(); expect(h.api.install).not.toHaveBeenCalled();
    // Not an error: the note where voice is offered names the model and downloads it.
    expect(h.controller.snapshot()).toMatchObject({ error: null, modelNotice: "missing", enabled: false });
  });
  it("reports unsupported Core without trying microphone capture", async () => {
    const h = setup(); h.api.status.mockResolvedValue({ ...ready, available: false, reason: "Update Core" });
    await h.controller.start(); expect(h.capture).not.toHaveBeenCalled(); expect(h.controller.snapshot().error).toBe("Update Core");
  });
  it("pauses on capture and transcription failures without auto-retrying", async () => {
    const h = setup(); await h.controller.start(); h.options().onError(new Error("Microphone disconnected"));
    expect(h.controller.snapshot().error).toBe("Microphone disconnected");
    await h.controller.start(); h.api.transcribe.mockRejectedValueOnce(new Error("Local engine failed"));
    h.options().onUtterance("wav"); await settle(); expect(h.controller.snapshot().phase).toBe("paused");
    expect(h.send).not.toHaveBeenCalled();
  });
  it("does not restart or duplicate capture on repeated activation", async () => {
    const h = setup(); await Promise.all([h.controller.start(), h.controller.start()]); await h.controller.start();
    expect(h.capture).toHaveBeenCalledOnce();
  });
  it("stops for model/language changes, but keeps capture for visual intensity changes", async () => {
    const h = setup(); await h.controller.start(); h.controller.configure({ ...config, intensity: "subtle" });
    expect(h.stop).not.toHaveBeenCalled(); h.controller.configure({ ...config, language: "es" });
    expect(h.stop).toHaveBeenCalledOnce(); expect(h.controller.snapshot().enabled).toBe(false);
  });
  it.each(["aurora", "tide", "ember", "prism", "signal"] as const)("keeps capture and in-flight transcription intact when choosing %s", async waveStyle => {
    const h = setup();
    const pending = deferred<typeof result>();
    h.api.transcribe.mockReturnValueOnce(pending.promise);
    await h.controller.start();
    h.options().onUtterance("wav");
    h.controller.configure({ ...config, waveStyle });
    expect(h.stop).not.toHaveBeenCalled();
    expect(h.api.cancel).not.toHaveBeenCalled();
    expect(h.options().signal.aborted).toBe(false);
    expect(h.controller.snapshot()).toMatchObject({ enabled: true, phase: "processing", config: { waveStyle } });
    pending.resolve(result); await settle();
    expect(h.capture).toHaveBeenCalledOnce();
    expect(h.api.transcribe).toHaveBeenCalledExactlyOnceWith({ requestId: "request-1", data: "wav", model: "base", language: "auto" });
    expect(h.send).toHaveBeenCalledExactlyOnceWith(result.text);
  });
  it.each([
    { task: "translate" }, { compute: "cpu" }, { prompt: "AgenC" }, { silenceDelay: 800 }, { sensitivity: "high" },
  ] as const)("cancels captured and in-flight work when processing preferences change: %j", async patch => {
    const h = setup();
    h.api.status.mockResolvedValue({ ...ready, optionsVersion: 1 });
    const pending = deferred<typeof result>();
    h.api.transcribe.mockReturnValueOnce(pending.promise);
    await h.controller.start();
    const previous = h.options();
    previous.onUtterance("first"); previous.onUtterance("second");
    h.controller.configure({ ...config, ...patch });
    pending.resolve(result); await settle();
    expect(h.stop).toHaveBeenCalledOnce();
    expect(previous.signal.aborted).toBe(true);
    expect(h.api.cancel).toHaveBeenCalledExactlyOnceWith("request-1");
    expect(h.send).not.toHaveBeenCalled();
    expect(h.api.transcribe).toHaveBeenCalledOnce();
    expect(h.controller.snapshot().enabled).toBe(false);
  });
  it("installs only on request and never activates the mic afterwards", async () => {
    const h = setup(); await h.controller.install();
    expect(h.api.install).toHaveBeenCalledExactlyOnceWith("base"); expect(h.capture).not.toHaveBeenCalled();
    expect(h.controller.snapshot()).toMatchObject({ enabled: false, installing: false });
  });
  it("shows safe native error copy without the Electron transport wrapper", async () => {
    const h = setup();
    h.api.install.mockRejectedValue(new Error("Error invoking remote method 'agenc:whisper:install': Error: WHISPER_DOWNLOAD_FAILED: Could not download the model."));
    await h.controller.install();
    expect(h.controller.snapshot()).toMatchObject({ downloadError: "Could not download the model.", error: null });
  });
});
