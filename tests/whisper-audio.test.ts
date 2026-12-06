import { describe, expect, it } from "vitest";
import {
  WHISPER_MAX_SAMPLES, WHISPER_SAMPLE_RATE, WhisperPcmResampler,
  WhisperUtteranceSegmenter, encodeWhisperWav, whisperRms, whisperWavBase64,
} from "../src/renderer/src/whisperAudio.js";

function tone(ms: number, rate = WHISPER_SAMPLE_RATE, frequency = 440, amplitude = 0.2): Float32Array {
  return Float32Array.from({ length: Math.round(ms * rate / 1000) }, (_, index) => amplitude * Math.sin(2 * Math.PI * frequency * index / rate));
}
function silence(ms: number): Float32Array { return new Float32Array(ms * 16); }
function concatenate(chunks: readonly Float32Array[]): Float32Array {
  const result = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let position = 0;
  for (const chunk of chunks) { result.set(chunk, position); position += chunk.length; }
  return result;
}
function feed(segmenter: WhisperUtteranceSegmenter, samples: Float32Array, block = 137): void {
  for (let offset = 0; offset < samples.length; offset += block) segmenter.push(samples.subarray(offset, offset + block));
}

describe("Whisper PCM resampling", () => {
  it.each([44_100, 48_000, 96_000, 16_000, 8_000])("produces 16kHz audio continuously from %iHz", (rate) => {
    const pcm = tone(1000, rate, 1000);
    const whole = new WhisperPcmResampler(rate).push(pcm);
    const streaming = new WhisperPcmResampler(rate);
    const chunks = [];
    for (let offset = 0; offset < pcm.length; offset += 131) chunks.push(streaming.push(pcm.subarray(offset, offset + 131)));
    const combined = concatenate(chunks);
    expect(Math.abs(whole.length - 16_000)).toBeLessThanOrEqual(1);
    expect(combined).toEqual(whole);
    expect(whisperRms(whole.subarray(100))).toBeCloseTo(0.2 / Math.sqrt(2), 2);
  });

  it("filters frequencies above the output Nyquist instead of aliasing them into speech", () => {
    const signal = new WhisperPcmResampler(48_000).push(tone(1000, 48_000, 12_000, 0.5));
    expect(whisperRms(signal.subarray(100))).toBeLessThan(0.005);
  });

  it("sanitizes invalid samples and rejects unsupported sample rates", () => {
    expect(new WhisperPcmResampler(16_000).push(Float32Array.of(NaN, Infinity, -Infinity, -3, 3))).toEqual(Float32Array.of(0, 0, 0, -1, 1));
    expect(() => new WhisperPcmResampler(NaN)).toThrow("sample rate");
    expect(() => new WhisperPcmResampler(0)).toThrow("sample rate");
  });
});

describe("Whisper utterance boundaries", () => {
  it("reports voice transitions with the segmenter's existing onset and continuation thresholds", () => {
    const activity: boolean[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ onUtterance: () => {}, onSpeechActivity: active => activity.push(active) });
    feed(segmenter, silence(20));
    // RMS is about 0.01: below onset (0.012), above continuation (0.008).
    feed(segmenter, tone(20, 16_000, 1000, 0.014));
    expect(activity).toEqual([]);
    feed(segmenter, tone(40, 16_000, 1000, 0.2));
    expect(activity).toEqual([true]);
    feed(segmenter, tone(40, 16_000, 1000, 0.014));
    expect(activity).toEqual([true]);
    feed(segmenter, silence(10));
    expect(activity).toEqual([true, false]);
    feed(segmenter, silence(40));
    expect(activity).toEqual([true, false]);
    feed(segmenter, tone(20));
    segmenter.reset();
    segmenter.reset();
    expect(activity).toEqual([true, false, true, false]);
  });

  it.each(["low", "normal", "high"] as const)("uses %s sensitivity for speech activity, including DC rejection", sensitivity => {
    const activity: boolean[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ sensitivity, onUtterance: () => {}, onSpeechActivity: active => activity.push(active) });
    feed(segmenter, new Float32Array(1600).fill(0.5));
    expect(activity).toEqual([]);
    feed(segmenter, tone(40, 16_000, 1000, 0.014));
    expect(activity).toEqual(sensitivity === "high" ? [true] : []);
    feed(segmenter, silence(20));
    expect(activity).toEqual(sensitivity === "high" ? [true, false] : []);
  });

  it.each([800, 1200, 2000])("waits the configured %ims silence delay, measured in audio samples", pauseMs => {
    const emitted: Float32Array[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ pauseMs, onUtterance: audio => emitted.push(audio) });
    feed(segmenter, tone(400));
    feed(segmenter, silence(pauseMs - 10));
    expect(emitted).toHaveLength(0);
    feed(segmenter, silence(10));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].length).toBe(700 * 16);
  });

  it.each([
    { sensitivity: "low", amplitude: 0.014, expected: 0 },
    { sensitivity: "normal", amplitude: 0.014, expected: 0 },
    { sensitivity: "high", amplitude: 0.014, expected: 1 },
    { sensitivity: "low", amplitude: 0.022, expected: 0 },
    { sensitivity: "normal", amplitude: 0.022, expected: 1 },
    { sensitivity: "low", amplitude: 0.04, expected: 1 },
  ] as const)("uses $sensitivity energy sensitivity for amplitude $amplitude", ({ sensitivity, amplitude, expected }) => {
    const emitted: Float32Array[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ sensitivity, onUtterance: audio => emitted.push(audio) });
    const input = tone(400, 16_000, 440, amplitude);
    feed(segmenter, input);
    feed(segmenter, silence(1200));
    expect(emitted).toHaveLength(expected);
    // Sensitivity changes admission, never amplifies or rewrites the PCM.
    if (expected > 0) expect(emitted[0].subarray(0, input.length)).toEqual(input);
  });

  it("keeps pre-roll and word endings, and waits for the complete silence interval", () => {
    const emitted: Float32Array[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ onUtterance: (audio) => emitted.push(audio) });
    feed(segmenter, silence(500));
    feed(segmenter, tone(500));
    feed(segmenter, silence(1190));
    expect(emitted).toHaveLength(0);
    feed(segmenter, silence(10));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].length).toBe(16_000); // 200ms pre-roll + 500ms voice + 300ms ending.
    expect(whisperRms(emitted[0].subarray(0, 3200))).toBe(0);
    expect(whisperRms(emitted[0].subarray(3200, 11200))).toBeGreaterThan(0.1);
  });

  it("rejects silence, DC, quiet background noise, and very short noises", () => {
    const emitted: Float32Array[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ onUtterance: (audio) => emitted.push(audio) });
    feed(segmenter, silence(30_000));
    feed(segmenter, new Float32Array(32_000).fill(0.5));
    feed(segmenter, tone(2000, 16_000, 600, 0.004));
    feed(segmenter, tone(200));
    feed(segmenter, silence(2000));
    expect(emitted).toHaveLength(0);
  });

  it("preserves quiet syllables and pauses within one utterance", () => {
    const emitted: Float32Array[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ onUtterance: (audio) => emitted.push(audio) });
    feed(segmenter, tone(350));
    feed(segmenter, silence(700));
    feed(segmenter, tone(350, 16_000, 440, 0.013));
    feed(segmenter, silence(1200));
    expect(emitted).toHaveLength(1);
    expect(emitted[0].length).toBe(1700 * 16);
  });

  it("emits every utterance in order and discards buffered speech on stop/reset", () => {
    const emitted: Float32Array[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ pauseMs: 500, onUtterance: (audio) => emitted.push(audio) });
    feed(segmenter, tone(400));
    feed(segmenter, silence(500));
    feed(segmenter, tone(600));
    feed(segmenter, silence(500));
    expect(emitted).toHaveLength(2);
    expect(emitted[0].length).toBe(700 * 16);
    expect(emitted[1].length).toBe(1100 * 16);
    feed(segmenter, tone(400));
    segmenter.reset();
    feed(segmenter, silence(2000));
    expect(emitted).toHaveLength(2);
  });

  it("bounds continuous speech to 20s chunks with context overlap and no dropped tail", () => {
    const emitted: Float32Array[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ onUtterance: (audio) => emitted.push(audio) });
    feed(segmenter, tone(45_000), 1024);
    feed(segmenter, silence(1200));
    expect(emitted).toHaveLength(3);
    expect(emitted[0].length).toBe(WHISPER_MAX_SAMPLES);
    expect(emitted[1].length).toBe(WHISPER_MAX_SAMPLES);
    expect(emitted[2].length).toBe(5700 * 16);
    expect(emitted.every((audio) => audio.length <= WHISPER_MAX_SAMPLES)).toBe(true);
    expect(whisperRms(emitted[1].subarray(0, 3200))).toBeGreaterThan(0.1);
  });

  it("measures boundaries in samples consistently across input block sizes", () => {
    const audio = concatenate([silence(210), tone(450), silence(600), tone(340), silence(1400)]);
    const run = (block: number): Float32Array[] => {
      const output: Float32Array[] = [];
      feed(new WhisperUtteranceSegmenter({ onUtterance: (samples) => output.push(samples) }), audio, block);
      return output;
    };
    expect(run(128)).toEqual(run(1024));
    expect(run(1)).toEqual(run(441));
  });

  it("retains a short final syllable after a 20s split without duplicating a silence-only tail", () => {
    const emitted: Float32Array[] = [];
    const segmenter = new WhisperUtteranceSegmenter({ onUtterance: (audio) => emitted.push(audio) });
    feed(segmenter, tone(20_100));
    feed(segmenter, silence(1200));
    expect(emitted).toHaveLength(2);
    expect(emitted[1].length).toBe(600 * 16);
    feed(segmenter, tone(100));
    feed(segmenter, silence(1200));
    expect(emitted).toHaveLength(2);

    const exact: Float32Array[] = [];
    const complete = new WhisperUtteranceSegmenter({ onUtterance: (audio) => exact.push(audio) });
    feed(complete, tone(20_000));
    feed(complete, silence(1500));
    expect(exact).toHaveLength(1);
    feed(complete, tone(100));
    feed(complete, silence(1200));
    expect(exact).toHaveLength(1);
  });
});

describe("Whisper WAV encoding", () => {
  it("writes mono PCM16 16kHz headers and signed, clipped little-endian samples", () => {
    const bytes = encodeWhisperWav(Float32Array.of(-2, -1, -0.5, 0, 0.5, 1, 2, NaN));
    const data = new DataView(bytes.buffer);
    const ascii = (offset: number, length: number): string => String.fromCharCode(...bytes.subarray(offset, offset + length));
    expect(ascii(0, 4)).toBe("RIFF");
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(ascii(36, 4)).toBe("data");
    expect(data.getUint32(4, true)).toBe(bytes.length - 8);
    expect(data.getUint16(20, true)).toBe(1);
    expect(data.getUint16(22, true)).toBe(1);
    expect(data.getUint32(24, true)).toBe(16_000);
    expect(data.getUint32(28, true)).toBe(32_000);
    expect(data.getUint16(32, true)).toBe(2);
    expect(data.getUint16(34, true)).toBe(16);
    expect(data.getUint32(40, true)).toBe(16);
    expect(Array.from({ length: 8 }, (_, index) => data.getInt16(44 + index * 2, true)))
      .toEqual([-32768, -32768, -16384, 0, 16384, 32767, 32767, 0]);
  });

  it("base64 round-trips the exact WAV without a data URL prefix", () => {
    const audio = tone(500);
    expect(Buffer.from(whisperWavBase64(audio), "base64")).toEqual(Buffer.from(encodeWhisperWav(audio)));
    expect(() => encodeWhisperWav(new Float32Array(WHISPER_MAX_SAMPLES + 1))).toThrow("20 seconds");
  });
});
