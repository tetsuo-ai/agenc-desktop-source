import captureWorkletUrl from "./whisper-capture.worklet.js?worker&url";
import { WhisperPcmResampler, WhisperUtteranceSegmenter, whisperRms, whisperWavBase64, type WhisperSensitivity } from "./whisperAudio.js";

export interface WhisperCaptureOptions {
  readonly onUtterance: (base64Wav: string) => void;
  /** Microphone AC RMS, between zero and one. */
  readonly onLevel: (level: number) => void;
  /** Actual segmenter activity, not microphone-open or transcription state. */
  readonly onSpeechActivity?: (active: boolean) => void;
  readonly onError: (error: Error) => void;
  readonly pauseMs?: number;
  readonly sensitivity?: WhisperSensitivity;
  readonly signal?: AbortSignal;
}

export interface WhisperCapture {
  /** Release the microphone and discard the current partial utterance. Idempotent. */
  readonly stop: () => Promise<void>;
  readonly flushDraft: () => void;
}

function abortError(): Error {
  const error = new Error("Whisper microphone capture was cancelled.");
  error.name = "AbortError";
  return error;
}

function captureError(error: unknown): Error {
  if (error instanceof Error && error.name === "AbortError") return error;
  const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new Error("Microphone access was denied. Allow microphone access for AgenC in System Settings, then try again.");
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return new Error("No microphone was found. Connect a microphone, then try again.");
  if (name === "NotReadableError" || name === "TrackStartError") return new Error("The microphone could not be opened. Check whether another app is using it, then try again.");
  return error instanceof Error ? error : new Error("Whisper could not start microphone capture.");
}

/** Call only from an explicit Whisper activation. Importing this module does nothing. */
export async function startWhisperCapture(options: WhisperCaptureOptions): Promise<WhisperCapture> {
  const { signal } = options;
  if (signal?.aborted) throw abortError();
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined") {
    throw new Error("Microphone capture is not available in this window.");
  }

  let stopped = false;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let node: AudioWorkletNode | undefined;
  let segmenter: WhisperUtteranceSegmenter | undefined;
  let stopping: Promise<void> | undefined;
  let rejectAbort!: (error: Error) => void;
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });

  const stop = (): Promise<void> => {
    if (stopping !== undefined) return stopping;
    stopped = true;
    let finish!: () => void;
    // Assign first: even a callback that calls stop() again shares this cleanup.
    stopping = new Promise<void>((resolve) => { finish = resolve; });
    signal?.removeEventListener("abort", onAbort);
    if (node !== undefined) {
      node.port.onmessage = null;
      node.onprocessorerror = null;
      try { node.port.postMessage("stop"); } catch { /* A terminated worklet can already have a closed port. */ }
      try { node.port.close(); } catch { /* Continue releasing device resources. */ }
      try { node.disconnect(); } catch { /* Already disconnected. */ }
    }
    try { source?.disconnect(); } catch { /* Already disconnected. */ }
    for (const track of stream?.getTracks() ?? []) {
      track.removeEventListener("ended", onEnded);
      track.stop();
    }
    segmenter?.reset();
    try { options.onLevel(0); } catch { /* Cleanup must survive consumer errors. */ }
    try { options.onSpeechActivity?.(false); } catch { /* Cleanup must survive consumer errors. */ }
    if (context === undefined || context.state === "closed") finish();
    else {
      try { void context.close().then(finish, finish); } catch { finish(); }
    }
    return stopping;
  };
  const fail = (error: Error): void => {
    if (stopped) return;
    void stop();
    try { options.onError(error); } catch { /* A consumer error must not retain the microphone. */ }
  };
  const onAbort = (): void => { rejectAbort(abortError()); void stop(); };
  const onEnded = (): void => { fail(new Error("The microphone was disconnected. Reconnect it and enable Whisper again.")); };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    context = new AudioContext({ latencyHint: "interactive" });
    if (!context.audioWorklet) throw new Error("Audio worklet capture is not available in this window.");
    // Permission prompts cannot be aborted. Always stop a stream that resolves late.
    const acquisition = navigator.mediaDevices.getUserMedia({
      video: false,
      audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }).then((acquired) => {
      if (stopped || signal?.aborted) {
        for (const track of acquired.getTracks()) track.stop();
        throw abortError();
      }
      stream = acquired;
      return acquired;
    });
    await Promise.race([Promise.all([acquisition, context.resume()]), aborted]);
    if (stopped || signal?.aborted) throw abortError();
    await Promise.race([context.audioWorklet.addModule(captureWorkletUrl), aborted]);
    if (stopped || signal?.aborted) throw abortError();
    if (stream!.getTracks().some((track) => track.readyState === "ended")) {
      throw new Error("The microphone was disconnected. Reconnect it and enable Whisper again.");
    }

    const resampler = new WhisperPcmResampler(context.sampleRate);
    segmenter = new WhisperUtteranceSegmenter({
      pauseMs: options.pauseMs,
      sensitivity: options.sensitivity,
      onSpeechActivity: active => { if (!stopped) options.onSpeechActivity?.(active); },
      onUtterance: (samples) => { if (!stopped) options.onUtterance(whisperWavBase64(samples)); },
    });
    node = new AudioWorkletNode(context, "agenc-whisper-capture", {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit",
    });
    node.onprocessorerror = () => fail(new Error("Microphone processing stopped unexpectedly. Enable Whisper again to retry."));
    node.port.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (stopped) return;
      try {
        if (typeof data !== "object" || data === null || !("type" in data)) return;
        if (data.type === "overrun") {
          fail(new Error("Whisper could not keep up with microphone audio. Enable it again when the app is responsive."));
          return;
        }
        if (data.type !== "pcm" || !("samples" in data) || !(data.samples instanceof Float32Array) || data.samples.length > 4096) return;
        const samples = resampler.push(data.samples);
        options.onLevel(whisperRms(samples));
        if (!stopped) segmenter?.push(samples);
      } catch (error) {
        fail(captureError(error));
      } finally {
        if (!stopped) node?.port.postMessage("ack");
      }
    };
    source = context.createMediaStreamSource(stream!);
    for (const track of stream!.getTracks()) track.addEventListener("ended", onEnded, { once: true });
    source.connect(node);
    node.connect(context.destination);
    return { stop, flushDraft: () => { if (!stopped) segmenter?.finishDraft(); } };
  } catch (error) {
    await stop();
    throw captureError(error);
  }
}
