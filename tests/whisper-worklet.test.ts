import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

interface FakeProcessor {
  readonly port: {
    readonly postMessage: ReturnType<typeof vi.fn>;
    onmessage: (event: { data: string }) => void;
  };
  readonly process: (inputs: Float32Array[][], outputs?: Float32Array[][]) => boolean;
}

function processor(): FakeProcessor {
  let Constructor!: new () => FakeProcessor;
  runInNewContext(readFileSync(new URL("../src/renderer/src/whisper-capture.worklet.js", import.meta.url), "utf8"), {
    Float32Array,
    AudioWorkletProcessor: class { port = { postMessage: vi.fn(), onmessage: () => {} }; },
    registerProcessor: (name: string, implementation: new () => FakeProcessor) => {
      expect(name).toBe("agenc-whisper-capture");
      Constructor = implementation;
    },
  });
  return new Constructor();
}

describe("Whisper audio worklet with synthetic blocks", () => {
  it("downmixes every channel to mono and never fills the playback output", () => {
    const worklet = processor();
    const output = new Float32Array(128);
    const input = [new Float32Array(128).fill(0.1), new Float32Array(128).fill(0.3)];
    for (let index = 0; index < 8; index += 1) expect(worklet.process([input], [[output]])).toBe(true);
    expect(worklet.port.postMessage).toHaveBeenCalledOnce();
    const message = worklet.port.postMessage.mock.calls[0][0];
    expect(message.type).toBe("pcm");
    expect(message.samples.length).toBe(1024);
    expect(message.samples[0]).toBeCloseTo(0.2);
    expect(output.every((sample) => sample === 0)).toBe(true);
  });

  it("bounds unacknowledged audio and reports overrun instead of silently dropping speech", () => {
    const worklet = processor();
    const input = [[new Float32Array(1024)]];
    for (let index = 0; index < 8; index += 1) expect(worklet.process(input)).toBe(true);
    expect(worklet.process(input)).toBe(false);
    expect(worklet.port.postMessage).toHaveBeenCalledTimes(9);
    expect(worklet.port.postMessage).toHaveBeenLastCalledWith({ type: "overrun" });
    expect(worklet.process(input)).toBe(false);
    expect(worklet.port.postMessage).toHaveBeenCalledTimes(9);
  });

  it("acknowledges consumed buffers and discards partial samples on stop", () => {
    const worklet = processor();
    const input = [[new Float32Array(1024)]];
    for (let index = 0; index < 24; index += 1) {
      expect(worklet.process(input)).toBe(true);
      worklet.port.onmessage({ data: "ack" });
    }
    expect(worklet.port.postMessage).toHaveBeenCalledTimes(24);
    worklet.process([[new Float32Array(128)]]);
    worklet.port.onmessage({ data: "stop" });
    expect(worklet.process(input)).toBe(false);
    expect(worklet.port.postMessage).toHaveBeenCalledTimes(24);
  });
});
