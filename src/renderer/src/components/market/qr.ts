/**
 * A small QR code maker, for showing an address a phone can scan.
 *
 * It lives here instead of coming from a package on purpose: this code decides
 * which address a person's money is sent to, so nothing outside the app gets a
 * say in it. It is checked against a fixed, independently verified code in
 * qr.test.ts.
 *
 * Byte mode, error correction level M, versions 1 to 6 (up to 106 bytes),
 * which is more than any address needs.
 */

/** Per version, level M: [data codewords per block, error codewords per block, blocks]. */
const LEVEL_M: readonly (readonly [number, number, number])[] = [
  [16, 10, 1],
  [28, 16, 1],
  [44, 26, 1],
  [32, 18, 2],
  [43, 24, 2],
  [27, 16, 4],
];

/** The most bytes a code made here can hold. */
export const QR_MAX_BYTES = 106;

// GF(256) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let value = 1;
  for (let power = 0; power < 255; power += 1) {
    EXP[power] = value;
    LOG[value] = power;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let power = 255; power < 512; power += 1) EXP[power] = EXP[power - 255]!;
}

function multiply(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

/** The error correction codewords for one block of data. */
function errorCodewords(data: readonly number[], count: number): number[] {
  // The generator polynomial (x - 2^0)(x - 2^1)...(x - 2^(count-1)), highest power first.
  let generator = [1];
  for (let power = 0; power < count; power += 1) {
    const next = new Array<number>(generator.length + 1).fill(0);
    for (let index = 0; index < generator.length; index += 1) {
      next[index] = next[index]! ^ generator[index]!;
      next[index + 1] = next[index + 1]! ^ multiply(generator[index]!, EXP[power]!);
    }
    generator = next;
  }
  const remainder = new Array<number>(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift()!;
    remainder.push(0);
    for (let index = 0; index < count; index += 1) {
      remainder[index] = remainder[index]! ^ multiply(generator[index + 1]!, factor);
    }
  }
  return remainder;
}

/** The text as the full, interleaved codeword sequence of the smallest version that holds it. */
function codewords(bytes: Uint8Array): { readonly version: number; readonly sequence: number[] } {
  const version = LEVEL_M.findIndex(([perBlock, , blocks]) => bytes.length <= perBlock * blocks - 2) + 1;
  if (version === 0) throw new Error(`A QR code made here holds at most ${QR_MAX_BYTES} bytes.`);
  const [perBlock, errorCount, blocks] = LEVEL_M[version - 1]!;
  const capacity = perBlock * blocks;

  // Byte mode: 0100, an 8-bit length, the bytes, then a terminator and padding.
  const bits: number[] = [];
  const push = (value: number, length: number): void => {
    for (let bit = length - 1; bit >= 0; bit -= 1) bits.push((value >>> bit) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, 8);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let index = 0; index < bits.length; index += 8) {
    data.push(bits.slice(index, index + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
  }
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const dataBlocks: number[][] = [];
  const errorBlocks: number[][] = [];
  for (let block = 0; block < blocks; block += 1) {
    const slice = data.slice(block * perBlock, (block + 1) * perBlock);
    dataBlocks.push(slice);
    errorBlocks.push(errorCodewords(slice, errorCount));
  }
  const sequence: number[] = [];
  for (let index = 0; index < perBlock; index += 1) for (const block of dataBlocks) sequence.push(block[index]!);
  for (let index = 0; index < errorCount; index += 1) for (const block of errorBlocks) sequence.push(block[index]!);
  return { version, sequence };
}

const MASKS: readonly ((row: number, column: number) => boolean)[] = [
  (row, column) => (row + column) % 2 === 0,
  (row) => row % 2 === 0,
  (_row, column) => column % 3 === 0,
  (row, column) => (row + column) % 3 === 0,
  (row, column) => (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0,
  (row, column) => ((row * column) % 2) + ((row * column) % 3) === 0,
  (row, column) => (((row * column) % 2) + ((row * column) % 3)) % 2 === 0,
  (row, column) => (((row + column) % 2) + ((row * column) % 3)) % 2 === 0,
];

/** How hard a finished code is to read; the mask with the lowest score is used. */
function penalty(modules: readonly boolean[][]): number {
  const size = modules.length;
  let score = 0;
  const line = (at: (index: number) => boolean): void => {
    // Runs of five or more of one colour.
    let run = 1;
    for (let index = 1; index <= size; index += 1) {
      if (index < size && at(index) === at(index - 1)) {
        run += 1;
      } else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    // Anything that looks like a finder pattern: 1011101 with four light on either side.
    let window = 0;
    for (let index = 0; index < size; index += 1) {
      window = ((window << 1) | (at(index) ? 1 : 0)) & 0x7ff;
      if (index >= 10 && (window === 0b10111010000 || window === 0b00001011101)) score += 40;
    }
  };
  for (let index = 0; index < size; index += 1) {
    line((column) => modules[index]![column]!);
    line((row) => modules[row]![index]!);
  }
  let dark = 0;
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const colour = modules[row]![column]!;
      if (colour) dark += 1;
      // Two-by-two blocks of one colour.
      if (
        row + 1 < size &&
        column + 1 < size &&
        colour === modules[row]![column + 1] &&
        colour === modules[row + 1]![column] &&
        colour === modules[row + 1]![column + 1]
      ) {
        score += 3;
      }
    }
  }
  // How far the dark share is from one half, in steps of five percent.
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

/** The fifteen format bits for level M and one mask. */
function formatBits(mask: number): number {
  const data = mask; // Level M is 00 in the two bits above the mask.
  let remainder = data;
  for (let step = 0; step < 10; step += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

/**
 * The code for `text`: a square of modules, `true` where dark. `mask` forces
 * one of the eight masks; without it the easiest one to read is chosen.
 */
export function qrMatrix(text: string, mask?: number): boolean[][] {
  const { version, sequence } = codewords(new TextEncoder().encode(text));
  const size = 17 + 4 * version;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (row: number, column: number, dark: boolean): void => {
    if (row < 0 || column < 0 || row >= size || column >= size) return;
    modules[row]![column] = dark;
    fixed[row]![column] = true;
  };

  // The three corner squares, each with a light border.
  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let row = -1; row <= 7; row += 1) {
      for (let column = -1; column <= 7; column += 1) {
        const ring = Math.max(Math.abs(row - 3), Math.abs(column - 3));
        set(top + row, left + column, ring !== 2 && ring !== 4);
      }
    }
  }
  // The small square near the fourth corner (version 2 and up).
  if (version >= 2) {
    const centre = size - 7;
    for (let row = -2; row <= 2; row += 1) {
      for (let column = -2; column <= 2; column += 1) {
        set(centre + row, centre + column, Math.max(Math.abs(row), Math.abs(column)) !== 1);
      }
    }
  }
  // Room for the format bits, written once the mask is chosen.
  for (let index = 0; index < 9; index += 1) {
    set(index, 8, false);
    set(8, index, false);
  }
  for (let index = 0; index < 8; index += 1) {
    set(8, size - 1 - index, false);
    set(size - 1 - index, 8, false);
  }
  // The dotted lines between the corner squares. They cross the format room
  // at one module each, and that module is theirs.
  for (let index = 8; index < size - 8; index += 1) {
    set(6, index, index % 2 === 0);
    set(index, 6, index % 2 === 0);
  }
  const writeFormat = (target: boolean[][], bits: number): void => {
    const bit = (index: number): boolean => ((bits >>> index) & 1) === 1;
    for (let index = 0; index <= 5; index += 1) target[index]![8] = bit(index);
    target[7]![8] = bit(6);
    target[8]![8] = bit(7);
    target[8]![7] = bit(8);
    for (let index = 9; index < 15; index += 1) target[8]![14 - index] = bit(index);
    for (let index = 0; index < 8; index += 1) target[8]![size - 1 - index] = bit(index);
    for (let index = 8; index < 15; index += 1) target[size - 15 + index]![8] = bit(index);
    target[size - 8]![8] = true;
  };

  // The data, in a zigzag from the bottom right corner, two columns at a time.
  let placed = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      for (let side = 0; side < 2; side += 1) {
        const column = right - side;
        const upward = ((right + 1) & 2) === 0;
        const row = upward ? size - 1 - step : step;
        if (fixed[row]![column]) continue;
        if (placed < sequence.length * 8) {
          modules[row]![column] = ((sequence[placed >>> 3]! >>> (7 - (placed & 7))) & 1) === 1;
        }
        placed += 1;
      }
    }
  }

  const masked = (index: number): boolean[][] => {
    const condition = MASKS[index]!;
    const result = modules.map((row, rowIndex) =>
      row.map((dark, column) => (!fixed[rowIndex]![column] && condition(rowIndex, column) ? !dark : dark)),
    );
    writeFormat(result, formatBits(index));
    return result;
  };
  if (mask !== undefined) {
    if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new Error("A QR mask is a whole number from 0 to 7.");
    return masked(mask);
  }
  let best = masked(0);
  let bestScore = penalty(best);
  for (let index = 1; index < 8; index += 1) {
    const candidate = masked(index);
    const score = penalty(candidate);
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

/**
 * The code as one SVG path in a square of `size` units, with the light border
 * a scanner needs around it.
 */
export function qrPath(modules: readonly (readonly boolean[])[], border = 4): { readonly size: number; readonly path: string } {
  let path = "";
  for (let row = 0; row < modules.length; row += 1) {
    const line = modules[row]!;
    for (let column = 0; column < line.length; column += 1) {
      if (!line[column]) continue;
      let end = column;
      while (end + 1 < line.length && line[end + 1]) end += 1;
      path += `M${column + border} ${row + border}h${end - column + 1}v1h${column - end - 1}z`;
      column = end;
    }
  }
  return { size: modules.length + border * 2, path };
}
