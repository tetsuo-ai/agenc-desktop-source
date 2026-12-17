import { isWindowVisible, onWindowVisibility } from "../windowVisibility.js";
import { ModifiedSend, sendKeys } from "../sendShortcut.js";
import { useContext, useEffect, useRef, type ReactNode } from "react";
import sendIcon from "../../assets/icon-send.svg";
import microphoneIcon from "../../assets/icon-microphone-solid.svg";
import { getWhisperLastSpeechAt, getWhisperSpeechActive, useWhisperMode, type WhisperConfig, type WhisperPhase } from "../whisperMode.js";
import { WHISPER_WAVE_COLORS, WHISPER_WAVE_HEIGHT, WHISPER_WAVE_STRANDS, WHISPER_WAVE_WIDTH, whisperWavePath } from "../whisperWaveStyles.js";
import "./composer-action.css";

export interface ComposerActionProps {
  readonly running: boolean;
  readonly hasContent: boolean;
  readonly sendDisabled: boolean;
  readonly voiceDisabled: boolean;
  readonly typing: boolean;
  readonly whisperAvailable: boolean;
  readonly whisperPreparing: boolean;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly onToggleWhisper: () => void;
  /**
   * The chat's look (timeline switch on): one round send button, a stop square
   * while a turn runs. Whisper is started from the header's own Whisper button
   * there, so the composer draws no microphone at rest; while Whisper starts
   * or listens, its animated capsule sits beside send and stops it. Absent:
   * the one shared action, exactly as before.
   */
  readonly look?: boolean;
}

/** The look's send arrow, drawn on a 16px grid. */
function SendArrow(): ReactNode {
  return (
    <svg className="composer-glyph" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M8 12.6V3.6M4.2 7.4 8 3.6l3.8 3.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const INTENSITY = { subtle: 0.65, balanced: 1, expressive: 1.28 } as const;
const WAVE_WIDTH = 64;
const WAVE_HEIGHT = 24;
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

/** Audio samples update this canvas, never the React render tree. */
function WhisperStop({ active, config, phase, preparing }: {
  readonly active: boolean;
  readonly config: WhisperConfig;
  readonly phase: WhisperPhase;
  readonly preparing: boolean;
}): ReactNode {
  const circle = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const refresh = useRef<(() => void) | null>(null);
  const current = useRef({ active, config, phase, preparing });
  current.current = { active, config, phase, preparing };

  useEffect(() => {
    const element = circle.current;
    const surface = canvas.current;
    const context = surface?.getContext("2d");
    if (!element || !surface || !context) return;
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
    let processing = current.current.phase === "processing" ? 1 : 0;
    let appearance = `${current.current.config.waveStyle}:${current.current.config.intensity}`;
    let waveStyle = current.current.config.waveStyle;
    let intensity: number = INTENSITY[current.current.config.intensity];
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
      const latest = current.current;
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
      if (disposed || !current.current.active || !isWindowVisible() || !inView || reducedMotion.matches) return;
      const latest = current.current;
      const canReadAudio = latest.active && !latest.preparing && latest.phase !== "paused";
      updateAppearance();
      const speech = canReadAudio && getWhisperSpeechActive();
      const speechAt = canReadAudio ? getWhisperLastSpeechAt() : null;
      if (speech) lastSpeech = timestamp;
      else if (speechAt === null) lastSpeech = -Infinity;
      else if (Number.isFinite(speechAt) && speechAt <= timestamp) lastSpeech = Math.max(lastSpeech, speechAt);
      // VAD is authoritative. This short release bridges adjacent speech frames,
      // including a brief true transition between samples. Processing or noise
      // levels alone can never start a pulse.
      const speaking = canReadAudio && (speech || timestamp - lastSpeech < SPEECH_HOLD_MS);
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
      if (disposed || !current.current.active || !isWindowVisible() || !inView) {
        suspend(!isWindowVisible());
        return;
      }
      updateAppearance();
      if (reducedMotion.matches) {
        suspend(true);
        processing = current.current.phase === "processing" ? 1 : 0;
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
      if (!disposed && current.current.active && isWindowVisible() && inView) measure();
    };
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      const visible = entries.some(entry => entry.isIntersecting);
      if (visible !== inView) { inView = visible; sync(); }
    }) : undefined;
    measure();
    observer?.observe(element);
    sync();
    refresh.current = update;
    window.addEventListener("resize", resize);
    const unsubscribeVisibility = onWindowVisibility(sync);
    reducedMotion.addEventListener("change", sync);
    return () => {
      disposed = true;
      refresh.current = null;
      cancelScheduled();
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      unsubscribeVisibility();
      reducedMotion.removeEventListener("change", sync);
    };
  }, []);
  useEffect(() => { refresh.current?.(); }, [active, config.waveStyle, config.intensity, phase, preparing]);

  return (
    <span className="composer-action-whisper-hover" aria-hidden="true">
      <span ref={circle} className="composer-action-whisper" data-active={active} data-speaking="false" data-wave-style={config.waveStyle}>
        <canvas ref={canvas} className="composer-action-whisper-wave" width={WAVE_WIDTH} height={WAVE_HEIGHT} />
        <span className="composer-action-whisper-square" />
      </span>
    </span>
  );
}

/** One stable action target; stopping capture always stays available. */
export function ComposerAction({ running, hasContent, sendDisabled, voiceDisabled, typing, whisperAvailable, whisperPreparing, onSend, onStop, onToggleWhisper, look = false }: ComposerActionProps): ReactNode {
  const modified = useContext(ModifiedSend);
  const sendTitle = modified ? "Send (" + sendKeys(true, window.agenc.platform).join("+") + ")" : "Send (Enter)";
  const whisper = useWhisperMode();
  const preparing = whisperPreparing || whisper.starting === true;
  const whisperActive = whisperAvailable && (preparing || (whisper.enabled && whisper.phase !== "paused"));
  if (look) {
    // Capture owns sending until it is stopped (Composer's send returns early),
    // so send rests while it runs, as the shared action did.
    const sendOff = !running && (whisperActive || sendDisabled || !hasContent);
    const stopLabel = preparing ? "Cancel starting Whisper" : "Stop Whisper";
    return (
      <>
        {whisperActive && (
          <button
            type="button"
            className="composer-action composer-mic"
            data-action="whisper-stop"
            aria-label={stopLabel}
            title={stopLabel}
            onMouseDown={event => event.preventDefault()}
            onClick={onToggleWhisper}
          >
            <span className="composer-action-visual" data-icon="whisper-stop" data-visible="true" aria-hidden="true">
              <WhisperStop active config={whisper.config} phase={whisper.phase} preparing={preparing} />
            </span>
          </button>
        )}
        <button
          type="button"
          className="send-btn composer-action composer-send"
          data-action={running ? "stop" : "send"}
          data-running={running}
          data-typing={typing && !running && !sendOff}
          aria-label={running ? "Stop response" : "Send message"}
          title={running ? "Stop turn" : sendTitle}
          disabled={sendOff}
          onMouseDown={event => event.preventDefault()}
          onClick={running ? onStop : onSend}
        >
          <span className="composer-action-visual" data-icon="send" data-visible={!running} aria-hidden="true">
            <SendArrow />
          </span>
          <span className="composer-action-visual" data-icon="stop" data-visible={running} aria-hidden="true">
            <span className="composer-send-stop" />
          </span>
        </button>
      </>
    );
  }
  const mode = whisperActive ? "whisper-stop" : running ? "stop" : hasContent || !whisperAvailable ? "send" : "voice";
  const label = mode === "whisper-stop" ? preparing ? "Cancel starting Whisper" : "Stop Whisper"
    : mode === "stop" ? "Stop response" : mode === "voice" ? "Start Whisper" : "Send message";
  const disabled = mode === "voice" ? voiceDisabled : mode === "send" ? sendDisabled || !hasContent : false;
  const onClick = mode === "whisper-stop" || mode === "voice" ? onToggleWhisper : mode === "stop" ? onStop : onSend;

  return (
    <button
      type="button"
      className="send-btn composer-action"
      data-action={mode}
      data-running={running}
      data-typing={typing && mode === "send" && !disabled}
      aria-label={label}
      title={mode === "stop" ? "Stop turn" : mode === "send" ? sendTitle : label}
      disabled={disabled}
      onMouseDown={event => event.preventDefault()}
      onClick={onClick}
    >
      <span className="composer-action-visual" data-icon="voice" data-visible={mode === "voice"} aria-hidden="true">
        <img className="composer-action-icon" src={microphoneIcon} width={20} height={20} alt="" draggable={false} />
      </span>
      <span className="composer-action-visual" data-icon="send" data-visible={mode === "send"} aria-hidden="true">
        <img className="composer-action-icon" src={sendIcon} width={20} height={20} alt="" draggable={false} />
      </span>
      <span className="composer-action-visual" data-icon="stop" data-visible={mode === "stop"} aria-hidden="true">
        <span className="composer-action-stop"><span className="composer-action-stop-square" /></span>
      </span>
      <span className="composer-action-visual" data-icon="whisper-stop" data-visible={mode === "whisper-stop"} aria-hidden="true">
        <WhisperStop active={whisperActive} config={whisper.config} phase={whisper.phase} preparing={preparing} />
      </span>
    </button>
  );
}
