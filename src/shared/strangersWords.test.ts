import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { jobTitle } from "./jobTitle.js";
import { onlyVisible, plainName, shownWords, spelledInJson, wordsForAgent } from "./strangersWords.js";

/** A text spelled in the invisible letters of plane 14. */
const unseen = (text: string): string => [...text].map(char => String.fromCodePoint(0xe0000 + char.charCodeAt(0))).join("");
const at = (...codes: number[]): string => String.fromCodePoint(...codes);
/** Nothing here may be left out, marked or changed. */
const KEPT = [
  "Plain words, 1.00 USDC (5%) “quoted” … https://example.org/a?b=c#d\n\ttabbed\r\nnext line",
  "👩‍🍳 cook, ❤️‍🔥 love, 🏳️‍🌈 flag, 1️⃣ first, ☎️ call, 👍🏽",
  `👩🏽‍🚀 👁️‍🗨️ 🏴‍☠️ ⛹️‍♀️ #️⃣ ©️ ☎${at(0xfe0e)}`,
  `Scotland ${at(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f)} wins`,
  "می\u{200c}خواهم یک شعر", "نَ\u{200c}می", "क्\u{200d}ष और क्\u{200c}ष", "ភាសាខ្មែរ ภาษาไทยก็ดี Tiếng Việt ệ̣",
  `${at(0x845b, 0xe0100)}城市`, `שלום ${at(0x2067)}(1.00 USDC)${at(0x2069)} עולם${at(0x200f)}.`,
];
/** The text with one unseen mark behind each character: `mark` gives the one for the character's place. */
const marked = (text: string, mark: (place: number) => string): string => [...text].map((char, place) => char + mark(place)).join("");

describe("words another person wrote", () => {
  it("refuses lone surrogates and counts Egyptian format controls once each", () => {
    expect.soft(onlyVisible("a\ud800")).toBe(false);
    expect.soft(onlyVisible("\udfffb")).toBe(false);
    const marks = Array.from({ length: 48 }, (_, i) => at(0x13430 + i)).join("");
    expect.soft(onlyVisible(at(0x13430))).toBe(false);
    hiddenBetween("a", marks, "b");
  });

  it.each([
    ["letters", "a", "\u200d", "b"], ["ligatures", "Auf", "\u200c", "lage"],
    ["digits", "1", "\u200d", "2"], ["space", "a ", "\u200c", "b"],
    ["start", "", "\u200d", "x"], ["end", "x", "\u200c", ""],
    ["right-to-left context", "שלום a", "\u200c", "b"],
    ["direction mark", "سلام a", "\u200f\u200d", "b"],
    ["Latin accent", "e\u0301", "\u200d", "t"], ["another script", "م", "\u200c", "क"],
  ])("exposes hidden marks by %s to both readers", (_, left, marks, right) => {
    hiddenBetween(left, marks, right);
  });

  function hiddenBetween(left: string, marks: string, right: string) {
    const text = left + marks + right, n = [...marks].length;
    expect.soft(shownWords(text)).toBe(left + "[" + n + " hidden character" + (n === 1 ? "" : "s") + "]" + right);
    expect.soft(wordsForAgent(text)).toEqual({ words: left + right, hidden: n });
    expect.soft(plainName(text)).toBe(left + right);
    const escapes = marks.split("").map(c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
    expect.soft(spelledInJson(JSON.stringify(text))).toBe('"' + left + escapes + right + '"');
  }

  it.each([
    ["families", "👨‍👩‍👧‍👦 👩🏽‍🚀", "👨", "\u200d", "🍏"],
    ["flags", "🇮🇳 🏳️‍🌈 🏴‍☠️", "🏳", "\ufe0f\u200d", "👨"],
    ["keycaps", "1️⃣ #️⃣ *️⃣", "1", "\ufe0e", "\u20e3"],
    ["presentation", "☎️ ☕︎", "🏽", "\ufe0f", ""],
    ["Persian", "می\u200cخواهم نَ\u200cمی", "می", "\u200c", "."],
    ["Hindi", "क्\u200dष क्\u200cष", "क", "\u200d", ""],
    ["Kannada", "ಕ್\u200dಷ ರ\u200d್ಕ", "ಕ", "\u200c", "2"],
    ["Sinhala", "ශ්\u200dරී", "ශ", "\u200d", "a"],
    ["Mongolian", "ᠠ\u180b", "a", "\u180b", "b"],
    ["Mongolian base letters", "ᠠ\u180b", "ᠠ\u18a9", "\u180b", "b"],
    ["Han", "葛\u{e0100} 神\ufe00", "々", "\u{e0100}", "a"],
  ])("keeps %s only in context for all readers", (_, kept, left, marks, right) => {
    expect(shownWords(kept)).toBe(kept);
    expect(wordsForAgent(kept)).toEqual({ words: kept, hidden: 0 });
    expect(plainName(kept)).toBe(kept);
    expect(spelledInJson(JSON.stringify(kept))).toBe(JSON.stringify(kept));
    hiddenBetween(left, marks, right);
  });

  it.each([
    ["Malayalam", "അവന്\u200d വന്നു അവന്\u200d"],
    ["Hindi", "क्\u200d क्\u200c"],
    ["Bengali", "হঠাৎ হত্\u200d"],
    ["Marathi", "“र्\u200d”"],
    ["Kannada", "ಕ್\u200c"],
    ["Telugu", "క్\u200c అ"],
    ["Khmer", "ប៉\u200c៊"],
    ["Persian", "۱۴۰۴ ه\u200d.ش ه\u200d"],
    ["a supplementary virama", at(0x11046, 0x200d) + "a"],
    ["emoji without selectors", "❤‍🔥 🏳‍🌈 🧑‍⚕ 🕵‍♂ 👩‍❤‍👨"],
    ["emoji with some selectors", "🕵️‍♂ 🕵‍♂️ 🏃‍♀️‍➡ 🏃‍♀‍➡️"],
  ])("keeps %s in all four forms", (_, text) => {
    expect(shownWords(text)).toBe(text);
    expect(wordsForAgent(text)).toEqual({ words: text, hidden: 0 });
    expect(plainName(text)).toBe(text);
    expect(spelledInJson(JSON.stringify(text))).toBe(JSON.stringify(text));
  });

  it("keeps a joiner after a virama even next to another hidden character", () => {
    hiddenBetween("क्\u200d", "\u200d", ".");
    hiddenBetween("ಕ್\u200c", "\ufe00", ".");
  });

  it("keep everything a language or a picture sign needs", () => {
    for (const text of KEPT) {
      expect(shownWords(text)).toBe(text);
      expect(wordsForAgent(text)).toEqual({ words: text, hidden: 0 });
    }
    expect(plainName("👩‍🍳  Chef\n(Paris)")).toBe("👩‍🍳 Chef (Paris)");
  });

  it("say on screen where something was hidden", () => {
    const secret = unseen("words that are not seen.");
    expect(shownWords(`Write a haiku.${secret} Thanks.`)).toBe("Write a haiku.[24 hidden characters] Thanks.");
    expect(shownWords(`Pay ${at(0x202e)}00.1${at(0x202c)} USDC`)).toBe("Pay [1 hidden character]00.1[1 hidden character] USDC");
    expect(shownWords(`a${at(0xfe00, 0xfe05, 0xfe0a)}b${at(0x200b).repeat(9)}c${at(7)}`)).toBe("a[3 hidden characters]b[9 hidden characters]c[1 hidden character]");
    // Harmless marks of a copied text stay as they were delivered.
    const copied = `${at(0xfeff)}soft${at(0xad)}hyphen zero${at(0x200b)}width`;
    expect(shownWords(copied)).toBe(copied);
    // A part of a text is read with the letters of the whole.
    expect(shownWords(`1${at(0x200f)}2`)).toBe("1[1 hidden character]2");
    expect(shownWords(`1${at(0x200f)}2`, `שלום 1${at(0x200f)}2`)).toBe(`1${at(0x200f)}2`);
  });

  it("treats the two direction marks alike outside right-to-left text", () => {
    for (const mark of [at(0x200e), at(0x200f)]) {
      const amount = "1" + mark + "2";
      expect(shownWords(amount)).toBe("1[1 hidden character]2");
      expect(wordsForAgent(amount)).toEqual({ words: "12", hidden: 1 });
      expect(shownWords(amount, "שלום " + amount)).toBe(amount);
      expect(wordsForAgent("שלום " + amount)).toEqual({ words: "שלום " + amount, hidden: 0 });
    }
  });

  it("say how long an empty stretch is instead of moving the rest out of sight", () => {
    const blank = String.fromCodePoint(0x2800), filler = String.fromCodePoint(0x3164);
    expect(shownWords(`Write a haiku.${"\n".repeat(200)}Then one more thing.`)).toBe("Write a haiku.\n[199 empty lines]\nThen one more thing.");
    for (const line of [" \r\n", `${blank}\n`, `${filler}\n`, `  ${blank}${filler}\n`]) expect(shownWords(`a${line.repeat(40)}b`)).toBe("a\n[39 empty lines]\nb");
    expect(shownWords(`a${" ".repeat(5_000)}b`)).toBe("a [5000 empty characters] b");
    // Paragraphs, indents and tables stay as they are.
    for (const text of ["a\n\nb", `a${"\n".repeat(11)}b`, `col${" ".repeat(120)}col`, `${"\n    indented".repeat(50)}`]) expect(shownWords(text)).toBe(text);
    const long = `a${" ".repeat(299)}`.repeat(4_000) + "\n ".repeat(400_000);
    const began = performance.now();
    shownWords(long);
    expect(performance.now() - began).toBeLessThan(3_000);
  });

  it("reach an agent as a person reads them, with the number of characters left out", () => {
    expect(wordsForAgent(`Write a haiku.${unseen("not seen yet")}`)).toEqual({ words: "Write a haiku.", hidden: 12 });
    expect(wordsForAgent(`zero${at(0x200b)}width`)).toEqual({ words: "zerowidth", hidden: 0 });
  });

  it("hide no second text behind plain letters", () => {
    for (const marks of ["\ufe00", "\ufe0f", "\ufe0f\u200d"]) hiddenBetween("a", marks, "b");
    for (const before of ["a", "Ω", "я", "7", "!", "هa", "a\u0301"]) hiddenBetween(before, "\u200d", ".");
    hiddenBetween("🍎", "\u200d", "🚗");
    hiddenBetween("ه", "\u200c", ".");
    hiddenBetween("a៉", "\u200c", "៊");
    const plain = "Please tidy the README and fix the two broken links in it, then stop.";
    const sixteen = marked(plain, place => at(0xfe00 + place * 7 % 16));
    expect(wordsForAgent(sixteen)).toEqual({ words: plain, hidden: plain.length });
    expect(shownWords(sixteen)).toContain("P[1 hidden character]l[1 hidden character]e");
    for (const mark of [(place: number) => at(0x200c + place % 2), (place: number) => at(0xfe0e + place % 2, 0x200d)]) {
      expect(wordsForAgent(marked(plain, mark)).words).toBe(plain);
    }
    // Marks on a letter and the digits of a price need none either.
    expect(wordsForAgent(marked("e\u{301}te\u{301}", () => at(0x200d))).words).toBe("e\u{301}te\u{301}");
    expect(wordsForAgent(marked("1200", () => at(0xfe0f)))).toEqual({ words: "1200", hidden: 4 });
    // A picture sign keeps its look, and a joiner after it ties it to another one only.
    expect(wordsForAgent("👍\u{200d} yes").words).toBe("👍 yes");
  });

  it("keep a few chosen forms of Chinese characters, not one behind every character", () => {
    const names = marked("葛".repeat(16), place => at(0xe0100 + place));
    expect(wordsForAgent(names)).toEqual({ words: names, hidden: 0 });
    const spelled = marked("城".repeat(60), place => at(0xe0100 + place * 3));
    expect(wordsForAgent(spelled).hidden).toBe(44);
    expect([...wordsForAgent(spelled).words].filter(char => char === "城")).toHaveLength(60);
  });

  it("stay the same values in JSON whose unseen characters are spelled out", () => {
    const value = { terms: [`Deliver in 2 days${unseen("x")}`, `Pay ${at(0x202e)}00.1`, ...KEPT], at: 5 };
    const json = spelledInJson(JSON.stringify(value));
    expect(JSON.parse(json)).toEqual(value);
    expect(json).toContain("2 days\\udb40\\udc78");
    expect(json).toContain("Pay \\u202e00.1");
    expect(json).toContain("👩‍🍳 cook");
  });

  it("stand in one line as a name and turn nothing beside it", () => {
    expect(plainName(`Haiku${at(0x202e)} Writer${unseen("x")}`)).toBe("Haiku Writer");
    expect(plainName(`Lo${at(0x200b)}go${at(0xad)} ide${at(0x2060)}as${at(0x2067)}`)).toBe("Logo ideas");
    expect(jobTitle(`Haiku${unseen("hidden")}${at(0x61c)} about rain`)).toBe("Haiku about rain");
    expect(jobTitle(unseen("only hidden"))).toBe("Untitled job");
    expect(plainName("Pay\u{200d}Pal")).toBe("PayPal");
  });

  it("cannot be piled over the lines around them", () => {
    const pile = `a${"\u{301}".repeat(400)}`;
    for (const text of [shownWords(pile), plainName(pile), wordsForAgent(pile).words]) expect([...text].length).toBeLessThanOrEqual(9);
    const separated = shownWords("a" + "\u0301\u200d".repeat(400));
    expect(separated.match(/hidden character/g)).toHaveLength(50);
    expect(separated).not.toMatch(/\p{M}{9}/u);
  });

  it("are sorted by patterns that hold no raw characters, so a page without a declared encoding can read them", () => {
    expect(readFileSync("src/shared/strangersWords.ts", "utf8")).toMatch(/^[\x00-\x7f]*$/);
  });
  it("are read once, whatever they hold", () => {
    for (const text of [`a${at(0x202e)}`.repeat(200_000), at(0xfe00, 0x200d).repeat(200_000), `a${"́".repeat(9)}`.repeat(60_000), unseen("x".repeat(200_000))]) {
      const began = performance.now();
      const shown = shownWords(text);
      plainName(text);
      wordsForAgent(text);
      expect(performance.now() - began).toBeLessThan(3_000);
      expect(shown.match(/hidden character/g)?.length ?? 0).toBeLessThanOrEqual(50);
    }
  }, 30_000);
});

it("allows language and emoji forms in outgoing words but no direction, private or unassigned characters", () => {
  for (const text of KEPT.slice(0, -1)) expect(onlyVisible(text)).toBe(true);
  for (const code of [0x61c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
    0xe000, 0xf0000, 0x10fffd, 0x378, 0xfdd0, 0x10ffff, 0x200b, 0xad, 0x200d, 0xfe0f]) {
    expect(onlyVisible("שלום a" + at(code) + "b")).toBe(false);
  }
});
