import type { WhisperConfig, WhisperPhase } from "./whisperMode.js";
import { WHISPER_WAVE_COLORS, WHISPER_WAVE_HEIGHT, WHISPER_WAVE_STRANDS, WHISPER_WAVE_WIDTH, whisperWavePath } from "./whisperWaveStyles.js";
import { isWindowVisible, onWindowVisibility } from "./windowVisibility.js";

export interface WhisperWaveState {
  readonly active: boolean;
  readonly preparing: boolean;
  readonly phase: WhisperPhase;
  readonly config: Pick<WhisperConfig, "waveStyle" | "intensity">;
}

/** What the voice detection hears right now, and when it last heard speech on the performance.now() clock. */
export interface WhisperSpeech {
  active(): boolean;
  lastAt(): number | null;
}

const INTENSITY = { subtle: 0.65, balanced: 1, expressive: 1.28 } as const;
export const WAVE_WIDTH = 64;
export const WAVE_HEIGHT = 24;
const AMBIENT_WAVE_SPEED = 0.22;
const SPEECH_HOLD_MS = 160;
const REST_EPSILON = 0.002;

function heartbeat(time: number): number {
  const phase = (time / 0.78) % 1;
  const beat = (center: number, radius: number): number => {
    const distance = Math.abs(phase - center) / radius;
    return distance < 1 ? (1 + Math.cos(Math.PI * distance)) / 2 : 0;
  };
  return 0.08 * beat(0.12, 0.12) + 0.04 * beat(0.42, 0.14);
}

/**
 * The wave in Whisper's stop button. A chat with an agent and a chat with a person draw the very same one.
 * Audio samples update this canvas, never a render tree.
 */
export function drawWhisperWave(element: HTMLElement, surface: HTMLCanvasElement, current: () => WhisperWaveState, speech: WhisperSpeech):
  { readonly refresh: () => void; readonly stop: () => void } {
  const context = surface.getContext("2d");
  if (!context) return { refresh() {}, stop() {} };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const matrix = new DOMMatrix([WAVE_WIDTH * 2 / WHISPER_WAVE_WIDTH, 0, 0, WAVE_HEIGHT / WHISPER_WAVE_HEIGHT, -WAVE_WIDTH / 2, 0]);
  let frame: number | undefined;
  let inView = typeof IntersectionObserver !== "function";
  let disposed = false;
  let time = 1.8;
  let previous: number | undefined;
  let lastSpeech = -Infinity;
  let pulseTime = 0;
  let pulseEnvelope = 0;
  let speed = 0;
  let processing = current().phase === "processing" ? 1 : 0;
  let appearance = `${current().config.waveStyle}:${current().config.intensity}`;
  let waveStyle = current().config.waveStyle;
  let intensity: number = INTENSITY[current().config.intensity];
  let dpr = 1;
  let gradient: CanvasGradient;

  const draw = (): void => {
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, WAVE_WIDTH, WAVE_HEIGHT);
    context.lineCap = "round";
    context.lineJoin = "round";
    for (let strand = 0; strand < WHISPER_WAVE_STRANDS; strand += 1) {
      const path = new Path2D();
      path.addPath(new Path2D(whisperWavePath(waveStyle, time, strand, (0.95 + 0.35 * pulseEnvelope) * intensity, processing)), matrix);
      const colors = WHISPER_WAVE_COLORS[waveStyle];
      context.strokeStyle = waveStyle === "signal" ? gradient : colors[Math.floor(strand * colors.length / WHISPER_WAVE_STRANDS)]!;
      context.fillStyle = context.strokeStyle;
      context.globalAlpha = waveStyle === "signal" ? 0.9 : waveStyle === "tide" ? 0.45 : strand === 4 ? 0.95 : 0.55;
      context.lineWidth = (waveStyle === "signal" ? 1.05 : 0.7) * WAVE_HEIGHT / 26;
      if (waveStyle === "tide") context.fill(path);
      context.stroke(path);
    }
    context.globalAlpha = 1;
  };

  const measure = (): void => {
    dpr = Math.min(window.devicePixelRatio || 1, 3);
    const pixelsWide = Math.round(WAVE_WIDTH * dpr);
    const pixelsHigh = Math.round(WAVE_HEIGHT * dpr);
    if (surface.width !== pixelsWide) surface.width = pixelsWide;
    if (surface.height !== pixelsHigh) surface.height = pixelsHigh;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    gradient = context.createLinearGradient(0, 0, WAVE_WIDTH, 0);
    const colors = WHISPER_WAVE_COLORS[waveStyle];
    colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
    draw();
  };

  const cancelScheduled = (): void => {
    if (frame !== undefined) window.cancelAnimationFrame(frame);
    frame = undefined;
  };

  const updateAppearance = (): boolean => {
    const latest = current();
    const nextAppearance = `${latest.config.waveStyle}:${latest.config.intensity}`;
    if (nextAppearance === appearance) return false;
    appearance = nextAppearance;
    waveStyle = latest.config.waveStyle;
    intensity = INTENSITY[latest.config.intensity];
    measure();
    return true;
  };

  const tick = (timestamp: number): void => {
    frame = undefined;
    if (disposed || !current().active || !isWindowVisible() || !inView || reducedMotion.matches) return;
    const latest = current();
    const canReadAudio = latest.active && !latest.preparing && latest.phase !== "paused";
    updateAppearance();
    const heard = canReadAudio && speech.active();
    const speechAt = canReadAudio ? speech.lastAt() : null;
    if (heard) lastSpeech = timestamp;
    else if (speechAt === null) lastSpeech = -Infinity;
    else if (Number.isFinite(speechAt) && speechAt <= timestamp) lastSpeech = Math.max(lastSpeech, speechAt);
    // VAD is authoritative. This short release bridges adjacent speech frames,
    // including a brief true transition between samples. Processing or noise
    // levels alone can never start a pulse.
    const speaking = canReadAudio && (heard || timestamp - lastSpeech < SPEECH_HOLD_MS);
    const speakingValue = String(speaking);
    if (element.dataset.speaking !== speakingValue) element.dataset.speaking = speakingValue;
    const delta = previous === undefined ? 0 : Math.min((timestamp - previous) / 1000, 0.032);
    previous = timestamp;
    // An active control always moves gently, including startup and processing.
    // Only real VAD activity can accelerate the wave or start the heartbeat.
    const targetSpeed = speaking ? 1 : AMBIENT_WAVE_SPEED;
    const targetProcessing = latest.phase === "processing" ? 1 : 0;
    // Keep one continuous clock. Speech and processing change targets, never
    // restart the animation or snap a half-finished beat back to scale(1).
    pulseEnvelope += ((speaking ? 1 : 0) - pulseEnvelope) * (1 - Math.exp(-delta / (speaking ? 0.08 : 0.14)));
    speed += (targetSpeed - speed) * (1 - Math.exp(-delta / 0.12));
    processing += (targetProcessing - processing) * (1 - Math.exp(-delta / 0.16));
    if (!speaking && pulseEnvelope < REST_EPSILON) pulseEnvelope = 0;
    if (Math.abs(speed - targetSpeed) < REST_EPSILON) speed = targetSpeed;
    if (Math.abs(processing - targetProcessing) < REST_EPSILON) processing = targetProcessing;
    time += delta * speed;
    if (speaking || pulseEnvelope > 0) pulseTime += delta;
    element.style.transform = `scale(${1 + pulseEnvelope * heartbeat(pulseTime)})`;
    draw();
    frame = window.requestAnimationFrame(tick);
  };

  const suspend = (resetVisual: boolean): void => {
    cancelScheduled();
    previous = undefined;
    lastSpeech = -Infinity;
    pulseEnvelope = 0;
    speed = 0;
    element.dataset.speaking = "false";
    // Keep the outgoing bitmap and transform frozen during its dissolve.
    // Hidden/reduced-motion boundaries reset immediately without a frame loop.
    if (resetVisual) element.style.transform = "scale(1)";
  };

  const update = (): void => {
    if (disposed || !current().active || !isWindowVisible() || !inView) {
      suspend(!isWindowVisible());
      return;
    }
    updateAppearance();
    if (reducedMotion.matches) {
      suspend(true);
      processing = current().phase === "processing" ? 1 : 0;
      draw();
    } else if (frame === undefined) {
      // A display/DPR change may have happened while this persistent layer
      // was inactive. Refresh its fixed bitmap once when animation resumes.
      measure();
      frame = window.requestAnimationFrame(tick);
    }
  };

  const sync = (): void => { suspend(true); update(); };
  const resize = (): void => {
    if (!disposed && current().active && isWindowVisible() && inView) measure();
  };
  const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
    const visible = entries.some(entry => entry.isIntersecting);
    if (visible !== inView) { inView = visible; sync(); }
  }) : undefined;
  measure();
  observer?.observe(element);
  sync();
  window.addEventListener("resize", resize);
  const unsubscribeVisibility = onWindowVisibility(sync);
  reducedMotion.addEventListener("change", sync);
  return {
    refresh: update,
    stop() {
      disposed = true;
      cancelScheduled();
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      unsubscribeVisibility();
      reducedMotion.removeEventListener("change", sync);
    },
  };
}
