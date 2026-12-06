export type WhisperWaveStyle = "aurora" | "tide" | "ember" | "prism" | "signal";

export const WHISPER_WAVE_STYLES = [
  { id: "aurora", label: "Aurora", description: "Violet and cyan light waves" },
  { id: "tide", label: "Tide", description: "Slow blue and teal ribbons" },
  { id: "ember", label: "Ember", description: "Warm, rolling pointed pulses" },
  { id: "prism", label: "Prism", description: "Intertwined pink and violet strands" },
  { id: "signal", label: "Signal", description: "Rhythmic green equalizer bars" },
] as const satisfies readonly { readonly id: WhisperWaveStyle; readonly label: string; readonly description: string }[];

export function isWhisperWaveStyle(value: unknown): value is WhisperWaveStyle {
  return typeof value === "string" && WHISPER_WAVE_STYLES.some(style => style.id === value);
}

export const WHISPER_WAVE_WIDTH = 800;
export const WHISPER_WAVE_HEIGHT = 96;
export const WHISPER_WAVE_STRANDS = 9;

export const WHISPER_WAVE_COLORS: Readonly<Record<WhisperWaveStyle, readonly string[]>> = {
  aurora: ["#7555ec", "#8653f2", "#c195ff", "#8988ff", "#4cafff", "#6ceaff", "#4cd6ef"],
  tide: ["#2679bd", "#398be5", "#62baff", "#5bdbe8", "#3acabd", "#71e9cf", "#2ab9ad"],
  ember: ["#d45636", "#ee614a", "#ff8c51", "#ffcb7b", "#ff984d", "#f16c4a", "#d84754"],
  prism: ["#af4be4", "#da6bf0", "#fb92d9", "#f9a8e9", "#bc86ff", "#916bea", "#8353d5"],
  signal: ["#2f8c75", "#49ba8e", "#71dda5", "#caed8d", "#a5dd69", "#70cc90", "#359e85"],
};

const SAMPLES = 160;
const MIDPOINT = WHISPER_WAVE_HEIGHT / 2;

function bounded(value: number, min: number, max: number, fallback = min): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function point(command: "M" | "L", x: number, y: number): string {
  return `${command}${x.toFixed(1)},${y.toFixed(2)}`;
}

/** Symmetric equalizer wings travel away from the sidebar's central control. */
export function whisperSplitSignalPath(time: number, strand: number, energy: number, processing: number, centerGap: number): string {
  const t = Number.isFinite(time) ? time % 3600 : 0;
  const index = Math.round(bounded(strand, 0, WHISPER_WAVE_STRANDS - 1));
  const amplitude = bounded(energy, 0, 4);
  const busy = bounded(processing, 0, 1);
  const gap = bounded(centerGap, 0, 380, 80);
  let path = "";
  for (let bar = index; bar < 26; bar += WHISPER_WAVE_STRANDS) {
    const direction = bar < 13 ? -1 : 1;
    const distance = (bar % 13) / 12;
    const x = WHISPER_WAVE_WIDTH / 2 + direction * (gap + distance * (380 - gap));
    const pulse = Math.pow(0.5 + 0.5 * Math.sin(t * (3.2 + busy * 1.4) - distance * Math.PI * 3.4), 2);
    const height = 2 + 35 * Math.tanh(amplitude * (0.15 + pulse) * (1 - distance * 0.55));
    path += point("M", x, MIDPOINT - height) + point("L", x, MIDPOINT + height);
  }
  return path;
}

/** Pure synthetic geometry. No audio capture, storage, randomness, or timers. */
export function whisperWavePath(style: WhisperWaveStyle, time: number, strand: number, energy: number, processing: number): string {
  const t = Number.isFinite(time) ? time % 3600 : 0;
  const index = Math.round(bounded(strand, 0, WHISPER_WAVE_STRANDS - 1));
  const amplitude = bounded(energy, 0, 4);
  const busy = bounded(processing, 0, 1);
  const layer = (index - 4) / 4;

  if (style === "signal") {
    // Each path holds three disjoint bars, yielding a 27-band equalizer.
    let path = "";
    for (let bar = index; bar < 27; bar += WHISPER_WAVE_STRANDS) {
      const position = (bar + 1) / 28;
      const envelope = Math.pow(Math.sin(position * Math.PI), 0.8);
      const beat = Math.pow(0.5 + 0.5 * Math.sin(bar * 0.59 - t * (2.3 + busy * 1.4)), 2);
      const secondary = 0.5 + 0.5 * Math.sin(bar * 1.17 + t * 1.35);
      const height = 2 + 36 * Math.tanh(amplitude * envelope * (0.12 + beat * 0.9 + secondary * 0.3));
      const x = position * WHISPER_WAVE_WIDTH;
      path += point("M", x, MIDPOINT - height) + point("L", x, MIDPOINT + height);
    }
    return path;
  }

  let path = "";
  const ribbonBottom: { x: number; y: number }[] = [];
  for (let sample = 0; sample <= SAMPLES; sample += 1) {
    const position = sample / SAMPLES;
    const x = position * WHISPER_WAVE_WIDTH;
    const envelope = Math.pow(Math.sin(position * Math.PI), 1.25);
    let y: number;

    if (style === "tide") {
      const swell = Math.sin(position * Math.PI * 2.7 - t * (0.66 + busy * 0.22) + layer * 0.72);
      const undertow = Math.sin(position * Math.PI * 4.5 + t * 0.43 + layer) * 0.24;
      const center = MIDPOINT + Math.tanh(envelope * amplitude * (swell + undertow) * 0.93) * 34;
      const thickness = envelope * (1.15 + (1 - Math.abs(layer)) * 2.8) * Math.min(amplitude, 1.4);
      y = center - thickness;
      ribbonBottom.push({ x, y: center + thickness });
    } else if (style === "ember") {
      const travel = position * Math.PI * 4.4 - t * (1.15 + busy * 0.65) + layer * 0.44;
      const triangle = 2 / Math.PI * Math.asin(Math.sin(travel));
      const pointed = Math.sign(triangle) * Math.pow(Math.abs(triangle), 3.4);
      const ripple = Math.sin(position * Math.PI * 10 + t * 0.72 + layer) * 0.08;
      y = MIDPOINT + Math.tanh(envelope * amplitude * (pointed + ripple + layer * 0.1) * 1.5) * 38;
    } else if (style === "prism") {
      const direction = index % 2 === 0 ? 1 : -1;
      const braid = Math.sin(position * Math.PI * 5.4 + direction * t * (1.05 + busy * 0.55) + layer * 0.45);
      const drift = Math.cos(position * Math.PI * 2.1 - direction * t * 0.38) * 0.13;
      y = MIDPOINT + Math.tanh(envelope * amplitude * (braid + drift) * (0.8 + Math.abs(layer) * 0.25)) * 38;
    } else {
      // Preserve the original Aurora curve and its soft-limited peaks.
      const pulse = 0.94 + Math.sin(t * 0.73) * 0.06;
      const carrier = Math.sin(position * Math.PI * (7.2 + busy * 0.8) - t * 1.65 + layer * 1.15) * 0.8;
      const overtone = Math.sin(position * Math.PI * 3.4 + t * 0.62 + layer * 0.8) * 0.16;
      const separation = layer * Math.cos(position * Math.PI * 2 - t * 0.35) * 0.22;
      const displacement = envelope * amplitude * (carrier + overtone + separation) * 40 * pulse;
      y = MIDPOINT + Math.tanh(displacement / 42) * 42;
    }
    path += point(sample === 0 ? "M" : "L", x, y);
  }
  if (style === "tide") {
    for (let sample = ribbonBottom.length - 1; sample >= 0; sample -= 1) {
      const bottom = ribbonBottom[sample]!;
      path += point("L", bottom.x, bottom.y);
    }
    path += "Z";
  }
  return path;
}
