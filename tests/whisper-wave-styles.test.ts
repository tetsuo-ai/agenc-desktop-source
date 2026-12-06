import { describe, expect, it } from "vitest";
import {
  WHISPER_WAVE_COLORS,
  WHISPER_WAVE_HEIGHT,
  WHISPER_WAVE_STRANDS,
  WHISPER_WAVE_STYLES,
  WHISPER_WAVE_WIDTH,
  isWhisperWaveStyle,
  whisperWavePath,
  whisperSplitSignalPath,
} from "../src/renderer/src/whisperWaveStyles.js";

function coordinates(path: string): { x: number; y: number }[] {
  return Array.from(path.matchAll(/[ML](-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g), match => ({
    x: Number(match[1]), y: Number(match[2]),
  }));
}

function originalAurora(time: number, strand: number, energy: number, processing: number): string {
  const layer = (strand - 4) / 4;
  let path = "";
  for (let point = 0; point <= 160; point += 1) {
    const position = point / 160;
    const envelope = Math.pow(Math.sin(position * Math.PI), 1.25);
    const pulse = 0.94 + Math.sin(time * 0.73) * 0.06;
    const carrier = Math.sin(position * Math.PI * (7.2 + processing * 0.8) - time * 1.65 + layer * 1.15) * 0.8;
    const overtone = Math.sin(position * Math.PI * 3.4 + time * 0.62 + layer * 0.8) * 0.16;
    const separation = layer * Math.cos(position * Math.PI * 2 - time * 0.35) * 0.22;
    const displacement = envelope * energy * (carrier + overtone + separation) * 40 * pulse;
    const y = 48 + Math.tanh(displacement / 42) * 42;
    path += `${point === 0 ? "M" : "L"}${(position * 800).toFixed(1)},${y.toFixed(2)}`;
  }
  return path;
}

describe("Whisper wave styles", () => {
  it("keeps 13 equalizer bars on each side of the centered control at different widths", () => {
    for (const gap of [40, 80, 120, 220]) {
      const points = Array.from({ length: WHISPER_WAVE_STRANDS }, (_, strand) =>
        coordinates(whisperSplitSignalPath(1.8, strand, 1, 0, gap))).flat();
      expect(points).toHaveLength(52);
      expect(points.filter(point => point.x < 400)).toHaveLength(26);
      expect(points.filter(point => point.x > 400)).toHaveLength(26);
      for (const point of points) {
        expect(Math.abs(point.x - 400)).toBeGreaterThanOrEqual(gap);
        expect(points).toContainEqual({ x: Number((800 - point.x).toFixed(1)), y: point.y });
      }
    }
  });

  it("animates split bars and bounds invalid geometry inputs", () => {
    const initial = whisperSplitSignalPath(1.8, 4, 1, 0, 80);
    expect(initial).toBe(whisperSplitSignalPath(1.8, 4, 1, 0, 80));
    expect(initial).not.toBe(whisperSplitSignalPath(2.8, 4, 1, 0, 80));
    expect(initial).not.toBe(whisperSplitSignalPath(1.8, 4, 0.2, 0, 80));
    expect(initial).not.toBe(whisperSplitSignalPath(1.8, 4, 1, 1, 80));
    for (const value of [NaN, Infinity, -Infinity, -1, Number.MAX_VALUE]) {
      const path = whisperSplitSignalPath(value, value, value, value, value);
      expect(path).not.toMatch(/NaN|Infinity|undefined/);
      expect(coordinates(path).every(({ x, y }) => x >= 20 && x <= 780 && y >= 11 && y <= 85)).toBe(true);
    }
  });

  it("offers the original and exactly four distinct additional styles", () => {
    expect(WHISPER_WAVE_STYLES.map(style => style.id)).toEqual(["aurora", "tide", "ember", "prism", "signal"]);
    expect(new Set(WHISPER_WAVE_STYLES.map(style => style.label)).size).toBe(5);
    expect(new Set(WHISPER_WAVE_STYLES.map(style => WHISPER_WAVE_COLORS[style.id].join())).size).toBe(5);
    for (const style of WHISPER_WAVE_STYLES) {
      expect(style.description.length).toBeGreaterThan(5);
      expect(isWhisperWaveStyle(style.id)).toBe(true);
      expect(WHISPER_WAVE_COLORS[style.id]).toHaveLength(7);
    }
  });

  it.each([undefined, null, 1, {}, [], "", "unknown", "Aurora", "__proto__", "constructor"])("rejects unsupported persisted values: %j", value => {
    expect(isWhisperWaveStyle(value)).toBe(false);
  });

  it("preserves the original Aurora geometry across intensity and processing states", () => {
    for (const time of [0, 1.8, 11.75]) {
      for (let strand = 0; strand < WHISPER_WAVE_STRANDS; strand += 1) {
        for (const energy of [0.2, 0.65, 1, 1.28]) {
          for (const processing of [0, 0.45, 1]) {
            expect(whisperWavePath("aurora", time, strand, energy, processing)).toBe(originalAurora(time, strand, energy, processing));
          }
        }
      }
    }
  });

  it("uses different geometry, not only different colors", () => {
    for (const time of [0, 1.8, 3.7]) {
      expect(new Set(WHISPER_WAVE_STYLES.map(style => whisperWavePath(style.id, time, 4, 1, 0))).size).toBe(5);
    }
    expect(whisperWavePath("tide", 1.8, 4, 1, 0)).toMatch(/Z$/);
    const bars = whisperWavePath("signal", 1.8, 4, 1, 0);
    expect(bars.match(/M/g)).toHaveLength(3);
    expect(bars.match(/L/g)).toHaveLength(3);
    const points = coordinates(bars);
    expect(points.every((point, index) => index % 2 === 0 || point.x === points[index - 1]!.x)).toBe(true);
  });

  for (const { id } of WHISPER_WAVE_STYLES) {
    it(`${id} animates, reacts to volume and processing, and has a deterministic preview`, () => {
      for (let strand = 0; strand < WHISPER_WAVE_STRANDS; strand += 1) {
        const initial = whisperWavePath(id, 1.8, strand, 1, 0);
        expect(initial).toBe(whisperWavePath(id, 1.8, strand, 1, 0));
        expect(initial).not.toBe(whisperWavePath(id, 2.8, strand, 1, 0));
        expect(initial).not.toBe(whisperWavePath(id, 1.8, strand, 0.1, 0));
        expect(initial).not.toBe(whisperWavePath(id, 1.8, strand, 1, 1));
      }
    });

    it(`${id} keeps finite geometry inside the sidebar's viewBox, including extreme input`, () => {
      const cases = [
        [0, 0, 0], [1.8, 0.2, 0], [1.8, 0.65, 0], [1.8, 1, 0], [1.8, 1.28, 1],
        [42, 1.664, 0.5], [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE],
        [-Number.MAX_VALUE, Number.MAX_VALUE, -1], [NaN, NaN, NaN],
        [Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity], [1.8, -1, 2],
      ] as const;
      for (const [time, energy, processing] of cases) {
        for (let strand = 0; strand < WHISPER_WAVE_STRANDS; strand += 1) {
          const path = whisperWavePath(id, time, strand, energy, processing);
          expect(path).not.toMatch(/NaN|Infinity|undefined/);
          const points = coordinates(path);
          expect(points.length).toBeGreaterThan(2);
          expect(points.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)
            && point.x >= 0 && point.x <= WHISPER_WAVE_WIDTH
            && point.y >= 6 && point.y <= WHISPER_WAVE_HEIGHT - 6)).toBe(true);
        }
      }
    });
  }
});
