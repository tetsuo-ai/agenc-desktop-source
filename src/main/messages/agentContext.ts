import { wordsForMessage } from "../../shared/strangersWords.js";

// Count the quoted UTF-8 text each time Desktop gives it to a model.
// The grant lives in memory. A new tool connection cannot reset its allowance.
export const briefBytes = 4_000;
export const resultBytes = 16_000;
export const peerBudget = 100_000;

export function goalForReply(text: string) {
  // A joiner belongs to the whole word. Measure complete prefixes with
  // the same encoder as the model, without scanning an unbounded goal.
  const signs = Array.from(text.slice(0, 2000).replace(/[\ud800-\udbff]$/, ""));
  let low = 0, high = signs.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (quotedBytes(signs.slice(0, mid).join("")) <= 2000) low = mid;
    else high = mid - 1;
  }
  return signs.slice(0, low).join("");
}

// One physical JSON line. Preserve shaped words and emoji. Spell out
// their joiners and selectors, markup and role separators in JSON.
// Never interpolate a contact's words or name into the surrounding instructions.
export function modelData(value: unknown): string {
  const clean = (_key: string, word: unknown) => typeof word === "string"
    ? wordsForMessage(word).words.replace(/(?![ \n])[\p{Cc}\p{Z}]/gu, " ")
    : word;
  return JSON.stringify(value, clean).replace(/"(?:[^"\\]|\\.)*"/g, literal =>
    literal.replace(/[<>`#*~|:[\]\p{Default_Ignorable_Code_Point}]/gu, c =>
      c.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0")).join("")));
}

// Use the very same encoder, excluding only the two fixed JSON quotes.
export function quotedBytes(text: string) {
  return Buffer.byteLength(modelData(text)) - 2;
}
