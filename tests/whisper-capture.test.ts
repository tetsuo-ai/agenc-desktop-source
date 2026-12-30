import { afterEach, describe, expect, it, vi } from "vitest";
import { startWhisperCapture } from "../src/renderer/src/whisperCapture.js";

function fixture() {
  const tracks = [{ stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }];
  const stream = { getTracks: () => tracks };
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const context = {
    state: "running", sampleRate: 16_000, destination: {},
    resume: vi.fn(async () => {}), close: vi.fn(async () => {}),
    audioWorklet: { addModule: vi.fn(async () => {}) }, createMediaStreamSource: vi.fn(() => source),
  };
  const node = {
    connect: vi.fn(), disconnect: vi.fn(), onprocessorerror: null as null | (() => void),
    port: { postMessage: vi.fn(), close: vi.fn(), onmessage: null as null | ((event: { data: unknown }) => void) },
  };
  const getUserMedia = vi.fn(async () => stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  // Called with `new`, so these are functions and not arrows.
  vi.stubGlobal("AudioContext", vi.fn(function () { return context; }));
  vi.stubGlobal("AudioWorkletNode", vi.fn(function () { return node; }));
  const options = { onUtterance: vi.fn(), onLevel: vi.fn(), onSpeechActivity: vi.fn(), onError: vi.fn() };
  return { tracks, stream, source, context, node, getUserMedia, options };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("Whisper capture lifecycle with fake devices", () => {
  it("does not request a microphone before an explicit start, and cleans up idempotently", async () => {
    const mock = fixture();
    expect(mock.getUserMedia).not.toHaveBeenCalled();
    const capture = await startWhisperCapture(mock.options);
    expect(mock.getUserMedia).toHaveBeenCalledOnce();
    expect(mock.context.audioWorklet.addModule).toHaveBeenCalledOnce();
    expect(mock.source.connect).toHaveBeenCalledWith(mock.node);
    await capture.stop();
    await capture.stop();
    expect(mock.tracks[0].stop).toHaveBeenCalledOnce();
    expect(mock.context.close).toHaveBeenCalledOnce();
    expect(mock.node.port.onmessage).toBeNull();
    expect(mock.options.onUtterance).not.toHaveBeenCalled();
    expect(mock.options.onLevel).toHaveBeenLastCalledWith(0);
    expect(mock.options.onSpeechActivity).toHaveBeenLastCalledWith(false);
  });

  it("rejects immediately when cancelled and cleans a late permission result", async () => {
    const mock = fixture();
    let grant!: (stream: typeof mock.stream) => void;
    mock.getUserMedia.mockImplementation(() => new Promise((resolve) => { grant = resolve; }));
    const abort = new AbortController();
    const pending = startWhisperCapture({ ...mock.options, signal: abort.signal });
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(mock.context.close).toHaveBeenCalledOnce();
    grant(mock.stream);
    await Promise.resolve();
    expect(mock.tracks[0].stop).toHaveBeenCalledOnce();
    expect(mock.context.audioWorklet.addModule).not.toHaveBeenCalled();
  });

  it("does not request access for a previously aborted activation", async () => {
    const mock = fixture();
    const abort = new AbortController();
    abort.abort();
    await expect(startWhisperCapture({ ...mock.options, signal: abort.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(mock.getUserMedia).not.toHaveBeenCalled();
  });

  it("releases acquired tracks when cancelled while the worklet is loading", async () => {
    const mock = fixture();
    let loaded!: () => void;
    mock.context.audioWorklet.addModule.mockImplementation(() => new Promise((resolve) => { loaded = resolve; }));
    const abort = new AbortController();
    const pending = startWhisperCapture({ ...mock.options, signal: abort.signal });
    await vi.waitFor(() => expect(mock.context.audioWorklet.addModule).toHaveBeenCalled());
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    loaded();
    expect(mock.tracks[0].stop).toHaveBeenCalledOnce();
    expect(mock.source.connect).not.toHaveBeenCalled();
  });

  it("returns an actionable permission denial and closes the audio context", async () => {
    const mock = fixture();
    mock.getUserMedia.mockRejectedValue(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }));
    await expect(startWhisperCapture(mock.options)).rejects.toThrow("Allow microphone access");
    expect(mock.context.close).toHaveBeenCalledOnce();
  });

  it("turns synthetic microphone PCM into WAVs and stops without submitting partial audio", async () => {
    const mock = fixture();
    const capture = await startWhisperCapture(mock.options);
    const send = (speech: boolean, blocks: number): void => {
      for (let block = 0; block < blocks; block += 1) {
        const samples = Float32Array.from({ length: 1024 }, (_, index) => speech ? 0.2 * Math.sin(2 * Math.PI * 440 * index / 16_000) : 0);
        mock.node.port.onmessage?.({ data: { type: "pcm", samples } });
      }
    };
    send(true, 8);
    send(false, 20);
    expect(mock.options.onUtterance).toHaveBeenCalledOnce();
    expect(Buffer.from(mock.options.onUtterance.mock.calls[0][0], "base64").subarray(0, 4).toString()).toBe("RIFF");
    expect(mock.options.onLevel).toHaveBeenCalledWith(expect.any(Number));
    send(true, 8);
    await capture.stop();
    send(false, 20);
    expect(mock.options.onUtterance).toHaveBeenCalledOnce();
  });

  it("forwards VAD transitions and clears activity on abort without accepting queued audio", async () => {
    const mock = fixture();
    const abort = new AbortController();
    const capture = await startWhisperCapture({ ...mock.options, signal: abort.signal });
    const queued = mock.node.port.onmessage;
    const speech = Float32Array.from({ length: 320 }, (_, index) => 0.2 * Math.sin(2 * Math.PI * 1000 * index / 16_000));
    const silence = new Float32Array(320);
    queued?.({ data: { type: "pcm", samples: silence } });
    expect(mock.options.onSpeechActivity).not.toHaveBeenCalled();
    queued?.({ data: { type: "pcm", samples: speech } });
    expect(mock.options.onSpeechActivity.mock.calls).toEqual([[true]]);
    queued?.({ data: { type: "pcm", samples: silence } });
    expect(mock.options.onSpeechActivity.mock.calls).toEqual([[true], [false]]);
    queued?.({ data: { type: "pcm", samples: speech } });
    abort.abort();
    expect(mock.options.onSpeechActivity.mock.calls).toEqual([[true], [false], [true], [false]]);
    queued?.({ data: { type: "pcm", samples: speech } });
    await capture.stop();
    expect(mock.options.onSpeechActivity.mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(mock.options.onUtterance).not.toHaveBeenCalled();
  });

  it("releases the microphone on processing failures and ignores queued audio", async () => {
    const mock = fixture();
    await startWhisperCapture(mock.options);
    const queued = mock.node.port.onmessage;
    mock.node.port.onmessage?.({ data: { type: "overrun" } });
    expect(mock.options.onError).toHaveBeenCalledOnce();
    expect(mock.tracks[0].stop).toHaveBeenCalledOnce();
    queued?.({ data: { type: "pcm", samples: new Float32Array(1024) } });
    expect(mock.options.onUtterance).not.toHaveBeenCalled();
    expect(mock.options.onSpeechActivity).toHaveBeenLastCalledWith(false);
  });

  it.each(["normal", "high"] as const)("applies %s sensitivity and the selected silence delay to actual PCM capture", async sensitivity => {
    const mock = fixture();
    const capture = await startWhisperCapture({ ...mock.options, sensitivity, pauseMs: 800 });
    const sendFrame = (speech: boolean): void => {
      const samples = Float32Array.from({ length: 320 }, (_, index) => speech ? 0.014 * Math.sin(2 * Math.PI * 440 * index / 16_000) : 0);
      mock.node.port.onmessage?.({ data: { type: "pcm", samples } });
    };
    for (let frame = 0; frame < 20; frame += 1) sendFrame(true);
    for (let frame = 0; frame < 39; frame += 1) sendFrame(false);
    expect(mock.options.onUtterance).not.toHaveBeenCalled();
    sendFrame(false);
    expect(mock.options.onUtterance).toHaveBeenCalledTimes(sensitivity === "high" ? 1 : 0);
    expect(mock.options.onError).not.toHaveBeenCalled();
    await capture.stop();
  });
});

it("flushes a deliberate draft once and never submits a cancelled recording", async () => {
  for (const flush of [true,false]) {
    const mock = fixture();
    const capture = await startWhisperCapture(mock.options);
    const samples = Float32Array.from({ length: 3072 }, (_,i) => Math.sin(i / 7) * .2);
    for (let i=0; i<3; ++i) mock.node.port.onmessage!({data:{type:"pcm",samples}});
    expect(mock.options.onUtterance).not.toHaveBeenCalled();
    if (flush) capture.flushDraft();
    await capture.stop();
    capture.flushDraft();
    expect(mock.options.onUtterance).toHaveBeenCalledTimes(flush ? 1 : 0);
    expect(mock.tracks[0].stop).toHaveBeenCalledOnce();
  }
});
