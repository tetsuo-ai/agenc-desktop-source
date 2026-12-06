/** Native local speech recognition. No paths, URLs or provider credentials cross IPC. */
export type WhisperModel = "base" | "small";
export const WHISPER_LANGUAGES = ["auto", "en", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "uk", "zh", "ja", "ko", "ar", "hi", "tr"] as const;
export type WhisperLanguage = typeof WHISPER_LANGUAGES[number];
export type WhisperTask = "transcribe" | "translate";
export type WhisperCompute = "auto" | "cpu";
export const WHISPER_MAX_PROMPT_CHARS = 500;
export interface WhisperStatus {
  readonly available: boolean;
  readonly reason?: string;
  readonly engine: "whisper.cpp";
  /** Absent on older Core versions; do not silently ignore unsupported options. */
  readonly optionsVersion?: 1;
  readonly models: readonly { readonly id: WhisperModel; readonly installed: boolean; readonly bytes: number }[];
}
export interface WhisperTranscribeRequest {
  readonly requestId: string;
  readonly data: string;
  readonly model: WhisperModel;
  readonly language: WhisperLanguage;
  readonly task?: WhisperTask;
  readonly compute?: WhisperCompute;
  readonly prompt?: string;
}
export interface WhisperTranscription { readonly text: string; readonly model: string; readonly provider: "local" }
/**
 * How far Core has got with a model download: the bytes it has written so far,
 * as a bare number. A window has at most one install in flight, so the count
 * needs nothing else to say which download it belongs to.
 */
export const WHISPER_INSTALL_PROGRESS_CHANNEL = "agenc:whisper:installProgress";
export interface WhisperApi {
  status(): Promise<WhisperStatus>;
  install(model: WhisperModel): Promise<WhisperStatus>;
  /** Bytes written so far by the install in flight from this window. Returns an unsubscribe function. */
  onInstallProgress(listener: (receivedBytes: number) => void): () => void;
  transcribe(request: WhisperTranscribeRequest): Promise<WhisperTranscription>;
  cancel(requestId: string): Promise<{ readonly cancelled: boolean }>;
}
export const WHISPER_MAX_AUDIO_BYTES = 960_044;
export const WHISPER_MAX_AUDIO_SECONDS = 30;

/** A whole, non-negative byte count, and nothing else. */
export function isWhisperByteCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function createWhisperApi(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
  subscribe?: (channel: string, listener: (payload: unknown) => void) => () => void,
): WhisperApi {
  return {
    status: () => invoke("agenc:whisper:status") as Promise<WhisperStatus>,
    install: model => invoke("agenc:whisper:install", model) as Promise<WhisperStatus>,
    onInstallProgress: listener => subscribe
      ? subscribe(WHISPER_INSTALL_PROGRESS_CHANNEL, payload => { if (isWhisperByteCount(payload)) listener(payload); })
      : () => {},
    transcribe: request => invoke("agenc:whisper:transcribe", request) as Promise<WhisperTranscription>,
    cancel: requestId => invoke("agenc:whisper:cancel", requestId) as Promise<{ cancelled: boolean }>,
  };
}

/** Explicit unavailable namespace: browser previews cannot reach native audio RPCs. */
export function unavailableWhisperApi(reason: string): WhisperApi {
  return {
    status: async () => ({ available: false, reason, engine: "whisper.cpp", models: [] }),
    install: async () => { throw new Error(reason); },
    onInstallProgress: () => () => {},
    transcribe: async () => { throw new Error(reason); },
    cancel: async () => ({ cancelled: false }),
  };
}
