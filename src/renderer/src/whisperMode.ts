import { isWindowVisible, onWindowVisibility } from "./windowVisibility.js";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { WhisperController, type WhisperRuntimeState } from "./whisperController.js";
import { WHISPER_LANGUAGES, WHISPER_MAX_PROMPT_CHARS, type WhisperLanguage, type WhisperTask, type WhisperCompute } from "../../shared/whisper.js";
import type { WhisperSensitivity } from "./whisperAudio.js";
import { isWhisperWaveStyle, type WhisperWaveStyle } from "./whisperWaveStyles.js";

export type WhisperPhase = "listening" | "processing" | "paused";
export type WhisperIntensity = "subtle" | "balanced" | "expressive";

export interface WhisperConfig {
  readonly model: "base" | "small";
  readonly language: WhisperLanguage;
  readonly task: WhisperTask;
  readonly compute: WhisperCompute;
  readonly prompt: string;
  readonly silenceDelay: 800 | 1200 | 2000;
  readonly sensitivity: WhisperSensitivity;
  readonly intensity: WhisperIntensity;
  readonly pauseOnSilence: boolean;
  readonly waveStyle: WhisperWaveStyle;
  /** Persistent presentation preference, never permission to capture audio. */
  readonly showPanel: boolean;
}

export interface WhisperPreviewState {
  readonly enabled: boolean;
  readonly phase: WhisperPhase;
  readonly config: WhisperConfig;
}

const STORAGE_KEY = "agenc-desktop:whisper-preview-config:v1";
const RUNTIME_STORAGE_KEY = "agenc-desktop:whisper-config:v1";
const DEFAULT_CONFIG: WhisperConfig = Object.freeze({
  model: "base",
  language: "en",
  task: "transcribe",
  compute: "auto",
  prompt: "",
  silenceDelay: 1200,
  sensitivity: "normal",
  intensity: "balanced",
  pauseOnSilence: true,
  waveStyle: "aurora",
  showPanel: true,
});

/** A separate URL opt-in keeps the design preview out of regular app sessions. */
export function isWhisperPreview(): boolean {
  return typeof window !== "undefined"
    && new URLSearchParams(window.location.search).get("whisperPreview") === "1";
}

/** Native-only until the remote transport explicitly supports audio grants. */
export function isWhisperAvailable(): boolean {
  return isWhisperPreview() || (typeof window !== "undefined"
    && window.agenc?.platform !== "browser" && window.agenc?.whisper !== undefined);
}

function validatedConfig(value: unknown, fallback: WhisperConfig): WhisperConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fallback;
  const input = value as Record<string, unknown>;
  return Object.freeze({
    model: input.model === "base" || input.model === "small" ? input.model : fallback.model,
    language: typeof input.language === "string" && (WHISPER_LANGUAGES as readonly string[]).includes(input.language)
      ? input.language as WhisperLanguage : fallback.language,
    task: input.task === "transcribe" || input.task === "translate" ? input.task : fallback.task,
    compute: input.compute === "auto" || input.compute === "cpu" ? input.compute : fallback.compute,
    prompt: typeof input.prompt === "string" ? sanitizeWhisperPrompt(input.prompt) : fallback.prompt,
    silenceDelay: input.silenceDelay === 800 || input.silenceDelay === 1200 || input.silenceDelay === 2000
      ? input.silenceDelay : fallback.silenceDelay,
    sensitivity: input.sensitivity === "low" || input.sensitivity === "normal" || input.sensitivity === "high"
      ? input.sensitivity : fallback.sensitivity,
    intensity: input.intensity === "subtle" || input.intensity === "balanced" || input.intensity === "expressive"
      ? input.intensity : fallback.intensity,
    pauseOnSilence: typeof input.pauseOnSilence === "boolean" ? input.pauseOnSilence : fallback.pauseOnSilence,
    waveStyle: isWhisperWaveStyle(input.waveStyle) ? input.waveStyle : fallback.waveStyle,
    showPanel: typeof input.showPanel === "boolean" ? input.showPanel : fallback.showPanel,
  });
}

export function sanitizeWhisperPrompt(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, WHISPER_MAX_PROMPT_CHARS)
    .replace(/[\uD800-\uDBFF]$/u, "").trim();
}

function sameConfig(left: WhisperConfig, right: WhisperConfig): boolean {
  return left.model === right.model && left.language === right.language
    && left.task === right.task && left.compute === right.compute && left.prompt === right.prompt
    && left.silenceDelay === right.silenceDelay && left.sensitivity === right.sensitivity
    && left.intensity === right.intensity && left.pauseOnSilence === right.pauseOnSilence
    && left.waveStyle === right.waveStyle && left.showPanel === right.showPanel;
}

function loadConfig(): WhisperConfig {
  if (!isWhisperPreview()) return DEFAULT_CONFIG;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === null ? DEFAULT_CONFIG : validatedConfig(JSON.parse(raw), DEFAULT_CONFIG);
  } catch {
    return DEFAULT_CONFIG;
  }
}

const SERVER_SNAPSHOT: WhisperPreviewState = Object.freeze({ enabled: false, phase: "paused", config: DEFAULT_CONFIG });
let snapshot: WhisperPreviewState = Object.freeze({ enabled: false, phase: "paused", config: loadConfig() });
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: WhisperPreviewState): void {
  snapshot = Object.freeze(next);
  for (const listener of listeners) listener();
}

export function getWhisperPreviewSnapshot(): WhisperPreviewState {
  return snapshot;
}

export function useWhisperPreview(): WhisperPreviewState {
  return useSyncExternalStore(subscribe, getWhisperPreviewSnapshot, () => SERVER_SNAPSHOT);
}

/** This changes renderer presentation only. It never requests audio access. */
export function setWhisperEnabled(enabled: boolean): void {
  if (!isWhisperPreview()) {
    if (isWhisperAvailable()) { if (enabled) void runtime.start(); else runtime.stop(); }
    return;
  }
  if (!isWhisperPreview() || typeof enabled !== "boolean" || snapshot.enabled === enabled) return;
  publish({ ...snapshot, enabled, phase: enabled ? "listening" : "paused" });
}

export function setWhisperPhase(phase: WhisperPhase): void {
  if (!isWhisperPreview()) {
    if (isWhisperAvailable()) { if (phase === "paused") runtime.pause(); else if (phase === "listening") void runtime.start(); }
    return;
  }
  if (!isWhisperPreview() || !snapshot.enabled || snapshot.phase === phase) return;
  if (phase !== "listening" && phase !== "processing" && phase !== "paused") return;
  publish({ ...snapshot, phase });
}

export function updateWhisperConfig(patch: Partial<WhisperConfig>): void {
  if (!isWhisperPreview()) {
    if (!isWhisperAvailable()) return;
    const config = validatedConfig(patch, runtime.snapshot().config);
    if (sameConfig(config, runtime.snapshot().config)) return;
    runtime.configure(config);
    try { window.localStorage.setItem(RUNTIME_STORAGE_KEY, JSON.stringify(config)); } catch { /* Memory-only when storage is unavailable. */ }
    return;
  }
  const config = validatedConfig(patch, snapshot.config);
  if (sameConfig(config, snapshot.config)) return;
  // Only preferences survive a reload. An active/listening mode never does.
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // The preview remains usable when storage is unavailable or full.
  }
  publish({ ...snapshot, config });
}

function loadRuntimeConfig(): WhisperConfig {
  if (!isWhisperAvailable() || isWhisperPreview()) return DEFAULT_CONFIG;
  try {
    const raw = window.localStorage.getItem(RUNTIME_STORAGE_KEY);
    return raw === null ? DEFAULT_CONFIG : validatedConfig(JSON.parse(raw), DEFAULT_CONFIG);
  } catch { return DEFAULT_CONFIG; }
}

const runtime = new WhisperController({
  api: () => window.agenc.whisper,
  armCapture: () => window.agenc.armVoiceCapture(),
  capture: async options => (await import("./whisperCapture.js")).startWhisperCapture(options),
  requestId: () => crypto.randomUUID(),
}, loadRuntimeConfig());

export type WhisperState = WhisperPreviewState & Partial<Omit<WhisperRuntimeState, keyof WhisperPreviewState>>;

export function useWhisperMode(): WhisperState {
  const preview = isWhisperPreview();
  return useSyncExternalStore(preview ? subscribe : runtime.subscribe,
    preview ? getWhisperPreviewSnapshot : runtime.snapshot, () => SERVER_SNAPSHOT);
}

/** The chosen look of the wave and the rest of the settings, for code outside React. */
export const getWhisperConfig = (): WhisperConfig => isWhisperPreview() ? snapshot.config : runtime.snapshot().config;
/** Live level stays out of React state; the SVG samples it inside its animation. */
export const getWhisperLevel = (): number => runtime.getLevel();
/** The same VAD classification that decides utterance boundaries, sampled outside React. */
export const getWhisperSpeechActive = (): boolean => runtime.getSpeechActive();
/** Last observed VAD speech on the performance.now() clock, cleared with capture. */
export const getWhisperLastSpeechAt = (): number | null => runtime.getLastSpeechAt();
export const refreshWhisperStatus = (): void => { if (!isWhisperPreview() && isWhisperAvailable()) void runtime.refreshStatus(); };
export const installWhisperModel = (): void => { if (!isWhisperPreview() && isWhisperAvailable()) void runtime.install(); };
/** Before a chat is made for voice: false, with the note or the reason shown, when it could not listen. */
export const whisperModelReady = (): Promise<boolean> =>
  isWhisperPreview() || !isWhisperAvailable() ? Promise.resolve(true) : runtime.modelReady();
export const dismissWhisperModelNotice = (): void => runtime.dismissModelNotice();
export const discardWhisperTranscript = (): void => runtime.discardUnsent();
export const retryWhisperTranscript = (): boolean => runtime.retryUnsent();
export const dismissWhisperError = (): void => runtime.dismissError();
/** Settings, Whisper section: where the speech model is downloaded. */
export const openWhisperSettings = (): void => { window.dispatchEvent(new Event("agenc:whisper-settings")); };

export function useWhisperTarget(key: string | null, send: (text: string) => boolean, prepare: () => Promise<void>): void {
  const latest = useRef({ key, send, prepare });
  latest.current = { key, send, prepare };
  useLayoutEffect(() => {
    if (isWhisperPreview() || !isWhisperAvailable()) return;
    runtime.setTarget(key === null ? null : { key,
      send: text => latest.current.key === key && latest.current.send(text),
      prepare: () => latest.current.prepare(),
    });
    return () => { runtime.setTarget(null); };
  }, [key]);
  useLayoutEffect(() => {
    if (isWhisperPreview() || !isWhisperAvailable()) return;
    const stop = (): void => runtime.stop();
    // A hidden window must not remain an unattended recorder.
    const onVisibility = (): void => { if (!isWindowVisible()) stop(); };
    window.addEventListener("pagehide", stop);
    const unsubscribeVisibility = onWindowVisibility(onVisibility);
    return () => {
      stop();
      window.removeEventListener("pagehide", stop);
      unsubscribeVisibility();
    };
  }, []);
}
