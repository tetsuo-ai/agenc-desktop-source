import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { QR_MAX_BYTES, qrMatrix, qrPath } from "./qr.js";

/**
 * Size and a short sha-256 of every module, for each of the eight masks, as
 * made by the `qrcode` package (1.5.4) in byte mode at level M. Recorded once
 * so that this code is held to an independent maker: an address that scans as
 * anything but itself sends money to the wrong place.
 */
const REFERENCE: Readonly<Record<string, readonly string[]>> = {
  HJsZ53Zb27b8QMRbQpuDngE44AdwCGxvEZr61Zmxw1xK: [
    "33:090f03f73ae7daa3",
    "33:b13894bcf8b1930a",
    "33:45c941097b6a3b41",
    "33:c17f5ceb3267f8fc",
    "33:1914aef1c443b485",
    "33:8672f60f89949005",
    "33:3d2c2f29b4c3edf7",
    "33:5ac31635f3736a3e",
  ],
  "11111111111111111111111111111111": [
    "29:ed00a5405d206bcf",
    "29:4d86ef39f511f7b2",
    "29:8308d82fe6b7ff9f",
    "29:8fc5c3bab0bddc0a",
    "29:a322a17fd6c1e1b8",
    "29:1ee36d9515d29505",
    "29:640541f1c02dc237",
    "29:64403c4f53891d6e",
  ],
  a: [
    "21:8ac8f40772e90e7a",
    "21:515ea07c22c0233f",
    "21:486939cafb082ffb",
    "21:37bb5b6a268840e1",
    "21:67ee6ba5d88ed1c9",
    "21:2e7add7dfd3288d4",
    "21:932daafddc289403",
    "21:93fcbba8151e482d",
  ],
  ["x".repeat(QR_MAX_BYTES)]: [
    "41:27721903f3d5343e",
    "41:2bae17f65265e821",
    "41:add50156f4111e51",
    "41:7c10b09ae528505d",
    "41:4a30d4d3ce9b06f7",
    "41:8e65c3d37d7c0901",
    "41:758b4b6a6d002509",
    "41:70181821f4858235",
  ],
};

function fingerprint(modules: readonly (readonly boolean[])[]): string {
  const bits = modules.map((row) => row.map((dark) => (dark ? "1" : "0")).join("")).join("");
  return `${modules.length}:${createHash("sha256").update(bits).digest("hex").slice(0, 16)}`;
}

describe("qrMatrix", () => {
  it("makes the same code as an independent maker, for every mask", () => {
    for (const [text, expected] of Object.entries(REFERENCE)) {
      for (let mask = 0; mask < 8; mask += 1) {
        expect(fingerprint(qrMatrix(text, mask)), `${text.slice(0, 12)} mask ${mask}`).toBe(expected[mask]);
      }
    }
  });

  it("chooses one of the eight masks by itself", () => {
    for (const [text, expected] of Object.entries(REFERENCE)) {
      expect(expected).toContain(fingerprint(qrMatrix(text)));
    }
  });

  it("is square, with the three corner squares in place", () => {
    const modules = qrMatrix("HJsZ53Zb27b8QMRbQpuDngE44AdwCGxvEZr61Zmxw1xK");
    const size = modules.length;
    expect(modules.every((row) => row.length === size)).toBe(true);
    for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
      const corner = modules.slice(top, top + 7).map((row) => row.slice(left, left + 7).map((dark) => (dark ? "#" : ".")).join(""));
      expect(corner).toEqual(["#######", "#.....#", "#.###.#", "#.###.#", "#.###.#", "#.....#", "#######"]);
    }
  });

  it("refuses more than it can hold, and a mask that does not exist", () => {
    expect(() => qrMatrix("x".repeat(QR_MAX_BYTES + 1))).toThrow(/at most 106 bytes/);
    // Two bytes each in UTF-8: 54 of them is 108 bytes.
    expect(() => qrMatrix("é".repeat(54))).toThrow(/at most 106 bytes/);
    expect(() => qrMatrix("a", 8)).toThrow(/0 to 7/);
  });
});

describe("qrPath", () => {
  it("draws every dark module once, inside a light border", () => {
    const modules = qrMatrix("a");
    const { size, path } = qrPath(modules);
    expect(size).toBe(21 + 8);
    // Each piece is "M<x> <y>h<run>v1h-<run>z": add the runs back up.
    let drawn = 0;
    for (const piece of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
      const [, x, y, run, back] = piece.map(Number) as [number, number, number, number, number];
      expect(back).toBe(run);
      expect(x).toBeGreaterThanOrEqual(4);
      expect(y).toBeGreaterThanOrEqual(4);
      expect(x + run).toBeLessThanOrEqual(size - 4);
      for (let step = 0; step < run; step += 1) expect(modules[y - 4]![x - 4 + step]).toBe(true);
      drawn += run;
    }
    expect(drawn).toBe(modules.flat().filter(Boolean).length);
    expect(path.replace(/M\d+ \d+h\d+v1h-\d+z/g, "")).toBe("");
  });
});
