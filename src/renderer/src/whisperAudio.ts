/** Pure, bounded PCM processing for Whisper. No browser or microphone access. */
export const WHISPER_SAMPLE_RATE = 16_000;
export const WHISPER_MAX_SAMPLES = WHISPER_SAMPLE_RATE * 20;
const FRAME_SAMPLES = 160;
const PRE_ROLL_SAMPLES = WHISPER_SAMPLE_RATE / 5;
const TAIL_SAMPLES = WHISPER_SAMPLE_RATE * 0.3;
const MIN_SPEECH_SAMPLES = WHISPER_SAMPLE_RATE * 0.3;

function finiteSample(value: number): number {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

/** AC RMS rejects DC offsets as activity. The result is always in [0, 1]. */
export function whisperRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  let squares = 0;
  for (const value of samples) {
    const sample = finiteSample(value);
    sum += sample;
    squares += sample * sample;
  }
  return Math.sqrt(Math.max(0, squares / samples.length - (sum / samples.length) ** 2));
}

/** Streaming windowed-sinc low-pass resampler, including anti-alias filtering. */
export class WhisperPcmResampler {
  readonly #step: number;
  readonly #history = new Float32Array(63);
  readonly #filters: readonly Float32Array[];
  #inputIndex = -1;
  #nextOutput = 0;

  constructor(readonly inputRate: number) {
    if (!Number.isFinite(inputRate) || inputRate < 8_000 || inputRate > 192_000) {
      throw new Error("Unsupported microphone sample rate.");
    }
    this.#step = inputRate / WHISPER_SAMPLE_RATE;
    const cutoff = Math.min(1, WHISPER_SAMPLE_RATE / inputRate) * 0.9;
    this.#filters = inputRate === WHISPER_SAMPLE_RATE ? [] : Array.from({ length: 1024 }, (_, phase) => {
      const filter = new Float32Array(this.#history.length);
      let total = 0;
      for (let tap = 0; tap < filter.length; tap += 1) {
        const distance = tap - 31 - phase / 1024;
        const sinc = Math.abs(distance) < 1e-8 ? cutoff : Math.sin(Math.PI * cutoff * distance) / (Math.PI * distance);
        const window = 0.42 - 0.5 * Math.cos(2 * Math.PI * tap / 62) + 0.08 * Math.cos(4 * Math.PI * tap / 62);
        filter[tap] = sinc * window;
        total += filter[tap];
      }
      for (let tap = 0; tap < filter.length; tap += 1) filter[tap] /= total;
      return filter;
    });
  }

  push(input: Float32Array): Float32Array {
    if (this.inputRate === WHISPER_SAMPLE_RATE) return input.map(finiteSample);
    const output = new Float32Array(Math.ceil(input.length / this.#step) + 1);
    let count = 0;
    for (const value of input) {
      this.#inputIndex += 1;
      this.#history[this.#inputIndex % this.#history.length] = finiteSample(value);
      while (this.#nextOutput <= this.#inputIndex + 1e-8) {
        const fraction = Math.max(0, Math.min(1023, Math.round((this.#inputIndex - this.#nextOutput) * 1024)));
        const filter = this.#filters[fraction];
        let sample = 0;
        for (let tap = 0; tap < filter.length; tap += 1) {
          const index = this.#inputIndex - tap;
          if (index >= 0) sample += this.#history[index % this.#history.length] * filter[tap];
        }
        output[count++] = finiteSample(sample);
        this.#nextOutput += this.#step;
      }
    }
    return output.subarray(0, count);
  }
}

export type WhisperSensitivity = "low" | "normal" | "high";

export interface WhisperSegmenterOptions {
  readonly onUtterance: (samples: Float32Array) => void;
  /** Changes in the same energy-based voice classification used for segmentation. */
  readonly onSpeechActivity?: (active: boolean) => void;
  readonly pauseMs?: number;
  readonly sensitivity?: WhisperSensitivity;
}

/** Energy-based utterance boundaries measured in samples, independent of UI timers. */
export class WhisperUtteranceSegmenter {
  readonly #pauseSamples: number;
  readonly #thresholdScale: number;
  readonly #onUtterance: (samples: Float32Array) => void;
  readonly #onSpeechActivity: ((active: boolean) => void) | undefined;
  readonly #frame = new Float32Array(FRAME_SAMPLES);
  readonly #preRoll = new Float32Array(PRE_ROLL_SAMPLES);
  readonly #utterance = new Float32Array(WHISPER_MAX_SAMPLES);
  #frameLength = 0;
  #preRollLength = 0;
  #preRollCursor = 0;
  #utteranceLength = 0;
  #voicedSamples = 0;
  #silentSamples = 0;
  #lastVoiceEnd = 0;
  #continuationPending = false;
  #continuationSilenceSamples = 0;
  #speechActive = false;

  constructor(options: WhisperSegmenterOptions) {
    this.#onUtterance = options.onUtterance;
    this.#onSpeechActivity = options.onSpeechActivity;
    const pauseMs = Number.isFinite(options.pauseMs) ? Math.max(400, Math.min(3_000, options.pauseMs!)) : 1_200;
    this.#pauseSamples = Math.ceil(pauseMs / 10) * FRAME_SAMPLES;
    // Sensitivity changes energy thresholds, not the microphone's hardware gain.
    this.#thresholdScale = options.sensitivity === "low" ? 1.6 : options.sensitivity === "high" ? 0.6 : 1;
  }

  push(samples: Float32Array): void {
    for (const sample of samples) {
      this.#frame[this.#frameLength++] = finiteSample(sample);
      if (this.#frameLength !== FRAME_SAMPLES) continue;
      this.#frameLength = 0;
      this.#acceptFrame();
    }
  }

  /** An explicit Stop in dictation may keep the last words. An abort never does. */
  finishDraft(): void {
    if (this.#frameLength > 0) {
      this.#frame.fill(0, this.#frameLength);
      this.#frameLength = 0;
      this.#acceptFrame();
    }
    const length = Math.min(this.#utteranceLength, this.#lastVoiceEnd + TAIL_SAMPLES);
    const last = this.#voicedSamples >= MIN_SPEECH_SAMPLES ? this.#utterance.slice(0, length) : null;
    this.reset();
    if (last !== null) this.#onUtterance(last);
  }

  /** Discard every buffered sample. Stopping never submits a partial utterance. */
  reset(): void {
    this.#frameLength = 0;
    this.#preRollLength = 0;
    this.#preRollCursor = 0;
    this.#continuationPending = false;
    this.#continuationSilenceSamples = 0;
    this.#clearUtterance();
    this.#frame.fill(0);
    this.#preRoll.fill(0);
    this.#utterance.fill(0);
    this.#setSpeechActive(false);
  }

  #setSpeechActive(active: boolean): void {
    if (active === this.#speechActive) return;
    this.#speechActive = active;
    this.#onSpeechActivity?.(active);
  }

  #acceptFrame(): void {
    const threshold = (this.#utteranceLength > 0 || this.#continuationPending ? 0.008 : 0.012) * this.#thresholdScale;
    const voiced = whisperRms(this.#frame) >= threshold;
    this.#setSpeechActive(voiced);
    if (!voiced && this.#utteranceLength === 0 && this.#continuationPending) {
      this.#continuationSilenceSamples += this.#frame.length;
      if (this.#continuationSilenceSamples >= this.#pauseSamples) this.#continuationPending = false;
    }
    if (voiced && this.#utteranceLength === 0) {
      // A short final syllable after a maximum-length split is already part of
      // confirmed speech; do not discard it as a new short noise.
      if (this.#continuationPending) this.#voicedSamples = MIN_SPEECH_SAMPLES;
      this.#continuationPending = false;
      const start = (this.#preRollCursor - this.#preRollLength + this.#preRoll.length) % this.#preRoll.length;
      for (let index = 0; index < this.#preRollLength; index += 1) {
        this.#utterance[this.#utteranceLength++] = this.#preRoll[(start + index) % this.#preRoll.length];
      }
    }
    if (this.#utteranceLength > 0 || voiced) {
      this.#utterance.set(this.#frame, this.#utteranceLength);
      this.#utteranceLength += this.#frame.length;
      if (voiced) {
        this.#voicedSamples += this.#frame.length;
        this.#silentSamples = 0;
        this.#lastVoiceEnd = this.#utteranceLength;
      } else {
        this.#silentSamples += this.#frame.length;
      }
    }
    for (const sample of this.#frame) {
      this.#preRoll[this.#preRollCursor] = sample;
      this.#preRollCursor = (this.#preRollCursor + 1) % this.#preRoll.length;
      this.#preRollLength = Math.min(this.#preRollLength + 1, this.#preRoll.length);
    }
    const atLimit = this.#utteranceLength >= this.#utterance.length;
    if (atLimit || this.#silentSamples >= this.#pauseSamples) {
      const length = atLimit ? this.#utteranceLength : Math.min(this.#utteranceLength, this.#lastVoiceEnd + TAIL_SAMPLES);
      const utterance = this.#voicedSamples >= MIN_SPEECH_SAMPLES ? this.#utterance.slice(0, length) : null;
      this.#clearUtterance();
      this.#continuationPending = atLimit && utterance !== null;
      this.#continuationSilenceSamples = 0;
      // Keep 200ms overlap at the maximum boundary so split words retain context.
      if (utterance !== null) this.#onUtterance(utterance);
    }
  }

  #clearUtterance(): void {
    this.#utteranceLength = 0;
    this.#voicedSamples = 0;
    this.#silentSamples = 0;
    this.#lastVoiceEnd = 0;
  }
}

/** Standard little-endian RIFF/WAVE, PCM signed 16-bit, mono, 16000Hz. */
export function encodeWhisperWav(samples: Float32Array): Uint8Array {
  if (samples.length > WHISPER_MAX_SAMPLES) throw new Error("Whisper utterance exceeds 20 seconds.");
  const result = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(result.buffer);
  const text = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) result[offset + index] = value.charCodeAt(index);
  };
  text(0, "RIFF");
  view.setUint32(4, result.length - 8, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, WHISPER_SAMPLE_RATE, true);
  view.setUint32(28, WHISPER_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = finiteSample(samples[index]);
    view.setInt16(44 + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return result;
}

export function whisperWavBase64(samples: Float32Array): string {
  const bytes = encodeWhisperWav(samples);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}
