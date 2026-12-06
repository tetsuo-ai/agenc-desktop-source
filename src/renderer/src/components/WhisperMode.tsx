import { isWindowVisible, onWindowVisibility } from "../windowVisibility.js";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  setWhisperPhase,
  useWhisperMode,
  isWhisperPreview,
  getWhisperLevel,
  type WhisperIntensity,
  type WhisperPhase,
} from "../whisperMode.js";
import {
  WHISPER_WAVE_COLORS,
  WHISPER_WAVE_HEIGHT as HEIGHT,
  WHISPER_WAVE_STRANDS as STRANDS,
  WHISPER_WAVE_WIDTH as WIDTH,
  whisperWavePath,
  whisperSplitSignalPath,
  type WhisperWaveStyle,
} from "../whisperWaveStyles.js";
import "./whisper-mode.css";

/** An independent mode icon; it deliberately does not reuse the voice-note icon. */
export function WhisperIcon({ size = 16 }: { readonly size?: number }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M1.5 8h1.1c1.15 0 .95-4 2.15-4s1.05 8 2.25 8 1.05-10 2.25-10 1.05 12 2.25 12 1.05-6 2.2-6h.8"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const INTENSITY: Record<WhisperIntensity, number> = {
  subtle: 0.65,
  balanced: 1,
  expressive: 1.28,
};

export interface WhisperWaveProps {
  readonly phase?: WhisperPhase;
  readonly intensity?: WhisperIntensity;
  readonly compact?: boolean;
  readonly audioLevel?: () => number;
  readonly quietOnSilence?: boolean;
  readonly waveStyle?: WhisperWaveStyle;
  readonly animated?: boolean;
  readonly split?: boolean;
}

/** Mutate only SVG path coordinates per frame, keeping animation outside React renders. */
export function WhisperWave({ phase = "listening", intensity = "balanced", compact = false, audioLevel, quietOnSilence = true, waveStyle = "aurora", animated = true, split = false }: WhisperWaveProps): ReactNode {
  const instance = useId().replace(/:/g, "");
  const container = useRef<HTMLDivElement>(null);
  const paths = useRef<Array<SVGPathElement | null>>([]);
  const wings = useRef<Array<SVGGElement | null>>([]);
  const centerGap = useRef(80);
  const time = useRef(1.8);
  const motion = useRef({ energy: phase === "paused" ? 0.2 : INTENSITY[intensity], processing: phase === "processing" ? 1 : 0 });

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame: number | undefined;
    let previousTimestamp: number | undefined;
    let inView = typeof window.IntersectionObserver !== "function";
    let disposed = false;
    const energy = (): number => {
      if (phase === "paused") return 0.2;
      if (audioLevel === undefined) return INTENSITY[intensity];
      const value = audioLevel();
      const level = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
      return INTENSITY[intensity] * Math.min(1.3,
        (phase === "processing" ? 0.4 : quietOnSilence ? 0.08 : 0.25) + Math.sqrt(level) * 3);
    };
    const targetProcessing = phase === "processing" ? 1 : 0;

    const draw = (): void => {
      for (let strand = 0; strand < STRANDS; strand += 1) {
        const path = split && waveStyle === "signal"
          ? whisperSplitSignalPath(time.current, strand, motion.current.energy, motion.current.processing, centerGap.current)
          : whisperWavePath(waveStyle, time.current, strand, motion.current.energy, motion.current.processing);
        paths.current[strand]?.setAttribute("d", path);
      }
    };

    const animate = (timestamp: number): void => {
      frame = undefined;
      if (disposed || !animated || !inView || !isWindowVisible() || reducedMotion.matches) return;
      const delta = previousTimestamp === undefined ? 0 : Math.min((timestamp - previousTimestamp) / 1000, 0.05);
      previousTimestamp = timestamp;
      const ease = 1 - Math.exp(-delta * 6);
      const targetEnergy = energy();
      motion.current.energy += (targetEnergy - motion.current.energy) * ease;
      motion.current.processing += (targetProcessing - motion.current.processing) * ease;
      if (phase !== "paused") time.current += delta;
      draw();
      if (phase !== "paused" || Math.abs(motion.current.energy - targetEnergy) > 0.002) {
        frame = window.requestAnimationFrame(animate);
      }
    };

    const syncAnimation = (): void => {
      if (disposed) return;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      previousTimestamp = undefined;
      if (!animated || reducedMotion.matches) {
        motion.current = { energy: energy(), processing: targetProcessing };
        draw();
      } else {
        draw();
        if (isWindowVisible() && inView) frame = window.requestAnimationFrame(animate);
      }
    };

    const observer = typeof window.IntersectionObserver === "function"
      ? new window.IntersectionObserver(entries => {
        inView = entries.some(entry => entry.isIntersecting);
        syncAnimation();
      }) : undefined;
    if (container.current) observer?.observe(container.current);
    const measure = (): void => {
      const element = container.current;
      if (!element || !split) return;
      const controlSize = Number.parseFloat(getComputedStyle(element).getPropertyValue("--whisper-control-size")) || 46;
      // Six CSS pixels of clearance remain on each side, even after resizing.
      centerGap.current = Math.min(380, (controlSize / 2 + 6) * WIDTH / Math.max(1, element.clientWidth));
      [-1, 1].forEach((direction, index) => {
        wings.current[index]?.setAttribute("transform", `translate(${WIDTH / 2 + direction * centerGap.current},0) scale(${direction * (380 - centerGap.current) / WIDTH},1)`);
      });
      draw();
    };
    const resizeObserver = split ? new ResizeObserver(measure) : undefined;
    if (container.current) resizeObserver?.observe(container.current);
    measure();
    syncAnimation();
    const unsubscribeVisibility = onWindowVisibility(syncAnimation);
    reducedMotion.addEventListener("change", syncAnimation);
    return () => {
      disposed = true;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      resizeObserver?.disconnect();
      unsubscribeVisibility();
      reducedMotion.removeEventListener("change", syncAnimation);
    };
  }, [phase, intensity, audioLevel, quietOnSilence, waveStyle, animated, split]);

  const colors = WHISPER_WAVE_COLORS[waveStyle];
  const ribbon = waveStyle === "tide";
  const bars = waveStyle === "signal";

  return (
    <div ref={container} className={`whisper-wave${compact ? " whisper-wave--compact" : ""}`} data-phase={phase} data-wave-style={waveStyle} data-animated={animated} data-split={split} aria-hidden="true">
      <svg key={waveStyle} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" focusable="false">
        <defs>
          <linearGradient id={`${instance}-color`} x1="0" y1="0" x2={WIDTH} y2="0" gradientUnits="userSpaceOnUse">
            {["0", ".14", ".34", ".5", ".67", ".84", "1"].map((offset, index) => (
              <stop key={offset} offset={offset} stopColor={colors[index]} stopOpacity={index === 0 || index === 6 ? 0 : 1} />
            ))}
          </linearGradient>
          <filter id={`${instance}-glow`} x="-10%" y="-70%" width="120%" height="240%" colorInterpolationFilters="sRGB">
            <feGaussianBlur stdDeviation="4" />
          </filter>
          {Array.from({ length: STRANDS }, (_, strand) => (
            <path
              key={strand}
              id={`${instance}-strand-${strand}`}
              ref={(element) => { paths.current[strand] = element; }}
              d={split && bars
                ? whisperSplitSignalPath(time.current, strand, motion.current.energy, motion.current.processing, centerGap.current)
                : whisperWavePath(waveStyle, time.current, strand, motion.current.energy, motion.current.processing)}
            />
          ))}
        </defs>
        {!split && !bars && <path className="whisper-wave__baseline" d={`M0 ${HEIGHT / 2}H${WIDTH}`} stroke={`url(#${instance}-color)`} fill="none" />}
        {!split && <g fill={ribbon ? `url(#${instance}-color)` : "none"} stroke={`url(#${instance}-color)`} filter={`url(#${instance}-glow)`} opacity={bars ? ".18" : ".34"} strokeWidth={bars ? "9" : "4"}>
          {[1, 4, 7].map((strand) => <use key={strand} href={`#${instance}-strand-${strand}`} />)}
        </g>}
        {split && !bars ? [-1, 1].map((direction, index) => (
          <g key={direction} className="whisper-wave__wing" ref={element => { wings.current[index] = element; }}
            transform={`translate(${WIDTH / 2 + direction * centerGap.current},0) scale(${direction * (380 - centerGap.current) / WIDTH},1)`}
            strokeLinecap="round" strokeLinejoin="round">
            {Array.from({ length: STRANDS }, (_, strand) => {
              const color = colors[Math.floor(strand * colors.length / STRANDS)];
              return <use key={strand} href={`#${instance}-strand-${strand}`} fill={ribbon ? color : "none"} stroke={color}
                strokeWidth={ribbon ? 0.55 : strand === 4 ? 1.25 : 0.75} opacity={ribbon ? 0.23 : strand === 4 ? 0.95 : 0.5} />;
            })}
          </g>
        )) : <g fill={ribbon ? `url(#${instance}-color)` : "none"} stroke={`url(#${instance}-color)`} strokeLinecap="round" strokeLinejoin="round">
          {Array.from({ length: STRANDS }, (_, strand) => (
            <use
              key={strand}
              href={`#${instance}-strand-${strand}`}
              strokeWidth={bars ? 7.5 : ribbon ? 0.65 : strand === 4 ? 1.65 : 1.05}
              opacity={bars ? 0.88 : ribbon ? strand === 4 ? 0.55 : 0.23 : strand === 4 ? 0.98 : 0.4 + (1 - Math.abs(strand - 4) / 4) * 0.35}
            />
          ))}
        </g>}
      </svg>
    </div>
  );
}

function PauseIcon({ paused }: { readonly paused: boolean }): ReactNode {
  return (
    <svg className="whisper-panel__icon" data-paused={paused} viewBox="0 0 24 24" width="25" height="25" fill="currentColor" aria-hidden="true">
      <g className="whisper-panel__play"><path d="M9 5.5c0-.8.9-1.3 1.6-.8l9 6.5c.6.4.6 1.2 0 1.6l-9 6.5c-.7.5-1.6 0-1.6-.8Z" /></g>
      <g className="whisper-panel__pause"><rect x="7" y="5" width="3.5" height="14" rx="1.75" /><rect x="14" y="5" width="3.5" height="14" rx="1.75" /></g>
    </svg>
  );
}

export function WhisperPanel({ onStartListening, preparing = false, canStartListening = true }: {
  readonly onStartListening?: () => void;
  readonly preparing?: boolean;
  readonly canStartListening?: boolean;
}): ReactNode {
  const { enabled, phase, config, starting, error } = useWhisperMode();
  const preview = isWhisperPreview();
  const present = enabled || (!preview && config.showPanel);
  const titleId = useId();
  const [mounted, setMounted] = useState(present);
  const [visible, setVisible] = useState(false);

  // Let the sidebar space collapse before removing the row. Cancel every
  // pending callback when the mode changes so fast toggles cannot remove it.
  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let firstFrame: number | undefined;
    let secondFrame: number | undefined;
    let exitTimer: number | undefined;
    const cancel = (): void => {
      if (firstFrame !== undefined) window.cancelAnimationFrame(firstFrame);
      if (secondFrame !== undefined) window.cancelAnimationFrame(secondFrame);
      if (exitTimer !== undefined) window.clearTimeout(exitTimer);
      firstFrame = secondFrame = exitTimer = undefined;
    };
    const sync = (): void => {
      cancel();
      if (reducedMotion.matches) {
        setMounted(present);
        setVisible(present);
      } else if (present) {
        setMounted(true);
        firstFrame = window.requestAnimationFrame(() => {
          secondFrame = window.requestAnimationFrame(() => setVisible(true));
        });
      } else {
        setVisible(false);
        exitTimer = window.setTimeout(() => setMounted(false), 260);
      }
    };
    sync();
    reducedMotion.addEventListener("change", sync);
    return () => {
      cancel();
      reducedMotion.removeEventListener("change", sync);
    };
  }, [present]);

  // Cycle two clearly labelled demo states. This never observes speech or audio.
  useEffect(() => {
    if (!preview || !enabled || phase === "paused") return;
    let timer: number | undefined;
    const schedule = (): void => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      if (isWindowVisible()) {
        timer = window.setTimeout(() => {
          setWhisperPhase(phase === "listening" ? "processing" : "listening");
        }, phase === "listening" ? 9200 : 2400);
      }
    };
    schedule();
    const unsubscribeVisibility = onWindowVisibility(schedule);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      unsubscribeVisibility();
    };
  }, [enabled, phase, preview]);

  if (!mounted) return null;
  const paused = phase === "paused";
  const pending = starting || preparing;
  const ready = !enabled && !pending;
  const status = pending ? "Starting microphone" : ready ? "Ready. Microphone off" : phase === "processing" ? "Processing" : paused ? "Paused" : "Listening";
  const action = preview ? paused ? "Resume visual preview" : "Pause visual preview"
    : pending ? "Cancel starting Whisper" : ready ? "Start listening" : paused ? "Resume Whisper" : "Pause Whisper";

  return (
    <div className={`whisper-presence${visible ? " is-visible" : ""}`} aria-hidden={!present || !visible} inert={!present || !visible}>
    <div className="whisper-presence__clip">
    <section className="whisper-panel" data-phase={phase} data-ready={ready} data-wave-style={config.waveStyle} aria-labelledby={titleId} title={preview ? `${status} · visual demo. No microphone capture.` : error ?? `${status}. Sends after a pause.`}>
      <span className="whisper-panel__sr" id={titleId}>Whisper</span>
      <WhisperWave phase={phase} intensity={config.intensity} waveStyle={config.waveStyle} compact split {...(!preview ? { audioLevel: getWhisperLevel } : {})} quietOnSilence={config.pauseOnSilence} />
      <span className="whisper-panel__sr" role="status" aria-live="polite">{preview ? `${status} · visual demo` : status}</span>
      <div className="whisper-panel__controls" role="group" aria-label={preview ? "Whisper visual preview controls" : "Whisper controls"}>
        <button
          type="button"
          className="whisper-panel__control"
          title={action}
          aria-label={action}
          data-playing={(!paused && !ready) || pending}
          disabled={!preview && !canStartListening && paused && !pending}
          onClick={() => {
            if (!preview && onStartListening && (preparing || (!enabled && !starting))) onStartListening();
            else setWhisperPhase(paused && !pending ? "listening" : "paused");
          }}
        >
          <PauseIcon paused={(paused || ready) && !pending} />
        </button>
      </div>
    </section>
    </div>
    </div>
  );
}
