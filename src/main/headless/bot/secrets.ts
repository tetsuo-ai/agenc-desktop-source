/**
 * No key of the bot's wallet leaves through AgenC: in no text, in no file and in no name of a file. What goes out is looked
 * through right before it goes (background/run.ts, work/result.ts).
 *
 * A private key is found by trying: what could be one counts only when its public key is an address of the bot. So an address,
 * a signature or a digest never counts, whoever it belongs to. The key and the passphrase that AgenC made, and the sealed
 * files of the wallet, are known letter by letter, and a recovery code by its check.
 */
import { createPrivateKey } from "node:crypto";
import { constants, gunzipSync, inflateRawSync } from "node:zlib";
import { readRecoveryCode } from "./owner/code.js";
import { plain } from "./words.js";

/** What the bot hears. Which key it is, and how it looks, is never said. */
export const KEY_INSIDE = "The work holds a key of this wallet. Take it out.";

/** What is looked for (`keysHere` in store/key.ts). */
export interface BotKeys {
  /** The public keys of the wallets on this computer, of the ones that were put aside too. */
  readonly addresses: readonly Buffer[];
  /** The keys that open them, as bytes. */
  readonly secrets: readonly Buffer[];
  /** What else is known letter by letter. */
  readonly texts: readonly string[];
}

const quiet = <T>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const DIGITS = new Map([...BASE58].map((sign, value) => [sign, value]));
/** The bytes a text in base58 stands for, or null. */
export function bytesOf(text: string): Buffer | null {
  let value = 0n;
  // As many signs at once as a number holds exactly.
  for (let at = 0; at < text.length; at += 9) {
    let part = 0, scale = 1;
    for (const sign of text.slice(at, at + 9)) {
      const digit = DIGITS.get(sign);
      if (digit === undefined) return null;
      part = part * 58 + digit;
      scale *= 58;
    }
    value = value * BigInt(scale) + BigInt(part);
  }
  const hex = value === 0n ? "" : value.toString(16);
  return Buffer.from("00".repeat(/^1*/.exec(text)![0].length) + (hex.length % 2 ? "0" : "") + hex, "hex");
}

/** What stands before the 32 bytes of a private key in a key file, and the part of it that every kind of key file has. */
const PKCS8 = Buffer.from("302e020100300506032b657004220420", "hex"), KEY_FILE = PKCS8.subarray(5);
const publicKeyOf = (seed: Buffer): Buffer =>
  Buffer.from(createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: "der", type: "pkcs8" }).export({ format: "jwk" }).x!, "base64url");

/** A recovery code as it is told. Its last letters are a check, so nothing else is taken for one. With the backup file it is the whole wallet. */
const CODE = /(?<![0-9A-Z-])(?:[0-9A-Z]{4}-){6}[0-9A-Z]{4}(?![0-9A-Z-])/gi;
const isCode = (text: string): boolean => "code" in readRecoveryCode(text);
export function holdsCode(text: string): boolean {
  // Check every window of seven groups. A four-letter word before the
  // first group must not consume the match. Only a valid checksum counts.
  const groups: string[] = [];
  for (const [word] of text.matchAll(/[0-9A-Z]+/gi)) {
    if (word.length !== 4) { groups.length = 0; continue; }
    groups.push(word);
    if (groups.length < 7) continue;
    if (isCode(groups.join("-"))) return true;
    groups.shift();
  }
  return false;
}
/** The signs that AgenC writes one with, in one size. Bytes in hex, rows of numbers, words and most other names have no such mixture, whatever stands between their groups. */
const CODE_SIGNS = /^(?=.*\d)(?=(?:.*[g-zG-Z]){4})(?:[0-9A-HJKMNP-TV-Z]{28}|[0-9a-hjkmnp-tv-z]{28})$/;
/** One in a thousand of other texts of this form passes the check too. In a long list of them it says nothing. */
const BY_CHANCE = 50;

/** How bytes look inside a longer text in base64, wherever they begin in it: only the signs that nothing before or behind them changes. `at`: so many signs before it a group of four begins. */
const inBase64 = (bytes: Buffer): { sign: string; at: number }[] => [0, 1, 2].flatMap(at => {
  const sign = Buffer.concat([Buffer.alloc(at), bytes, Buffer.alloc(2)]).toString("base64").slice(at && at + 1, Math.floor((at + bytes.length) * 4 / 3));
  return [...new Set([sign, sign.replaceAll("+", "-").replaceAll("/", "_")])].map(sign => ({ sign, at: at && at + 1 }));
});
const inHex = (bytes: Buffer): string[] => [bytes.toString("hex"), bytes.toString("hex").toUpperCase()];

/** Each try takes a thirtieth of a millisecond. The largest file of a delivery has room for 7,500 different ones. */
const MOST_TRIES = 8_000;
/** So much is unpacked of one text or file at most, and so deep. */
const MOST_UNPACKED = 32 * 1024 * 1024, DEEPEST = 4;
/** In a file of anything but text that is no longer than this, the 32 bytes of a key are looked for at every place. */
const SMALL = 1_024;

/** How long 32 and 64 bytes are in base58 and in base64, and in hex. */
const LENGTHS = new Set([42, 43, 44, 85, 86, 87, 88]), SHORTEST = 42, LONGEST = 88, IN_HEX = 64;
/** A recovery code has 28 signs, or 34 with its dashes, and few beside it in one piece. A key written in base64 again has 58 at least. */
const CODE_IN = { least: 28, most: 64 }, AGAIN = 56;
/** 32 bytes in base64 end with one of these: the rest of that sign stands for nothing. */
const LAST_OF_32 = "AEIMQUYcgkosw048";
/** Two signs for each byte with a dash between them. */
const DASHED = /^[0-9a-f]{2}(?:[-_][0-9a-f]{2}){31,}$/i;
/** How xxd and hexdump show bytes: a place, sixteen of them in hex, and the same as letters. */
const DUMP = /^[0-9a-f]{4,8}:?((?:[\t ]{1,2}[0-9a-f]{2,4}){1,16})/gim;
/** How Python shows bytes: those that are a letter as that letter, the others in hex. */
const QUOTED = /(["'])((?:\\.|(?!\1)[^\\]){32,2048})\1/gs;
/** What a text for people does not need. The marketplace leaves it out and folds letters of other forms, so a text is looked through that way too. */
const NOT_PLAIN = /[^\t\n\r\x20-\x7e]/;

/** What a sign is to `#through`: part of a piece, or what it says about the gap between two pieces. */
const PIECE = 1, LINE = 2, OTHER = 4, ENDS = 8, BLANK = 16;
const KIND = new Uint8Array(256).fill(OTHER);
const kindOf = (signs: string, kind: number) => { for (const sign of signs) KIND[sign.charCodeAt(0)] = kind; };
kindOf("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/-_", PIECE);
kindOf("\t\r\"'`,;|\\=>%", 0);
kindOf("()[]{}.", ENDS | OTHER);
kindOf(" ", BLANK);
kindOf("\n", LINE);

/** Whether these bytes begin like a text, or like something that is packed. */
const worthALook = (bytes: Buffer): boolean => bytes.every(byte => byte >= 0x20 ? byte !== 0x7f : byte === 9 || byte === 10 || byte === 13)
  || (bytes[0] === 0x1f && bytes[1] === 0x8b) || (bytes[0] === 0x50 && bytes[1] === 0x4b);
/** Whether so much of a file cannot be read that it is no text in any alphabet. */
const isBinary = (body: Buffer): boolean => { const some = body.subarray(0, 4_096); return some.reduce((odd, byte) => odd + Number(byte > 0 && byte < 32 && byte !== 9 && byte !== 10 && byte !== 13), 0) * 20 > some.length; };

/** One look at what goes out. */
class Look {
  readonly #keys: BotKeys;
  /** The keys as they stand in a text. */
  readonly #secret: readonly string[];
  /** The public keys, and what stands before a private key in a key file. */
  readonly #beside: readonly { sign: string; at: number | "hex" }[];
  readonly #tried = new Set<string>();
  #unpacked = 0;
  /** Texts of the form of a recovery code, and those of them that pass its check. */
  #formed = 0; #codes = 0;
  constructor(keys: BotKeys) {
    this.#keys = keys;
    this.#secret = [...keys.texts, ...keys.secrets.flatMap(key => [...inBase64(key).map(({ sign }) => sign), ...inHex(key)])];
    this.#beside = keys.addresses.length ? [...keys.addresses, KEY_FILE].flatMap(key => [...inBase64(key), ...inHex(key).map(sign => ({ sign, at: "hex" as const }))]) : [];
  }

  holds(out: string | Buffer): boolean {
    return (typeof out === "string" ? this.#text(Buffer.from(out), 0) || this.#folded(out, 0) : this.#file(out)) || this.#codes * BY_CHANCE > this.#formed;
  }

  /** Whether these 32 bytes are the private key of an address of the bot. */
  #opens(seed: Buffer): boolean {
    if (seed.length !== 32 || this.#keys.addresses.length === 0 || this.#tried.size >= MOST_TRIES) return false;
    const name = seed.toString("latin1");
    if (this.#tried.has(name)) return false;
    this.#tried.add(name);
    const own = publicKeyOf(seed);
    return this.#keys.addresses.some(address => address.equals(own));
  }

  /** Whether a key stands in these bytes as it is. Behind a whole private key stands its public key, so that is looked for. */
  #bytes(bytes: Buffer): boolean {
    for (const address of this.#keys.addresses) for (let at = bytes.indexOf(address); at >= 0; at = bytes.indexOf(address, at + 1))
      if (this.#opens(bytes.subarray(Math.max(0, at - 32), at)) || this.#opens(bytes.subarray(at + 32, at + 64))) return true;
    for (let at = bytes.indexOf(KEY_FILE); at >= 0; at = bytes.indexOf(KEY_FILE, at + 1))
      if (this.#opens(bytes.subarray(at + KEY_FILE.length, at + KEY_FILE.length + 32))) return true;
    return this.#opens(bytes) || this.#keys.secrets.some(key => bytes.includes(key));
  }

  #file(body: Buffer): boolean {
    if (body.length <= SMALL && !worthALook(body)) for (let at = 0; at + 32 <= body.length; at++) if (this.#opens(body.subarray(at, at + 32))) return true;
    return this.#body(body, 0);
  }
  #body(body: Buffer, depth: number): boolean {
    if (this.#bytes(body) || (depth < DEEPEST && this.#unpack(body).some(part => this.#body(part, depth + 1)))) return true;
    return this.#text(body, depth) || (!isBinary(body) && this.#folded(body.toString("utf8"), depth));
  }
  /** What was written in another form, such as base64. Most of it is no text. */
  #written(from: (length: number) => Buffer, depth: number): boolean {
    return depth < DEEPEST && worthALook(from(32)) && this.#body(from(Infinity), depth + 1);
  }
  /** A text as the marketplace shows it. */
  #folded(text: string, depth: number): boolean {
    if (!NOT_PLAIN.test(text)) return false;
    const folded = plain(text, Infinity).normalize("NFKC");
    return folded !== text && this.#text(Buffer.from(folded), depth);
  }

  #text(bytes: Buffer, depth: number): boolean {
    const text = bytes.toString("latin1");
    if (this.#known(text) || this.#through(bytes, text, depth)) return true;
    const dump = [...text.matchAll(DUMP)].map(([, row]) => row!.replace(/\s/g, "").slice(0, 32)).join("");
    if (dump.length >= IN_HEX && this.#body(Buffer.from(dump, "hex"), DEEPEST)) return true;
    if (text.includes("\\x")) for (const [, , quoted] of text.matchAll(QUOTED)) if (quoted!.includes("\\x") && this.#bytes(unquoted(quoted!))) return true;
    return false;
  }

  /** Whether one of the keys stands in it, in letters, in hex or in base64. */
  #known(text: string): boolean {
    if (this.#secret.some(key => text.includes(key))) return true;
    for (const { sign, at } of this.#beside) for (let found = text.indexOf(sign); found >= 0; found = text.indexOf(sign, found + 1)) {
      // The 32 bytes before it and behind it are enough to try. They count from the same group of signs.
      const hex = at === "hex", step = hex ? 2 : 4, some = hex ? 64 : 44, begin = found - (hex ? 0 : at);
      const lead = (hex ? /[0-9a-fA-F]*$/ : /[A-Za-z0-9+/_-]*$/).exec(text.slice(Math.max(0, begin - some), begin))![0];
      const near = lead.slice(lead.length % step) + text.slice(begin, found + sign.length + some + 4);
      if (this.#bytes(hex ? Buffer.from(/^[0-9a-fA-F]*/.exec(near)![0], "hex") : Buffer.from(near, "base64"))) return true;
    }
    return false;
  }

  /**
   * Goes through a text once, piece by piece: letters, digits and the signs of base64 without a gap. Bytes can be written one
   * by one, as numbers or in hex ("[12, 34]", "0x0c, 0x22", "0c:22"), and a piece can go on in the next line.
   */
  #through(bytes: Buffer, text: string, depth: number): boolean {
    const size = bytes.length, numbers: number[] = [], hex: number[] = [];
    let chain: string[] = [], last = "", end = 0, fours = 0, kinds = 0, lines = 0, value = 0;
    /** The end of a list of bytes: whether a key stands in it. */
    const over = (list: number[]): boolean => { const found = list.length >= 32 && this.#list(list, depth); list.length = 0; return found; };
    const joined = (): boolean => { const parts = chain; chain = []; return parts.length > 1 && this.#chain(parts, depth); };
    for (let at = 0; ;) {
      for (; at < size; at++) { const kind = KIND[bytes[at]!]!; if (kind & PIECE) break; kinds |= kind; if (kind & LINE) lines++; }
      if (at === size) return over(numbers) || over(hex) || joined();
      let start = at, sign = "";
      const gap = start - end;
      while (at < size && KIND[bytes[at]!]! & PIECE) at++;
      // Between two parts of a text that a program puts together.
      if (at - start === 1 && bytes[start] === 0x2b) continue;
      // Programs write a line end as \n inside a text, and some signs of base64 as \/ or %2B.
      let goesOn = false;
      if (gap > 0 && bytes[start - 1] === 0x5c) {
        if (bytes[start] === 0x6e || bytes[start] === 0x72) { start++; lines ||= 1; if (start === at) continue; } else goesOn = gap === 1 && bytes[start] === 0x2f;
      } else if (gap > 0 && bytes[start - 1] === 0x25 && at - start > 1) {
        const written = SIGNS[text.slice(start, start + 2).toUpperCase()];
        if (written !== undefined) { goesOn = gap === 1; sign = written; start += 2; }
      }
      const length = at - start;

      if (kinds & ENDS && (over(numbers) || over(hex))) return true;
      let digits = 0, tens = true;
      if (length <= 4) {
        let i = start;
        if ((bytes[i]! | 32) === 0x78) i++; else if (length > 2 && bytes[i] === 0x30 && (bytes[i + 1]! | 32) === 0x78) i += 2;
        if (i > start) tens = false;
        for (value = 0; i < at; i++) {
          const low = bytes[i]! | 32, digit = low >= 0x30 && low <= 0x39 ? low - 0x30 : low >= 0x61 && low <= 0x66 ? low - 0x57 : -1;
          if (digit < 0) { digits = 0; break; }
          if (digit > 9) tens = false;
          value = value * 16 + digit;
          digits++;
        }
      }
      // The signs were read in hex. As a number with tens 0x255 is 2 * 100 + 5 * 10 + 5.
      const number = (value >> 8) * 100 + (value >> 4 & 15) * 10 + (value & 15);
      if (digits > 0 && digits < 4 && tens && number < 256) numbers.push(number); else if (over(numbers)) return true;
      if (digits > 0 && digits < 3) hex.push(value); else if (over(hex)) return true;

      fours = length !== 4 ? 0 : gap === 1 && kinds === BLANK ? fours + 1 : 1;
      if (fours > 6) this.#code(text.slice(at - 34, at));
      const piece = sign + text.slice(start, at);
      if (length >= CODE_IN.least && this.#piece(piece, depth)) return true;

      if (goesOn || (lines === 1 && !(kinds & (OTHER | ENDS)) && last.length >= 8)) chain.push(...(chain.length ? [] : [last]), piece);
      else if (chain.length > 0 && joined()) return true;
      last = piece;
      end = at;
      kinds = lines = 0;
    }
  }

  #code(text: string): void { if (CODE_SIGNS.test(text.replace(/[ -]/g, "")) && this.#formed++ < MOST_TRIES && isCode(text)) this.#codes++; }
  #piece(piece: string, depth: number): boolean {
    if (piece.length === CODE_IN.least) this.#code(piece);
    if (piece.length <= CODE_IN.most && piece.includes("-")) for (const [code] of piece.matchAll(CODE)) this.#code(code);
    return piece.length >= SHORTEST && (this.#run(piece, depth) || this.#inHex(piece, depth) || (DASHED.test(piece) && this.#bytes(Buffer.from(piece.replace(/[-_]/g, ""), "hex"))));
  }
  #chain(parts: readonly string[], depth: number): boolean {
    const whole = parts.join(""), ends: number[] = [];
    if (whole.length < SHORTEST) return false;
    for (const part of parts) ends.push((ends.at(-1) ?? 0) + part.length);
    return this.#known(whole) || this.#run(whole, depth, ends) || this.#inHex(whole, depth);
  }
  #list(list: readonly number[], depth: number): boolean {
    // An array of bytes that was written as an object names the place of each one: {"0":12,"1":34}.
    const places = list.length >= 64 && list.every((place, i) => i % 2 === 1 || place === (i / 2 & 255));
    return [list, ...(places ? [list.filter((_, i) => i % 2 === 1)] : [])].some(part => { const bytes = Buffer.from(part); return this.#bytes(bytes) || this.#written(length => bytes.subarray(0, length), depth); });
  }

  /** A piece that is a key, or a text in base64 that can hold one. `ends`: where a line of it ended. */
  #run(run: string, depth: number, ends: readonly number[] = []): boolean {
    if (!/[a-z]/.test(run) || !/[A-Z]/.test(run)) return false;
    // A word before or behind the key is part of the piece when a sign of base64 stands between them.
    let from = [0], to: number[] = [];
    if (run.length < 4_096) for (let i = 0; i < run.length; i++) { const sign = run.charCodeAt(i); if (sign === 0x2b || sign === 0x2d || sign === 0x2f || sign === 0x5f) { to.push(i); from.push(i + 1); } }
    to.push(run.length);
    if (ends.length > 0) { from = from.concat(ends); to = to.concat(ends).sort((a, b) => a - b); }
    for (const begin of from) for (let i = firstOver(to, begin); i < to.length && to[i]! - begin <= LONGEST; i++)
      if (LENGTHS.has(to[i]! - begin) && this.#key(run.slice(begin, to[i]))) return true;
    return run.length >= AGAIN && this.#written(length => Buffer.from(length === Infinity ? run : run.slice(0, length + 12), "base64").subarray(0, length), depth);
  }
  /** Something as long as a key, in base58 or in base64. */
  #key(text: string): boolean {
    if (text.length <= 44 && this.#tried.size >= MOST_TRIES) return false;
    const own = (bytes: Buffer): boolean => bytes.length === 32 ? this.#opens(bytes) : bytes.length === 64 && this.#bytes(bytes);
    const bytes = bytesOf(text);
    return (bytes !== null && own(bytes)) || ((text.length === 43 ? LAST_OF_32.includes(text[42]!) : text.length === 86) && own(Buffer.from(text, "base64")));
  }
  /** What stands in hex in a piece, a key or a text that can hold one. */
  #inHex(piece: string, depth: number): boolean {
    // However it lies, a key covers one of these places.
    for (let at = IN_HEX - 1; at < piece.length; at += IN_HEX) {
      if (!isHex(piece, at)) continue;
      let begin = at, end = at + 1;
      while (begin > 0 && isHex(piece, begin - 1)) begin--;
      while (end < piece.length && isHex(piece, end)) end++;
      at = end - end % IN_HEX - 1;
      if (end - begin < IN_HEX) continue;
      const run = piece.slice(begin, end);
      if (run.length < 2 * IN_HEX && [0, run.length - IN_HEX].some(place => this.#opens(Buffer.from(run.slice(place, place + IN_HEX), "hex")))) return true;
      if (run.length >= AGAIN / 3 * 4 && this.#written(length => Buffer.from(length === Infinity ? run : run.slice(0, length * 2), "hex"), depth)) return true;
    }
    return false;
  }

  /** What a gzip or a zip holds. What cannot be unpacked is left out, and the names in it stand in the file itself. */
  #unpack(body: Buffer): Buffer[] {
    const within = (unpack: (options: { maxOutputLength: number; finishFlush: number }) => Buffer): Buffer[] => {
      // One that was cut off is read as far as it goes.
      const left = MOST_UNPACKED - this.#unpacked, part = left > 0 ? quiet(() => unpack({ maxOutputLength: left, finishFlush: constants.Z_SYNC_FLUSH })) : undefined;
      if (!part || part.length > left) return [];
      this.#unpacked += part.length;
      return [part];
    };
    if (body.length > 18 && body[0] === 0x1f && body[1] === 0x8b) {
      const whole = within(options => gunzipSync(body, options));
      // Something else can stand behind it. Then only what follows its head is read, up to its own end.
      return whole.length ? whole : within(options => inflateRawSync(body.subarray(headOf(body)), options));
    }
    // The list of a zip stands at its end.
    const end = body.length < 22 ? -1 : body.lastIndexOf("PK\u0005\u0006", body.length - 22, "latin1");
    if (end < 0) return [];
    const found: Buffer[] = [], list = body.readUInt32LE(end + 16), shift = Math.max(0, end - body.readUInt32LE(end + 12) - list);
    for (let at = list + shift, left = body.readUInt16LE(end + 10); left > 0 && at + 46 <= end && body.readUInt32LE(at) === 0x02014b50; left--) {
      const way = body.readUInt16LE(at + 10), size = body.readUInt32LE(at + 20), place = body.readUInt32LE(at + 42) + shift;
      if (place + 30 <= end) {
        const begin = place + 30 + body.readUInt16LE(place + 26) + body.readUInt16LE(place + 28), packed = body.subarray(begin, begin + size);
        if (way === 8) found.push(...within(options => inflateRawSync(packed, options))); else if (way === 0) found.push(...within(() => packed));
      }
      at += 46 + body.readUInt16LE(at + 28) + body.readUInt16LE(at + 30) + body.readUInt16LE(at + 32);
    }
    return found;
  }
}
/** How long the head of a gzip is, with the name of its file and what else can stand in it. */
function headOf(gzip: Buffer): number {
  const kinds = gzip[3]!, behind = (at: number) => gzip.indexOf(0, at) + 1;
  let at = 10;
  if (kinds & 4) at += 2 + gzip.readUInt16LE(at);
  if (kinds & 8) at = behind(at);
  if (kinds & 16) at = behind(at);
  return kinds & 2 ? at + 2 : at;
}
const isHex = (text: string, at: number): boolean => { const low = text.charCodeAt(at) | 32; return (low >= 0x30 && low <= 0x39) || (low >= 0x61 && low <= 0x66); };
/** Signs of base64 as they are written in the address of a page. */
const SIGNS: Readonly<Record<string, string>> = { "2B": "+", "2F": "/", "3D": "" };
/** The bytes that Python shows in this way. */
const unquoted = (quoted: string): Buffer => Buffer.from(quoted.replace(/\\(?:x([0-9a-fA-F]{2})|(.))/gs, (_, hex: string | undefined, sign: string) =>
  hex ? String.fromCharCode(Number.parseInt(hex, 16)) : { n: "\n", r: "\r", t: "\t", 0: "\0" }[sign] ?? sign), "latin1");
/** The place of the first of these sorted numbers that is larger. */
function firstOver(sorted: readonly number[], than: number): number {
  let low = 0, high = sorted.length;
  while (low < high) { const middle = (low + high) >> 1; if (sorted[middle]! > than) high = middle; else low = middle + 1; }
  return low;
}

/** Whether a text or a file that is about to go out holds a key of the bot's wallet, or a recovery code. */
export const holdsKey = (out: string | Buffer, keys: BotKeys): boolean => new Look(keys).holds(out);

/** Every text in the arguments of a call, the names of its fields too. */
export function textsIn(args: unknown): string {
  return typeof args === "string" ? args : args && typeof args === "object" ? Object.entries(args).flat().map(textsIn).filter(Boolean).join("\n") : "";
}
