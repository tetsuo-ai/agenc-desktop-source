/**
 * The words of others: a job's text, a message of a buyer, a delivery, what a seller says. Such a text can ask for money,
 * and a chat model can take that for the wish of its person. So no money is sent to an address that stands in one of them
 * (owner/chat.ts). Their words are kept as letters and digits alone: blanks, line ends, links, other alphabets and the
 * border between two fields make no difference here, as they make none to a reader.
 * The parties of a job are in fields of their own. They do not count, a person may want to pay one of them.
 * A recovery code in such a text counts as well: whoever wrote it has that wallet, so it never comes here (owner/keeping.ts).
 */
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, opendirSync, openSync, readFileSync, type Dir } from "node:fs";
import { dirname, join } from "node:path";
import type { ToolAnswer } from "./contract.js";
import { privateFolder } from "./paths.js";
import { readPrivate, writeAll, writeWhole } from "./store/lines.js";

/** So many of their letters and digits are kept, the newest. A chat model does not have more in mind. */
const MOST = 512 * 1024;
/** Fields that name somebody or something by its address or its page alone. The ones with a capital are lines of a question. */
const NAMES = new Set(["task", "pda", "id", "job", "order", "service", "buyer", "worker", "provider", "provider_id", "creator", "operator", "wallet", "signature", "order_waits",
  "price_mint", "reward_mint", "url", "link", "Task", "Buyer", "Provider", "Worker"]);
const NAME = /^(?:https:\/\/agenc\.ag\/[a-z]+\/)?[1-9A-HJ-NP-Za-km-z]{32,90}$/;
/** Of the files of jobs and deliveries. They are looked at only when money is about to leave: at so many, and letter by letter at so many bytes of them. */
const FILES = { most: 5_000, each: 4 * 1024 * 1024, bytes: 16 * 1024 * 1024 };
/** Where commands work (work/runs.ts) a whole repository can lie, and a chat reads of it what they print. So letter by letter takes seconds there and finds nothing new. */
const WORKED_IN = /\/(?:jobs|rooms|fd)\/[^/]+\/work\//;

/** Stands for a letter or digit that no address has, such as a zero or a letter of another alphabet. */
const ANY = "?";
export const signsOf = (words: string): string => words.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").replace(/[^1-9A-HJ-NP-Za-km-z]/gu, ANY);

/** The shortest part of an address that counts, and how much of it may be missing. In more signs than MOST such parts begin to turn up by chance. */
const PART = 4, MISSING = 4;
/** Whether an address can be put together from these signs, in as many parts as it takes. */
export function spell(signs: string, address: string): boolean {
  for (let at = 0; at < signs.length; at += MOST) if (spellAtOnce(signs.slice(at, at + MOST + address.length), address)) return true;
  return false;
}
function spellAtOnce(signs: string, address: string): boolean {
  const size = address.length, found = new Uint8Array(size);
  /** For each sign of the address: how long the part is that ends here, and how many of its signs are the same ones. */
  const long = new Uint8Array(size), same = new Uint8Array(size);
  for (const sign of signs) for (let i = size - 1; i >= 0; i--) {
    const equal = sign === address[i], before = i > 0 ? long[i - 1]! : 0;
    if (!equal && !(sign === ANY && before > 0)) { long[i] = same[i] = 0; continue; }
    long[i] = before + 1;
    same[i] = (before && same[i - 1]!) + Number(equal);
    if (same[i]! >= PART && same[i]! * 2 >= long[i]!) found.fill(1, i + 1 - long[i]!, i + 1);
  }
  return found.reduce((all, one) => all + one, 0) >= size - MISSING;
}

/** An address, or a recovery code: that one is read in small letters too, and with the letters that look like its digits. */
const stands = (signs: string, wanted: string): boolean => wanted.includes("-") ? spell(signs.toUpperCase().replace(/[OIL]/g, ANY), wanted.replaceAll("-", "")) : spell(signs, wanted);

/** Stream the words in display order. A deep reply must not exhaust the JS
 * stack or cause a field at the end of the reply to escape the check. */
function* wordsIn(answer: ToolAnswer): Generator<string> {
  const root = answer.data;
  if (!root || typeof root !== "object") return;
  const active = new Set<object>();
  function frame(value: object, name: string, theirs: boolean) {
    if (active.has(value)) throw new TypeError("Circular bot reply");
    active.add(value);
    const array = Array.isArray(value);
    return {
      value, name,
      theirs: theirs || (!array && typeof (value as { about?: unknown }).about === "string"),
      fields: array ? value.entries() : Object.entries(value).values(),
    };
  }
  const stack = [frame(root, "", false)];
  while (stack.length) {
    const parent = stack[stack.length - 1]!;
    const next = parent.fields.next();
    if (next.done) {
      active.delete(parent.value);
      stack.pop();
      continue;
    }
    const [key, value] = next.value;
    // Array elements inherit the field name, including the known party fields.
    const name = typeof key === "number" ? parent.name : key;
    if (value && typeof value === "object") stack.push(frame(value, name, parent.theirs));
    else if (typeof value === "string" && parent.theirs && name !== "about" && !(NAMES.has(name) && NAME.test(value))) yield value;
  }
}

/** One file for the background part and every connector: each of them adds to it, and whoever is about to send money reads all of it. */
export class Strangers {
  readonly #file: string;
  readonly #known = new Set<string>();
  /** What a full disk did not take yet. */
  #left = "";
  constructor(file: string) { this.#file = file; }

  /** Whether an address or a recovery code stands in what others wrote. */
  has(wanted: string): boolean { return stands((readPrivate(this.#file) ?? "") + this.#left, wanted); }

  /** Retain candidate addresses from contacts for the same checks as a job.
   * Keep ordinary words, safety numbers and our own lines out of this file. */
  noteMessages(rows: readonly unknown[]): void {
    if (import.meta.agencMarketOnly) return;
    const addresses: string[] = [];
    for (const raw of rows) {
      const row = raw as { from?: unknown; text?: unknown } | null;
      if (row?.from !== "contact" || typeof row.text !== "string") continue;
      const body = row.text.normalize("NFKC");
      for (const [candidate] of body.matchAll(/[1-9A-HJ-NP-Za-km-z]{16,}/gu)) addresses.push(candidate);
      // Equal-width groups (even single signs) or mixed-case / alphanumeric
      // fragments. Do not retain the surrounding sentence as a contact hint.
      const fragment = (word: string) => /.[A-Z]|[a-zA-Z]\d|\d[a-zA-Z]/.test(word);
      for (const [run] of body.matchAll(/[1-9A-HJ-NP-Za-km-z]+(?:[^\p{L}\p{N}]{1,4}[1-9A-HJ-NP-Za-km-z]+)+/gu)) {
        const chunks = run.split(/[^\p{L}\p{N}]+/u);
        for (let i = 0; i < chunks.length;) {
          let first = i++;
          while (i < chunks.length) {
            const prev = chunks[i - 1]!, next = chunks[i]!;
            if (next.length !== prev.length && !(fragment(prev) && fragment(next))) break;
            i++;
          }
          if (i - first < 2) continue;
          // A normal word may have the same width as the first or last group.
          // An address has at most 44 signs.
          let last = i, size = chunks.slice(first, last).join("").length;
          const word = (s: string) => /^[A-Za-z][a-z]+$/.test(s);
          while (size > 44 && word(chunks[first]!)) size -= chunks[first++]!.length;
          while (size > 44 && word(chunks[last - 1]!)) size -= chunks[--last]!.length;
          const joined = chunks.slice(first, last).join("");
          if (joined.length >= 28 && /\d/.test(joined) && /[A-Z]/.test(joined)) addresses.push(joined);
        }
      }
    }
    if (!addresses.length) return;
    this.note({ ok: true, text: "", data: { about: "Messages", addresses } });
    if (this.#left) throw Error("The contact address check could not be saved.");
  }

  /** Keeps the words of others in an answer, before a chat has it. */
  note(answer: ToolAnswer): void {
    if (this.#known.size > 10_000) this.#known.clear();
    for (const word of wordsIn(answer)) {
      const signs = signsOf(word);
      if (signs.length < PART) continue;
      const digest = createHash("sha256").update(signs).digest("base64");
      if (this.#known.has(digest)) continue;
      this.#known.add(digest);
      this.#left = (this.#left + signs + "\n").slice(-MOST);
    }
    if (this.#left) try { this.#save(); } catch { /* it is kept here, and goes to the disk with the next answer */ }
  }

  #save(): void {
    privateFolder(dirname(this.#file));
    const fd = openSync(this.#file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
    let size: number;
    try {
      writeAll(fd, this.#left);
      fsyncSync(fd);
      ({ size } = fstatSync(fd));
    } finally { closeSync(fd); }
    this.#left = "";
    if (size > 2 * MOST) writeWhole(this.#file, readPrivate(this.#file)!.slice(-MOST));
  }
}

/** The names in a folder, one after the other: a program can have made millions of files there. */
function* namesIn(folder: string): Generator<string> {
  let open: Dir;
  try { open = opendirSync(folder, { bufferSize: 256 }); } catch { return; }
  try { for (let entry = open.readSync(); entry; entry = open.readSync()) yield entry.name; } catch { /* It went away meanwhile. */ } finally { open.closeSync(); }
}

/**
 * Whether an address or a recovery code stands in a file that came with a job or a delivery. What lies on top in a folder comes
 * first, such as the text of a job. `open`: closed folders, and the number by which this process has what is in them open.
 */
export function inFiles(folders: readonly string[], wanted: string, open: ReadonlyMap<string, number> = new Map()): boolean {
  let { most, bytes } = FILES;
  for (let at = [...folders]; at.length > 0;) {
    const deeper: string[] = [];
    for (const folder of at) {
      for (const name of namesIn(folder)) {
        if (most-- <= 0) return false;
        const path = join(folder, name);
        let body: Buffer;
        // What a program closed to itself no chat has read either.
        try {
          const info = lstatSync(path);
          if (info.isDirectory()) deeper.push(open.has(path) ? `/proc/self/fd/${open.get(path)}` : path);
          if (!info.isFile() || info.size > FILES.each) continue;
          // A command that goes on can put something else in its place now. Nobody waits for that.
          const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          try { body = readFileSync(fd); } finally { closeSync(fd); }
        } catch { continue; }
        if (body.includes(wanted) || (!WORKED_IN.test(path) && (bytes -= body.length) >= 0 && stands(signsOf(body.toString("utf8")), wanted))) return true;
      }
    }
    at = deeper;
  }
  return false;
}
