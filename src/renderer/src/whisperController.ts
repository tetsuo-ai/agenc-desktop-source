import type { WhisperConfig, WhisperPhase } from "./whisperMode.js";
import type { WhisperStatus, WhisperApi } from "../../shared/whisper.js";
import { WHISPER_DOWNLOAD_STALL_MS, whisperModelBytes, whisperModelInstalled, type WhisperDownloadProgress } from "./whisperDownload.js";

export interface WhisperRuntimeState {
  readonly enabled: boolean;
  readonly phase: WhisperPhase;
  readonly config: WhisperConfig;
  readonly starting: boolean;
  readonly error: string | null;
  readonly unsentText: string | null;
  readonly canRetryUnsent: boolean;
  readonly unsentDeliveryUncertain: boolean;
  readonly status: WhisperStatus | null;
  readonly checking: boolean;
  readonly installing: boolean;
  /** The download in flight from this window, while installing. */
  readonly download: WhisperDownloadProgress | null;
  /** Why the last download failed, until another one starts. */
  readonly downloadError: string | null;
  /**
   * What voice input says about the speech model where it is offered.
   * "missing": a start found the selected model not on this computer, so
   * nothing listened and nothing was made for it. "ready": the model then
   * finished downloading; the microphone still waits for the person.
   */
  readonly modelNotice: "missing" | "ready" | null;
}

export interface WhisperTarget {
  readonly key: string;
  /** Uses the ordinary chat admission/queue path, never a parallel send path. */
  readonly send: (text: string) => boolean;
  /** Production targets verify the selected chat provider before any capture. */
  readonly prepare?: () => Promise<void>;
}

export interface WhisperCaptureOptions {
  readonly onUtterance: (data: string) => void;
  readonly onLevel: (level: number) => void;
  readonly onSpeechActivity?: (active: boolean) => void;
  readonly onError: (error: Error) => void;
  readonly signal: AbortSignal;
  readonly pauseMs: number;
  readonly sensitivity: WhisperConfig["sensitivity"];
}

interface Dependencies {
  readonly api: () => WhisperApi;
  readonly armCapture?: () => Promise<void>;
  readonly capture: (options: WhisperCaptureOptions) => Promise<{ stop(): Promise<void> }>;
  readonly requestId: () => string;
  /** Same monotonic time origin as renderer animation timestamps. */
  readonly now?: () => number;
}

function errorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback;
  return message.replace(/^Error invoking remote method 'agenc:whisper:[a-z]+':\s*/u, "")
    .replace(/^Error:\s*/u, "").replace(/^(?:WHISPER_[A-Z_]+|REQUEST_CANCELLED):\s*/u, "");
}

/** One microphone, a bounded FIFO, and an immutable conversation per activation. */
export class WhisperController {
  private state: WhisperRuntimeState;
  private listeners = new Set<() => void>();
  private target: WhisperTarget | null = null;
  private epoch = 0;
  private abort: AbortController | null = null;
  private capture: { stop(): Promise<void> } | null = null;
  private pending: string[] = [];
  private request: string | null = null;
  private level = 0;
  private speechActive = false;
  private lastSpeechAt: number | null = null;
  private refresh: Promise<WhisperStatus | null> | null = null;
  private optionsVersion: 1 | undefined;
  private unsent: { text: string; targetKey: string; retryable: boolean; uncertain: boolean } | null = null;
  private stallTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: Dependencies, config: WhisperConfig) {
    this.state = { enabled: false, phase: "paused", config, starting: false,
      error: null, unsentText: null, canRetryUnsent: false, unsentDeliveryUncertain: false,
      status: null, checking: false, installing: false, download: null, downloadError: null, modelNotice: null };
  }

  readonly snapshot = (): WhisperRuntimeState => this.state;
  readonly getLevel = (): number => this.level;
  /** Sampled by the visual control without publishing high-frequency React state. */
  readonly getSpeechActive = (): boolean => this.speechActive;
  /** Retains short VAD events that begin and end between visual sampling frames. */
  readonly getLastSpeechAt = (): number | null => this.lastSpeechAt;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(patch: Partial<WhisperRuntimeState>): void {
    this.state = Object.freeze({ ...this.state, ...patch,
      unsentDeliveryUncertain: this.unsent?.uncertain === true,
      canRetryUnsent: this.unsent?.retryable === true && this.unsent.targetKey === this.target?.key });
    for (const listener of this.listeners) listener();
  }

  setTarget(target: WhisperTarget | null): void {
    const changed = this.target?.key !== target?.key;
    this.target = target;
    // Stop publishes synchronously. Observers must already see the new owner.
    if (changed) this.stop();
    const canRetry = this.unsent?.retryable === true && this.unsent.targetKey === target?.key;
    if (canRetry !== this.state.canRetryUnsent) this.publish({});
  }

  configure(config: WhisperConfig): void {
    const previous = this.state.config;
    if (config.model !== previous.model || config.language !== previous.language
      || config.task !== previous.task || config.compute !== previous.compute || config.prompt !== previous.prompt
      || config.silenceDelay !== previous.silenceDelay || config.sensitivity !== previous.sensitivity) this.stop();
    // A note about one model says nothing about another.
    this.publish(config.model === previous.model ? { config } : { config, modelNotice: null });
  }

  private release(): void {
    this.epoch += 1;
    this.abort?.abort();
    this.abort = null;
    const capture = this.capture;
    this.capture = null;
    void capture?.stop().catch(() => {});
    this.pending = [];
    this.level = 0;
    this.speechActive = false;
    this.lastSpeechAt = null;
    this.optionsVersion = undefined;
    const request = this.request;
    this.request = null;
    if (request !== null) void this.deps.api().cancel(request).catch(() => {});
  }

  stop(): void {
    this.release();
    if (this.state.enabled || this.state.starting) this.publish({ enabled: false, starting: false, phase: "paused" });
  }

  pause(): void {
    this.release();
    this.publish({ starting: false, phase: "paused" });
  }

  dismissError(): void { this.publish({ error: null }); }

  dismissModelNotice(): void { this.publish({ modelNotice: null }); }

  discardUnsent(): void {
    this.unsent = null;
    this.publish({ unsentText: null, error: null });
  }

  /** Explicit recovery only, and only after a known refusal in this connection. */
  retryUnsent(): boolean {
    const unsent = this.unsent;
    const target = this.target;
    if (!unsent?.retryable || target?.key !== unsent.targetKey) return false;
    const epoch = this.epoch;
    // Disable before notifying subscribers: re-entrant clicks cannot send twice.
    unsent.retryable = false;
    this.publish({ error: null });
    if (this.unsent !== unsent || this.epoch !== epoch || this.target?.key !== target.key) {
      if (this.unsent === unsent) { unsent.retryable = true; this.publish({}); }
      return false;
    }
    try {
      unsent.uncertain = true;
      const accepted = target.send(unsent.text);
      if (this.unsent === unsent) {
        if (accepted === true) this.discardUnsent();
        else if (accepted === false) {
          unsent.uncertain = false;
          unsent.retryable = true;
          this.publish({ error: "The chat is not ready yet. Your voice message is saved below." });
        } else this.publish({});
      }
      return accepted === true;
    } catch (error) {
      // A thrown handoff has an unknown outcome. Keep the text, never retry it.
      if (this.unsent === unsent) this.publish({ error: errorMessage(error, "Could not confirm delivery. Check the chat before sending again.") });
      return false;
    }
  }

  private fail(message: string): void {
    this.release();
    this.publish({ starting: false, phase: "paused", error: message });
  }

  async refreshStatus(): Promise<WhisperStatus | null> {
    if (this.refresh !== null) return this.refresh;
    this.publish({ checking: true });
    this.refresh = Promise.resolve().then(() => this.deps.api().status()).then(status => {
      this.publish({ status });
      return status;
    }).catch((error: unknown) => {
      this.publish({ error: errorMessage(error, "Cannot reach the local Whisper engine.") });
      return null;
    }).finally(() => { this.refresh = null; this.publish({ checking: false }); });
    return this.refresh;
  }

  /**
   * Whether voice can listen with the selected model, asked before anything is
   * made for it (a chat, from the welcome screen). A missing model raises the
   * note; an engine that cannot run says why, as a start would.
   */
  async modelReady(): Promise<boolean> {
    const status = await this.refreshStatus();
    if (status === null) return false;
    if (!status.available) {
      this.publish({ error: status.reason ?? "Whisper is unavailable. Check Whisper settings." });
      return false;
    }
    if (!whisperModelInstalled(status, this.state.config.model)) {
      this.publish({ modelNotice: "missing", error: null });
      return false;
    }
    return true;
  }

  private clearStall(): void {
    if (this.stallTimer !== undefined) clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
  }

  /** Bytes Core has written for the install in flight. */
  private measured(receivedBytes: number): void {
    const download = this.state.download;
    if (!this.state.installing || download === null) return;
    // The same count again, or a smaller one, is not progress: the stall clock keeps running.
    if (download.receivedBytes !== null && receivedBytes <= download.receivedBytes) return;
    this.clearStall();
    // With every byte in, Core is checking the file, not waiting on the network.
    if (download.totalBytes === null || receivedBytes < download.totalBytes) {
      this.stallTimer = setTimeout(() => {
        this.stallTimer = undefined;
        const current = this.state.download;
        if (this.state.installing && current !== null) this.publish({ download: { ...current, stalled: true } });
      }, WHISPER_DOWNLOAD_STALL_MS);
    }
    this.publish({ download: { ...download, receivedBytes, stalled: false } });
  }

  /**
   * Download the selected model, on the person's request only (Settings or the
   * note where voice is offered). Never starts the microphone afterwards.
   */
  async install(): Promise<void> {
    if (this.state.installing) return;
    this.stop();
    const model = this.state.config.model;
    this.publish({ installing: true, error: null, downloadError: null,
      download: { model, receivedBytes: null, totalBytes: whisperModelBytes(this.state.status, model), stalled: false } });
    const api = this.deps.api();
    // Subscribed only while this install is in flight, and a window runs one
    // install at a time, so every count belongs to this download.
    const unsubscribe = api.onInstallProgress?.(receivedBytes => this.measured(receivedBytes));
    try {
      const status = await api.install(model);
      if (whisperModelInstalled(status, model)) {
        this.publish({ status, ...(this.state.modelNotice === "missing" ? { modelNotice: "ready" as const } : {}) });
      } else {
        this.publish({ status, downloadError: "The speech model could not be checked after the download. Try again." });
      }
    } catch (error) {
      // Core deletes a failed download; the bridge already reduced the error to plain words.
      this.publish({ downloadError: errorMessage(error, "The speech model did not download. Check your connection and try again.") });
    } finally {
      unsubscribe?.();
      this.clearStall();
      this.publish({ installing: false, download: null });
    }
  }

  async start(): Promise<void> {
    if (this.state.starting || (this.state.enabled && this.state.phase !== "paused")) return;
    if (this.state.unsentText !== null) {
      this.publish({ error: "Your last voice message is still unsent. Recover it below before resuming." });
      return;
    }
    if (this.target === null) {
      this.publish({ error: "Open a conversation, then turn on Whisper from the toolbar." });
      return;
    }
    if (this.state.installing) return;
    this.release();
    const epoch = this.epoch;
    const targetKey = this.target.key;
    const abort = new AbortController();
    this.abort = abort;
    this.publish({ enabled: true, starting: true, phase: "paused", error: null });
    const current = (): boolean => this.epoch === epoch && this.target?.key === targetKey;
    try {
      await this.deps.armCapture?.();
      await this.target.prepare?.();
      if (!current()) return;
      const status = await this.refreshStatus();
      if (!current()) return;
      if (!status?.available) throw new Error(status?.reason ?? "Whisper is unavailable. Check Whisper settings.");
      const config = this.state.config;
      if (status.optionsVersion !== 1 && (config.task !== "transcribe" || config.compute !== "auto"
        || config.prompt !== "" || !["auto", "en", "es"].includes(config.language))) {
        throw new Error("Update Core to use these Whisper language or transcription options, or reset them in Whisper settings.");
      }
      if (!status.models.some(model => model.id === this.state.config.model && model.installed)) {
        // Not an error: nothing was said yet. The note where voice is offered
        // names the model and downloads it in one step.
        this.release();
        this.publish({ enabled: false, starting: false, phase: "paused", modelNotice: "missing" });
        return;
      }
      this.optionsVersion = status.optionsVersion;
      const capture = await this.deps.capture({
        signal: abort.signal,
        pauseMs: config.silenceDelay,
        sensitivity: config.sensitivity,
        onLevel: level => { if (current()) this.level = Math.min(1, Math.max(0, level)); },
        onSpeechActivity: active => {
          if (!current() || abort.signal.aborted) return;
          this.speechActive = active === true;
          if (this.speechActive) this.lastSpeechAt = this.deps.now?.() ?? performance.now();
        },
        onError: error => { if (current()) this.fail(error.message); },
        onUtterance: data => {
          if (!current()) return;
          if (this.pending.length >= 3) {
            this.fail("Whisper could not keep up. Listening paused; unfinished audio was discarded. Resume when ready.");
            return;
          }
          this.pending.push(data);
          void this.drain(epoch, targetKey);
        },
      });
      if (!current()) { await capture.stop(); return; }
      this.capture = capture;
      this.publish({ starting: false, phase: this.request === null ? "listening" : "processing", modelNotice: null });
    } catch (error) {
      if (current()) {
        this.fail(errorMessage(error, "Could not start the microphone."));
        this.publish({ enabled: false });
      }
    }
  }

  private async drain(epoch: number, targetKey: string): Promise<void> {
    if (this.request !== null) return;
    const current = (): boolean => this.epoch === epoch && this.target?.key === targetKey;
    while (current() && this.pending.length > 0) {
      const data = this.pending.shift();
      if (data === undefined) break;
      const requestId = this.deps.requestId();
      this.request = requestId;
      this.publish({ phase: "processing" });
      // Store notifications are synchronous and may navigate or stop capture.
      // Cancellation must win before any audio crosses the native bridge.
      if (!current()) return;
      try {
        const config = this.state.config;
        const result = await this.deps.api().transcribe({ requestId, data,
          model: config.model, language: config.language,
          ...(this.optionsVersion === 1 ? {
            task: config.task, compute: config.compute, ...(config.prompt ? { prompt: config.prompt } : {}),
          } : {}),
        });
        if (!current()) return;
        const text = result.text.trim();
        if (text !== "") {
          // Retain text if normal chat admission refuses it. Never auto-retry a send.
          const unsent = { text, targetKey, retryable: false, uncertain: false };
          this.unsent = unsent;
          this.publish({ unsentText: text });
          if (!current() || this.unsent !== unsent) return;
          unsent.uncertain = true;
          const accepted = this.target?.send(text);
          if (accepted !== true) {
            if (this.unsent === unsent) {
              unsent.retryable = accepted === false;
              unsent.uncertain = accepted !== false;
            }
            this.fail("The chat could not accept your voice message. It is saved below.");
            return;
          }
          if (this.unsent === unsent) this.discardUnsent();
        }
      } catch (error) {
        if (!current()) return;
        if (error instanceof Error && /\bWHISPER_MODEL_UNAVAILABLE\b/u.test(error.message)) {
          // The model left the disk under a running session. Say it the way a
          // start would, with its one-step download, not as a failed recording.
          this.release();
          this.publish({ enabled: false, starting: false, phase: "paused", modelNotice: "missing" });
        } else this.fail(errorMessage(error, "Local transcription failed. Listening paused."));
        return;
      } finally {
        if (this.request === requestId) this.request = null;
      }
    }
    if (current()) this.publish({ phase: "listening" });
  }
}
