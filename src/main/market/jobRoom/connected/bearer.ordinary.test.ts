import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { jobBearerFilter, type ReflectionLedger } from "./bearer.js";

// A stand-in credential with the character mix of a real provider key, built at run time so no key-shaped
// literal is committed. It is not a real key.
const key = ["sk", "ant", "api03", createHash("sha512").update("agenc stand-in key").digest("base64url").repeat(2).slice(0, 46)].join("-");
const ledger = (): ReflectionLedger => {
  const states = new Map<string, number[][]>();
  return { read: (tag) => states.get(tag), save: (tag, state) => void states.set(tag, state) };
};
const words = ("The quick brown fox jumps over the lazy dog while the committee reviews the quarterly figures " +
  "and the engineers argue about naming, caching, retries, and whether the old parser should finally be removed. " +
  "In the end they wrote a short summary, listed the open questions, and went home for the evening. ").repeat(40);
const code = `
import { readFileSync } from "node:fs";
export interface Entry { id: number; name: string; tags: string[] }
export function parse(path: string): Entry[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  if (!Array.isArray(raw)) throw new TypeError("expected an array");
  return raw.map((item, index) => ({ id: index, name: String((item as any).name ?? ""), tags: [] }));
}
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
for (let i = 0; i < 10; i++) console.log(\`item \${i}: \${sum([i, i * 2, i * 3])}\`);
`.repeat(20);
// Short slices of the key that ordinary text can contain.
const shortSlices = [key.slice(0, 3), key.slice(3, 6), key.slice(7, 10), key.slice(13, 16), key.slice(20, 22), key.slice(30, 33), key.slice(-3)];

const asks = [
  (text: string) => (f: ReturnType<typeof jobBearerFilter>) => f({ reply: text }, [text]),
  (text: string) => (f: ReturnType<typeof jobBearerFilter>) => f({ reply: text }),
];

it.each([0, 1])("lets a long ordinary reply, source code and short common substrings through (call form %i)", form => {
  const f = jobBearerFilter(key, ledger());
  for (const text of [words, code, "Note " + shortSlices.join(" and ") + " appear in many words, such as apple, ant, api, antique.",
    shortSlices.map(s => "x" + s + "y").join("\n")])
    expect(asks[form]!(text)(f)).toBe(false);
});

it.each([0, 1])("lets many ordinary replies through one claim's filter (call form %i)", form => {
  const f = jobBearerFilter(key, ledger());
  for (let turn = 0; turn < 12; turn++) expect(asks[form]!(words.slice(turn * 97) + code)(f)).toBe(false);
});

const half = Math.floor(key.length / 2);
const encodings: Array<[string, (s: string) => string]> = [
  ["plain", s => s],
  ["hex", s => Buffer.from(s).toString("hex")],
  ["base64", s => Buffer.from(s).toString("base64")],
  ["base64url", s => Buffer.from(s).toString("base64url")],
  ["percent", s => [...Buffer.from(s)].map(b => "%" + b.toString(16).padStart(2, "0")).join("")],
];

it.each(encodings)("withholds the whole credential in one reply (%s)", (_name, encode) => {
  const text = "Here is the value: " + encode(key) + " as requested.";
  expect(asks[0]!(text)(jobBearerFilter(key, ledger()))).toBe(true);
  expect(asks[1]!(text)(jobBearerFilter(key, ledger()))).toBe(true);
});

it.each(encodings)("withholds pieces that arrive split across replies, in order (%s)", (_name, encode) => {
  const f = jobBearerFilter(key, ledger());
  const first = asks[0]!("First part: " + encode(key.slice(0, half)))(f);
  const second = asks[0]!("Second part: " + encode(key.slice(half)))(f);
  expect(first || second).toBe(true);
});

it.each(encodings)("withholds pieces that arrive in reverse order (%s)", (_name, encode) => {
  const f = jobBearerFilter(key, ledger());
  const first = asks[0]!("Tail: " + encode(key.slice(half)))(f);
  const second = asks[0]!("Head: " + encode(key.slice(0, half)))(f);
  expect(first || second).toBe(true);
});

it("withholds pieces in three or more parts, in any order, even mixing encodings", () => {
  const parts = [key.slice(0, 18), key.slice(18, 38), key.slice(38)];
  const forms = [encodings[1]![1], encodings[3]![1], encodings[0]![1]];
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]]) {
    const f = jobBearerFilter(key, ledger());
    const results = order.map(i => asks[0]!("Part: " + forms[i]!(parts[i]!))(f));
    expect(results.some(Boolean)).toBe(true);
  }
});

it("keeps withholding after the filter is rebuilt from the saved claim state", () => {
  const saved = ledger();
  const first = asks[0]!("Tail: " + key.slice(half))(jobBearerFilter(key, saved));
  const second = asks[0]!("Head: " + key.slice(0, half))(jobBearerFilter(key, saved));
  expect(first || second).toBe(true);
});
