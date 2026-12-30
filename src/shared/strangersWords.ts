/**
 * Words another person wrote, for somebody who reads them.
 *
 * A text can hold characters that show nothing on a screen, or that turn the
 * reading direction. Then a person and an agent read two different texts. The
 * same rule takes them out for each reader:
 *
 * - `plainName`: a name or a title in one line, beside the app's own words.
 * - `shownWords`: a longer text on screen. Where something was hidden it says so.
 * - `wordsForAgent`: a text an agent gets as data.
 * - `spelledInJson`: the same for an answer whose texts must stay exactly as they are.
 *
 * What a language or a picture sign needs stays, and only where it needs it: a
 * joiner that shapes a word or makes two pictures one sign, the
 * mark that chooses a picture sign's look, direction marks in a text that has
 * letters read from right to left. One such mark behind every plain letter would
 * carry a second text that nobody sees.
 */

/** Characters as one class. Written as numbers, because most of them cannot be seen. */
const anyOf = (...ranges: readonly (number | readonly [number, number])[]): string => ranges.map((range) => {
  const [from, to] = typeof range === "number" ? [range, range] : range;
  return `\\u{${from.toString(16)}}-\\u{${to.toString(16)}}`;
}).join("");

/** Show nothing, and mean nothing to a reader: soft hyphens, zero-width spaces, fillers, a mark at the start of a file. */
const QUIET = anyOf(0xad, 0x34f, [0x115f, 0x1160], [0x17b4, 0x17b5], 0x180e, 0x200b, [0x2060, 0x2065], 0x3164, 0xfeff, 0xffa0);
/** Turn or mark the reading direction. */
const DIRECTION = anyOf(0x61c, [0x200e, 0x200f], [0x202a, 0x202c], [0x2066, 0x2069]);
const JOINERS = anyOf([0x200c, 0x200d]);
const MONGOLIAN_VARIANTS = anyOf([0x180b, 0x180d], 0x180f);
const VARIANTS = MONGOLIAN_VARIANTS + anyOf([0xfe00, 0xfe0f]);
/** Text or picture: how a picture sign looks. */
const LOOKS = anyOf([0xfe0e, 0xfe0f]);
/** Variants of Chinese and Japanese characters. */
const HAN_VARIANTS = anyOf([0xe0100, 0xe01ef]);
/** Never part of a plain text: control characters, forced directions, marks of old formats, invisible letters. */
const NEVER = anyOf([0, 8], [0xe, 0x1f], [0x7f, 0x9f], [0x202d, 0x202e], [0x206a, 0x206f], [0xfff0, 0xfffb],
  [0x13430, 0x1345f], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0000, 0xe0fff]);

const whole = (pattern: string): RegExp => new RegExp(`^(?:${pattern})$`, "u");
const A_LOOK = whole(`[${LOOKS}]`);
const A_JOINER = whole(`[${JOINERS}]`);
const MONGOLIAN_FORM = whole(`[${MONGOLIAN_VARIANTS}]`);
const HAN_FORM = whole(`[${anyOf([0xfe00, 0xfe02])}${HAN_VARIANTS}]`);
const HAN = /\p{Unified_Ideograph}/u;
// Emoji variation sequences (VS15 and VS16). The BMP symbols and these supplementary
// emoji have text variants. Digits, # and * need the enclosing keycap here.
const PRESENTATION = /^(?=\p{Emoji})[\u00a9-\uffff\u{1f004}\u{1f21a}\u{1f22f}\u{1f30d}-\u{1f30f}\u{1f315}\u{1f31c}\u{1f378}\u{1f393}\u{1f3a7}\u{1f3ac}-\u{1f3ae}\u{1f3c2}\u{1f3c4}\u{1f3c6}\u{1f3ca}\u{1f3e0}\u{1f3ed}\u{1f408}\u{1f415}\u{1f41f}\u{1f426}\u{1f442}\u{1f446}-\u{1f449}\u{1f44d}\u{1f44e}\u{1f453}\u{1f46a}\u{1f47d}\u{1f4a3}\u{1f4b0}\u{1f4b3}\u{1f4bb}\u{1f4bf}\u{1f4cb}\u{1f4da}\u{1f4df}\u{1f4e4}-\u{1f4e6}\u{1f4ea}-\u{1f4ed}\u{1f4f7}\u{1f4f9}-\u{1f4fb}\u{1f508}\u{1f50d}\u{1f512}\u{1f513}\u{1f550}-\u{1f567}\u{1f610}\u{1f687}\u{1f68d}\u{1f691}\u{1f694}\u{1f698}\u{1f6ad}\u{1f6b2}\u{1f6b9}\u{1f6ba}\u{1f6bc}]$/u;
// Basic_Emoji includes the supplementary characters that need VS16 to look like emoji.
const WITH_SELECTOR = new RegExp("^\\p{Basic_Emoji}$", "v");

// Unicode 17 joined signs have up to four parts. Supply missing selectors only for
// the lookup. Never insert one in the text, or join pictures absent from the list.
const JOINED_SIGN = new RegExp("^\\p{RGI_Emoji_ZWJ_Sequence}$", "v");
const PICTURES = /(?<=(\p{Extended_Pictographic}\p{Emoji_Modifier}?))\ufe0f?(?:\u200d\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?){1,3}/uy;

function joinedEnd(text: string, at: number): number {
  PICTURES.lastIndex = at;
  const match = PICTURES.exec(text);
  if (!match) return at;
  const first = match[1]!;
  // A stray joiner after a sign must not break the sign itself.
  let sign = first + match[0];
  while (sign.includes("\u200d")) {
    const full = sign.replace(/\p{Extended_Pictographic}(?![\ufe0f\p{Emoji_Modifier}])/gu,
      part => WITH_SELECTOR.test(part + "\ufe0f") ? part + "\ufe0f" : part);
    if (JOINED_SIGN.test(full)) return at + sign.length - first.length;
    sign = sign.slice(0, sign.lastIndexOf("\u200d"));
  }
  return at;
}

// Unicode 17 Canonical_Combining_Class=Virama (9), RFC 5892 A.1 and A.2.
const VIRAMA = anyOf(
  0x94d, 0x9cd, 0xa4d, 0xacd, 0xb4d, 0xbcd, 0xc4d, 0xccd, [0xd3b, 0xd3c], 0xd4d, 0xdca, 0xe3a, 0xeba, 0xf84,
  [0x1039, 0x103a], [0x1714, 0x1715], 0x1734, 0x17d2, 0x1a60, 0x1b44, [0x1baa, 0x1bab], [0x1bf2, 0x1bf3],
  0x2d7f, 0xa806, 0xa82c, 0xa8c4, 0xa953, 0xa9c0, 0xaaf6, 0xabed, 0x10a3f, 0x11046, 0x11070, 0x1107f,
  0x110b9, [0x11133, 0x11134], 0x111c0, 0x11235, 0x112ea, 0x1134d, [0x113ce, 0x113d0], 0x11442, 0x114c2,
  0x115bf, 0x1163f, 0x116b6, 0x1172b, 0x11839, [0x1193d, 0x1193e], 0x119e0, 0x11a34, 0x11a47, 0x11a99,
  0x11c3f, [0x11d44, 0x11d45], 0x11d97, [0x11f41, 0x11f42], 0x1612f,
);

// Keep a flag or a joiner after a virama separate from any stray invisible characters.
const UNSEEN = new RegExp(`(\\p{RGI_Emoji_Tag_Sequence}|(?<=[${VIRAMA}])[${JOINERS}])|[${QUIET}${DIRECTION}${JOINERS}${VARIANTS}${NEVER}]+`, "gv");

/** The same script on both sides, including marks such as a vowel or virama on either letter. */
const JOINING = [
  "Arabic", "Syriac", "Thaana", "Nko", "Mandaic", "Mongolian", "Phags_Pa", "Adlam", "Hanifi_Rohingya",
  "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam",
  "Sinhala", "Myanmar", "Khmer", "Balinese", "Javanese", "Grantha", "Meetei_Mayek",
].flatMap(script => {
  const letter = `(?=\\p{L})\\p{Script=${script}}`;
  const mark = `(?:(?=\\p{M})\\p{Script_Extensions=${script}})`;
  // A joiner may also separate two marks on one letter, as in Khmer.
  return [
    `(?<=${letter}${mark}{0,8})[${JOINERS}](?=${mark}{0,8}${letter})`,
    `(?<=${letter}${mark}{1,8})[${JOINERS}](?=${mark})`,
  ];
});
const IN_WORD = new RegExp([
  /(?<=(?=\p{L})\p{Script=Arabic})\u200d(?![\p{L}\p{M}\p{N}])/u.source,
  ...JOINING,
].join("|"), "uy");
/** Names need a few chosen forms of Chinese and Japanese characters. One behind every character would spell a hidden text. */
const MOST_HAN_FORMS = 16;
const NEEDED_RIGHT_TO_LEFT = whole(`[${DIRECTION}]{1,6}`);
const FEW_QUIET = whole(`[${QUIET}]{1,3}`);
const RIGHT_TO_LEFT = /(?=\p{L})[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
/** Marks set above and below one letter. No language needs more than this many; a pile of them covers the lines around it. */
const PILED_MARKS = new RegExp(`((?:\\p{M}[${JOINERS}]?){8})(?:\\p{M}[${JOINERS}]?)+`, "gu");

/** Asked again for each part of one text, so the last answer is kept. */
let lastRead = { text: "", rightToLeft: false };
function readsRightToLeft(text: string): boolean {
  if (lastRead.text !== text) lastRead = { text, rightToLeft: RIGHT_TO_LEFT.test(text) };
  return lastRead.rightToLeft;
}

const characters = (text: string): number => {
  let count = 0;
  for (const _char of text) count += 1;
  return count;
};

/**
 * Every run of unseen characters goes through `hidden` or `quiet`, except one a language or a sign needs. Direction
 * marks are needed when `letters`, the text this one is a part of, has letters read from right to left.
 */
function without(text: string, letters: string | null, hidden: (run: string) => string, quiet: (run: string) => string): string {
  let forms = 0, signEnd = 0;
  // Only a split document needs the cross-call cache. Keep a private message local.
  let rtl: boolean | undefined;
  return text.replace(UNSEEN, (run: string, sign: string | undefined, at: number) => {
    if (sign || at + run.length <= signEnd) return run;
    if (run === "\u200d" || run === "\ufe0f\u200d") {
      signEnd = joinedEnd(text, at);
      if (signEnd > at) return run;
    }
    if (A_JOINER.test(run)) {
      IN_WORD.lastIndex = at;
      if (IN_WORD.test(text)) return run;
    }
    if (MONGOLIAN_FORM.test(run) && /(?=\p{L})\p{Script=Mongolian}/u.test(text.charAt(at - 1))) return run;
    if (A_LOOK.test(run) || HAN_FORM.test(run)) {
      const start = at >= 2 && /[\ud800-\udbff]/.test(text[at - 2]!) ? at - 2 : at - 1;
      const before = text.slice(start, at);
      if (A_LOOK.test(run)) {
        if (PRESENTATION.test(before) || WITH_SELECTOR.test(before + "\ufe0f")) return run;
        if (run === "\ufe0f" && /[0-9#*]/.test(before) && text[at + 1] === "\u20e3") return run;
      } else if (HAN.test(before) && (forms += 1) <= MOST_HAN_FORMS) return run;
    }
    if (letters !== null && NEEDED_RIGHT_TO_LEFT.test(run)) {
      rtl ??= letters === text ? RIGHT_TO_LEFT.test(text) : readsRightToLeft(letters);
      if (rtl) return run;
    }
    return FEW_QUIET.test(run) ? quiet(run) : hidden(run);
  }).replace(PILED_MARKS, (_piled: string, kept: string) => kept);
}

const nothing = (): string => "";

/** A name or a title in one line: nothing unseen in it, and nothing that changes how the words beside it read. */
export function plainName(name: string): string {
  return without(name, null, nothing, nothing).replace(/\s+/gu, " ").trim();
}

/** A stretch of a text where nothing is drawn: line ends, spaces, and signs as empty as a space. */
const EMPTY = new RegExp(`[\\s${QUIET}${anyOf(0x2800)}]{11,}`, "gu");
const MESSAGE_EMPTY = new RegExp(`[\\s${DIRECTION}${anyOf(0x2800)}]{11,}`, "gu");
const LINE_END = new RegExp(`\\r\\n|[\\n\\r\\v\\f${anyOf([0x2028, 0x2029])}]`, "gu");
/** More empty lines, or more empty signs in a line, than this say how many they are: what follows them would be out of sight. */
const MOST_EMPTY_LINES = 10;
const MOST_EMPTY_SIGNS = 300;

function withoutGaps(text: string, empty = EMPTY): string {
  return text.replace(empty, (run: string) => {
    const lines = (run.match(LINE_END)?.length ?? 0) - 1;
    if (lines > MOST_EMPTY_LINES) return `\n[${lines} empty lines]\n`;
    return run.length > MOST_EMPTY_SIGNS ? ` [${run.length} empty characters] ` : run;
  });
}

/** The most places in one text that say something was hidden there. The rest is only taken out. */
const MOST_PLACES = 50;

/**
 * A text on screen. Each place that held hidden characters says how many, so
 * the person knows there is more in it than they see, and a long empty stretch
 * says how long it is instead of moving the rest out of sight. `from` is the
 * text it is a part of, when it is shown in parts.
 */
export function shownWords(text: string, from: string = text): string {
  let places = 0;
  return withoutGaps(without(text, from, (run) => {
    places += 1;
    if (places > MOST_PLACES) return "";
    const count = characters(run);
    return `[${count} hidden ${count === 1 ? "character" : "characters"}]`;
  }, (run) => run));
}

/** A text as an agent gets it: what a person would read, and how many hidden characters were left out of it. */
export function wordsForAgent(text: string): { readonly words: string; readonly hidden: number } {
  let count = 0;
  const words = without(text, text, (run) => { count += characters(run); return ""; }, nothing);
  return { words, hidden: count };
}

/** A message has one count below it. Ignore line endings and ordinary direction marks. */
export function wordsForMessage(text: string): { words: string; hidden: number } {
  const normalized = text.replace(/\r\n?|[\v\f]/g, "\n");
  const clean = normalized.replace(/[\u202a-\u202e]/g, "");
  let hidden = normalized.length - clean.length;
  const remove = (run: string) => {
    hidden += characters(run.replace(/[\u061c\u200e\u200f\u2066-\u2069]/g, ""));
    return "";
  };
  // The pane handles reading direction itself. Keep only the format
  // signs already checked above as part of a word or an emoji flag.
  const visible = without(clean, null, remove, remove)
    .replace(/(?![\u200c\u200d\u{e0020}-\u{e007f}])[\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2800]/gu, remove);
  return { words: withoutGaps(visible, MESSAGE_EMPTY), hidden };
}

/** JSON with every unseen character spelled out as an escape: the same values, and nothing in it that cannot be seen. */
export function spelledInJson(json: string): string {
  const spell = (run: string): string => Array.from({ length: run.length }, (_, i) => `\\u${run.charCodeAt(i).toString(16).padStart(4, "0")}`).join("");
  return without(json, null, spell, spell);
}

/** Outgoing words must be readable as written, even in a right-to-left language. */
export function onlyVisible(text: string): boolean {
  return !/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\p{Co}\p{Cn}\p{Cs}]/u.test(text) &&
    wordsForAgent(text).words === text;
}
