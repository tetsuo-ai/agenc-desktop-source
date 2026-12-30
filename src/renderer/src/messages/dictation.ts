import type { MessageSpeech } from "../../../shared/messages.js";
import type { WhisperCapture } from "../whisperCapture.js";

export type Phase = "idle" | "starting" | "listening" | "transcribing";

// A single microphone activation owns one draft, never a Send action.
export function dictation(api: MessageSpeech | undefined, current: () => boolean,
    change: (phase: Phase, error?: string) => void, insert: (text: string) => void) {
  let phase: Phase = "idle";
  let recording: WhisperCapture | undefined;
  let controller: AbortController | undefined;
  let timer: number | undefined;
  let speaking = false;
  let spokenAt: number | null = null;
  function release() {
    speaking = false;
    spokenAt = null;
    window.clearTimeout(timer);
    controller?.abort();
    recording = undefined;
  }
  function stop(error?: string) {
    if (!controller) return;
    release();
    controller = undefined;
    api?.cancel();
    change(phase = "idle", error);
  }
  const cancel = () => stop();
  const off = api?.onInterrupt(cancel);
  function finish() {
    if (!recording || phase !== "listening") return cancel();
    recording.flushDraft();
    if (phase === "listening") stop("No speech detected. Try again.");
  }
  async function toggle() {
    if (phase !== "idle") return finish();
    if (!api || !current()) return;
    const run = controller = new AbortController();
    const active = () => controller === run && current();
    change(phase = "starting");
    try {
      const status = await api.start();
      if (run !== controller) return;
      if (!current()) return cancel();
      if (status !== "ready") return stop(status === "model" ?
        "Download a model in Settings > Whisper, then turn on Whisper again." :
        "Local Whisper is unavailable. Check your connection to AgenC Core.");
      const { startWhisperCapture } = await import("../whisperCapture.js");
      if (run !== controller) return;
      if (!current()) return cancel();
      const capture = await startWhisperCapture({
        signal: run.signal, pauseMs: 650, onLevel: () => {},
        onSpeechActivity(active) {
          if (controller !== run) return;
          speaking = active;
          if (active) spokenAt = performance.now();
        },
        onError: () => { if (controller === run) stop("Microphone disconnected. Try again."); },
        onUtterance(data) {
          if (controller !== run || phase === "transcribing") return;
          if (!current()) return cancel();
          change(phase = "transcribing");
          // Stop the tracks immediately, before waiting for recognition.
          release();
          void api.transcribe(data).then(text => {
            if (controller !== run) return;
            if (!current()) return cancel();
            if (!text?.trim()) return stop("Could not transcribe that. Try again.");
            stop();
            insert(text);
          }).catch(() => { if (controller === run) stop("Could not transcribe that. Try again."); });
        },
      });
      if (!active()) {
        void capture.stop();
        if (controller === run) cancel();
        return;
      }
      recording = capture;
      change(phase = "listening");
      timer = window.setTimeout(finish, 20_000);
    } catch {
      if (controller === run) stop("Could not start the microphone. Check microphone access for AgenC.");
    }
  }
  // What the voice detection hears, for the wave.
  const speech = { active: () => speaking, lastAt: () => spokenAt };
  return { toggle, cancel, speech, dispose() { off?.(); cancel(); } };
}
