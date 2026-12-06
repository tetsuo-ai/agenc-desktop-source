/**
 * A chat's title, made on this computer with no model: a short title cut from the person's first message, and an
 * agent's own title (when its stream gives one) cleaned for the header and the sidebar. At most about six words,
 * sentence case, no quotes, no punctuation at the end.
 *
 * The cut keeps the main request: a greeting, "please" and "can you" go, the first sentence is read, a second
 * action joined by "then" or "and" stays while it fits ("Create a file named notes.txt containing hello, then run
 * the command ls in this folder and tell me what you see" reads "Create notes.txt and run ls"), a request to report
 * back goes, a file is named by its name, a path by its last part and a link by what it points at. A line of code
 * reads as what it names when there is no room for its value ("Add the line export const two = 2; to src/index.js"
 * reads "Add export const two to index.js"), signs do not count as words, and a title never ends on one.
 */

/** A title cut from a message keeps at most this many words, and this many characters. */
export const TITLE_WORDS = 6;
const TITLE_CHARS = 48;
/** An agent's own title is a title already: it is only kept from running long. */
const AGENT_TITLE_WORDS = 8;
const AGENT_TITLE_CHARS = 64;
/** Chinese, Japanese and Korean are cut by characters. */
const CJK_TITLE_CHARS = 20;
/** Only the start of a long message is read. */
const READ_CHARS = 4000;

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/gu;
const LETTER = /\p{L}/u;

/** A line of code rather than words: kept only when the message has nothing else. */
const CODE_LINE = /^\s*(?:import\s|export\s|from\s+\S+\s+import|const\s|let\s|var\s|function[\s(]|def\s|class\s|#include|package\s|SELECT\s|INSERT\s|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE|<\/?[A-Za-z!])|[{};]\s*$|=>|^\s*[)}\]]|^\s{2,}\S/u;

const GREETING = /^(?:hi|hello|hey|hiya|yo|hola|buenas|buenos d[ií]as|good (?:morning|afternoon|evening)|thanks|thank you|gracias)(?:\s+(?:there|again|all|everyone|team|so much|claude|codex|grok|agenc|hermes|pi|opencode))?[\s,.!?]*$/iu;

/** Words that open a request without being it. Removed from the start, again and again. */
const LEADING = new RegExp(`^(?:${[
  "please", "pls", "plz", "kindly", "hey", "hi", "hello", "ok", "okay", "alright", "so", "now", "well", "um+", "uh+",
  "quick question", "question", "task", "request", "todo",
  "would you mind", "do you mind", "can you", "could you", "would you", "will you", "can u", "could u",
  "i want you to", "i'd like you to", "i would like you to", "i need you to", "i want to", "i'd like to",
  "i would like to", "i need to", "i wanna", "help me to", "help me", "let's", "lets", "let us", "go ahead and",
  "just", "first of all", "first", "tell me about", "how do i", "how can i", "how should i", "how would i",
  "how do you", "how to", "is it possible to", "is there a way to", "is there any way to", "do you know how to",
  "i was wondering if you could", "i'm trying to", "i am trying to", "show me how to",
  "tell me(?=\\s+(?:what|which|how|why|where|when|who|if|whether)\\b)",
  "por favor", "me puedes", "me podr[ií]as", "puedes", "podr[ií]as", "quiero que", "necesito que", "ay[uú]dame a",
  "hola", "oye", "bueno", "bitte", "kannst du", "k[öo]nntest du", "s'il te pla[iî]t", "s'il vous pla[iî]t",
  "peux-tu", "pouvez-vous",
].join("|")})(?=[\\s,.:;!?]|$)[\\s,.:;!?]*`, "iu");

const TRAILING = /[\s,]+(?:please|pls|plz|for me|thanks|thank you|thx|if you can|if possible|(?:and\s+)?nothing\s+(?:else|more)|and\s+that'?s\s+(?:it|all)|por favor|gracias|y\s+nada\s+m[aá]s|bitte|s'il te pla[iî]t|s'il vous pla[iî]t)[\s.!?]*$/iu;

/** Actions a second clause starts with, so "and" splits two requests but not two things ("login and signup"). */
const VERBS = [
  "add", "build", "change", "check", "clean", "commit", "compare", "convert", "copy", "create", "debug", "delete",
  "deploy", "describe", "download", "edit", "explain", "find", "fix", "format", "generate", "implement", "install",
  "list", "make", "move", "open", "print", "push", "read", "refactor", "remove", "rename", "replace", "restart", "review",
  "run", "save", "search", "send", "set", "show", "start", "stop", "summari[sz]e", "tell", "test", "try", "update",
  "upload", "use", "verify", "write", "let me know",
  "a[ñn]ade", "agrega", "arregla", "borra", "busca", "cambia", "compara", "corrige", "crea", "dime", "edita", "ejecuta",
  "elimina", "escribe", "explica", "genera", "guarda", "haz", "instala", "lista", "mu[eé]strame", "prueba", "revisa",
];
/**
 * Where a request goes on to the next one. A semicolon only before a new request: in "export const two = 2; to
 * index.js" it ends a line of code.
 */
const CLAUSE = new RegExp(
  `\\s*(?:,\\s*(?:and\\s+)?then\\b|;\\s*(?:(?:and\\s+|y\\s+)?(?:then|luego|despu[eé]s)\\b|(?=(?:${VERBS.join("|")})\\b))|`
  + `\\s+and\\s+then\\b|\\s+then\\b|,\\s*after\\s+that\\b,?|`
  + `,?\\s+y\\s+luego\\b|,\\s*luego\\b|,?\\s+y\\s+despu[eé]s\\b,?|,\\s*despu[eé]s\\b,?|`
  + `(?:,\\s*(?:and\\s+|y\\s+)?|\\s+(?:and|y)\\s+)(?=(?:${VERBS.join("|")})\\b))\\s*`,
  "iu",
);
/** A clause that only asks to be told how it went. */
const REPORT = /^(?:and\s+|y\s+)?(?:tell me|show me|let me know|report(?: back)?|say what|explain(?: to me)? what|describe what|summari[sz]e what|dime|mu[eé]strame|av[ií]same)\b/iu;

const NAMED_FILE = /\b(?:(?:an?|the|one|un|una|el)\s+)?(?:(?:new|empty|blank|nuevo)\s+)?(?:(?:text|markdown|python|json|shell)\s+)?(?:file|archivo)\s+(?:named|called|titled|llamado|que se llame)\s+(?=\S)/giu;
const THE_FILE = /\bthe\s+file\s+(?=[\w.-]+\.\w{1,8}\b)/giu;
const NAMED_COMMAND = /\b(?:(?:the|el)\s+)?(?:(?:shell|terminal|bash|following)\s+)?(?:command|comando)\s+(?!line\b|lines\b|prompt\b|palette\b)(?=\S)/giu;
/** "The line" or "the code" before the code itself: "add the line export const x = 1;" reads "add export const x = 1;". */
const NAMED_CODE = /\b(?:(?:the|a|an|this|that)\s+)?(?:following\s+)?(?:lines?|code|snippet|statement)(?:\s+of\s+code)?:?\s+(?=(?:export|import|const|let|var|def|#include|#define)\s|[\w.$#]+[=({;]|\S+\s+[-+*/%^&|:]?=\s)/giu;
/**
 * A line of code's value and the semicolon that ends it: " = 2;" in "export const two = 2; to index.js". Only an
 * assignment of one value ("a + b" counts as one) closed by a semicolon, which no sentence has; "x == 1" and
 * "a => b" are not one.
 */
const CODE_VALUE = /(\s*(?<![=!<>])(?:[-+*/%^&|:]|\?\?|\|\||&&|<<|>>)?=(?![=>])\s*[^\s;]+(?:\s+(?:[-+*/%^&|<>]+|\?\?|!?==?=?)\s+[^\s;]+)*);(?=\s|$)/gu;
/** What describes the thing rather than names it: "containing hello", "so that it works". */
const MODIFIER = /\s+(?:containing|that contains?|which contains?|with the (?:word|words|text|contents?|line|lines|string|value)|saying|that says|so that|in order to|because|since|que contenga|que contiene|con (?:la|el) (?:palabra|texto|contenido))\b.*$/iu;
/** Where to do it, when that is just here. */
const PLACE = /\s+(?:(?:in|inside|within|on|at|from|into)\s+(?:this|the|my|our|that)\s+(?:current\s+)?(?:folder|directory|dir|repo|repository|project|workspace|codebase|machine|computer|terminal|chat|session)\b.*|here|right now|(?:en|dentro de)\s+(?:esta|este|la|el)\s+(?:carpeta|directorio|proyecto|repo)\b.*)$/iu;
const DIFFERENCE = /^(?:what(?:'s|\s+is|\s+are)\s+)?(?:the\s+)?differences?\s+between\s+(.+?)\s+and\s+(.+)$/iu;

const ARTICLE = /^(?:a|an|the)$/iu;
/** Words a cut title must not end on. */
const DANGLING = new Set([
  "a", "an", "the", "of", "to", "in", "on", "at", "for", "with", "from", "by", "and", "or", "but", "into", "about", "as",
  "than", "my", "your", "our", "its", "their", "this", "that", "these", "those", "is", "are", "was", "were", "be",
  "de", "del", "la", "el", "los", "las", "un", "una", "y", "o", "en", "con", "para", "por", "al", "que",
  "der", "die", "das", "und", "oder", "mit", "von", "zu", "le", "les", "des", "du", "et", "ou", "pour", "avec",
]);
/** A clause cut short ("run ls in this") ends on these, alone or with a word like "this" after them. */
const PREPOSITIONS = new Set(["of", "to", "in", "on", "at", "for", "with", "from", "by", "into", "about", "inside", "within", "and", "or", "the", "a", "an"]);
const DETERMINERS = new Set(["this", "that", "the", "a", "an", "my", "your", "our", "its", "their"]);
/** Small words a title in title case leaves lowercase. */
const SMALL = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "of", "on", "or", "the", "to", "vs", "with"]);
/** Signs a message is not in English, where English rules (dropping "a") would break it. */
const NOT_ENGLISH = /[ñáéíóúü¿¡àèìòùçâêîôûäöß]|\b(?:el|la|los|las|una|del|que|para|con|por|une|des|les|der|die|das|und|ist)\b/iu;

const LINK = /\bhttps?:\/\/[^\s<>"'`]+/giu;
const GENERIC_SEGMENT = /^(?:index|watch|view|show|item|page|home|main|default|blob|tree|edit|wiki)$/iu;
const SEGMENT_NAMES: Readonly<Record<string, string>> = { pull: "PR", pulls: "PR", issues: "issue", merge_requests: "MR", commit: "commit", commits: "commit" };

/** A link as what it points at: the last part of its path, a numbered pull request or issue, or its site. */
function shortLink(raw: string): string {
  const tail = /[),.;:!?]+$/u.exec(raw)?.[0] ?? "";
  const text = raw.slice(0, raw.length - tail.length);
  let url: URL;
  try { url = new URL(text); } catch { return raw; }
  const host = url.hostname.replace(/^www\./iu, "");
  const segments = url.pathname.split("/").filter(Boolean).map(segment => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  });
  const last = segments.at(-1);
  const before = segments.at(-2);
  let short = host;
  if (last !== undefined && /^\d+$/u.test(last) && before !== undefined) short = `${SEGMENT_NAMES[before.toLowerCase()] ?? before} ${last}`;
  else if (last !== undefined && before !== undefined && /^commits?$/iu.test(before) && /^[0-9a-f]{7,40}$/iu.test(last)) short = `commit ${last.slice(0, 7)}`;
  else if (last !== undefined) {
    const name = last.replace(/\.(?:html?|php|aspx?|jsp)$/iu, "");
    if (!GENERIC_SEGMENT.test(name) && LETTER.test(name)) short = name;
  }
  return `${short}${tail}`;
}

/** A file path as its last part ("src/main/index.ts" reads "index.ts"); anything else as it is. */
function shortPath(token: string): string {
  const match = /^([(["'`]*)(.*?)([)\]"'`.,;:!?]*)$/u.exec(token);
  if (match === null) return token;
  const [, open = "", body = "", close = ""] = match;
  const path = body.replace(/^@/u, "");
  const isPath = /^(?:~|\.{1,2})?\/\S/u.test(path) || /^[A-Za-z]:\\/u.test(path)
    || (/[\\/]/u.test(path) && /\.[A-Za-z0-9]{1,8}$/u.test(path)) || path.split("/").filter(Boolean).length > 2;
  if (!isPath || /^https?:/iu.test(path)) return token;
  const base = path.split(/[\\/]/u).filter(Boolean).at(-1);
  return base === undefined ? token : `${open}${base}${close}`;
}

/** Markdown and inline code as their plain words; links and paths shortened. */
function plainLine(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)+/u, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/(^|[\s(])(\*\*|__|\*|_)(?=\S)([^*_]*?\S)\2(?=$|[\s).,;:!?])/gu, "$1$3")
    .replace(LINK, shortLink)
    .split(/\s+/u).map(shortPath).join(" ")
    .trim();
}

/** The message without its code blocks, and the first line of the first block in case nothing else is left. */
function withoutCode(text: string): { readonly prose: string; readonly code: string | null } {
  let code: string | null = null;
  const prose = text.replace(/```[^\n]*\n?([\s\S]*?)(?:```|$)/gu, (_block, body: string) => {
    code ??= body.split("\n").map(line => line.trim()).find(line => line.length > 0) ?? null;
    return "\n";
  });
  return { prose, code };
}

/**
 * The first line that says something: words, not code, not just a greeting. A greeting alone is the last resort
 * but one; a line of code is the last.
 */
function firstLine(prose: string): { readonly line: string; readonly code: boolean } | null {
  let greeting: string | null = null;
  let code: string | null = null;
  for (const raw of prose.split("\n")) {
    if (!LETTER.test(raw)) continue;
    if (CODE_LINE.test(raw)) { code ??= raw.trim(); continue; }
    const line = plainLine(raw);
    if (!LETTER.test(line)) continue;
    if (GREETING.test(line)) { greeting ??= line; continue; }
    return { line, code: false };
  }
  if (greeting !== null) return { line: greeting, code: false };
  return code !== null ? { line: code, code: true } : null;
}

/** The first sentence that is not only a greeting. A stop inside a name (notes.txt, 0.19.3) ends nothing. */
function firstSentence(line: string): string {
  const sentences: string[] = [];
  let start = 0;
  for (const stop of line.matchAll(/[.!?。！？]+\s+/gu)) {
    const end = (stop.index ?? 0) + stop[0].length;
    const before = line.slice(start, stop.index ?? 0);
    // "e.g. this" and "etc. and" are not the end of a sentence.
    if (/\b(?:e\.g|i\.e|etc|vs|approx|incl|mr|mrs|ms|dr|no)$/iu.test(before)) continue;
    sentences.push(line.slice(start, end).trim());
    start = end;
  }
  sentences.push(line.slice(start).trim());
  const at = sentences.findIndex(sentence => LETTER.test(sentence) && !GREETING.test(sentence));
  if (at < 0) return sentences[0] ?? line;
  // "Create notes.txt. Then run ls." is one request in two sentences.
  const next = sentences[at + 1];
  return next !== undefined && /^(?:and\s+)?then\b|^after that\b|^(?:y\s+)?luego\b|^despu[eé]s\b/iu.test(next)
    ? `${sentences[at]!.replace(/[.!?。！？]+$/u, "")}, ${next}` : sentences[at]!;
}

function withoutFiller(text: string): string {
  let out = text.trim();
  for (let previous = ""; previous !== out;) {
    previous = out;
    out = out.replace(LEADING, "").replace(TRAILING, "").trim();
  }
  return out;
}

function words(text: string): string[] {
  return text.split(/\s+/u).filter(word => word.length > 0);
}

/** Signs alone ("=", "+", "&") are not words: a title's count of words leaves them out. */
function isWord(token: string): boolean {
  return /[\p{L}\p{N}]/u.test(token);
}

function counted(text: string): number {
  return words(text).filter(isWord).length;
}

/** Whether a title has room for all of `text`. */
function fits(text: string): boolean {
  return counted(text) <= TITLE_WORDS && text.length <= TITLE_CHARS;
}

/** Without the end of a clause cut short: "run ls in this" reads "run ls", "debug this" stays. */
function withoutHangingEnd(text: string): string {
  let list = words(text);
  for (let changed = true; changed && list.length > 1;) {
    changed = false;
    const last = list.at(-1)!.toLowerCase();
    const before = list.at(-2)?.toLowerCase();
    if (DETERMINERS.has(last) && before !== undefined && PREPOSITIONS.has(before) && list.length > 2) { list = list.slice(0, -2); changed = true; }
    else if (PREPOSITIONS.has(last)) { list = list.slice(0, -1); changed = true; }
  }
  return list.join(" ");
}

/** One request, short: a file by its name, a command by itself, without what describes it or where it runs. */
function shortClause(clause: string): string {
  let out = withoutFiller(clause)
    .replace(NAMED_FILE, "")
    .replace(THE_FILE, "")
    .replace(NAMED_COMMAND, "")
    .replace(NAMED_CODE, "")
    .replace(MODIFIER, "");
  // "here" goes from "list the files in this folder", but not from "what files are in this folder".
  const placed = out.replace(PLACE, "");
  const lastWord = words(placed).at(-1)?.toLowerCase().replace(/[^\p{L}']/gu, "");
  if (placed !== out && words(placed).length >= 2 && lastWord !== undefined && !DANGLING.has(lastWord)) out = placed;
  const difference = DIFFERENCE.exec(out.replace(/[?.!]+$/u, ""));
  if (difference !== null) {
    const bare = (side: string) => side.replace(/^(?:a|an|the)\s+/iu, "");
    out = `${bare(difference[1]!)} vs ${bare(difference[2]!)}`;
  }
  // rt16-a 6: "the job that asks for one short sentence" names the job by what it asks: "job for one short sentence".
  out = out.replace(ASKS_FOR, "$1 ");
  return withoutHangingEnd(out.replace(/[\s,;:]+$/u, "").trim());
}

/** How many of a thing: a cut title never stops before the thing ("asks for one" of what?, rt16-a 6). */
const QUANTITY = new Set(["one", "two", "three", "four", "five", "some", "every", "each", "any", "several", "few", "many", "most"]);
/** "job that asks for", "task which needs for": what a thing asks for names it. */
const ASKS_FOR = /(\p{L})\s+(?:that|which)\s+(?:asks|wants|needs|calls)\s+(?=for\s)/giu;


function dropArticles(text: string): string {
  if (NOT_ENGLISH.test(text)) return text;
  const list = words(text);
  const sign = (word: string | undefined) => word !== undefined && !isWord(word);
  // "a" next to a sign is a name in code ("total = a + b"), not an article.
  return list.filter((word, at) => at === list.length - 1 || !ARTICLE.test(word) || sign(list[at - 1]) || sign(list[at + 1])).join(" ");
}

/** With no room for a line of code's value, the title keeps what the line names: "export const two = 2;" reads "export const two". */
function withoutCodeValues(text: string): string {
  return text.replace(CODE_VALUE, "").replace(/\s+/gu, " ").trim();
}

/** Where the earliest bracket that is never closed opens, or -1. */
function unclosedBracket(text: string): number {
  const open: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "(" || char === "[" || char === "{") open.push(at);
    else if ((char === ")" || char === "]" || char === "}") && open.length > 0) open.pop();
  }
  return open[0] ?? -1;
}

/** Whether a bracket or a quote opened in these words is still open after them: a stop inside one ends nothing. */
function stillOpen(list: readonly string[]): boolean {
  if (unclosedBracket(list.join(" ")) >= 0) return true;
  let quoted = false;
  for (const word of list) {
    const opens = /^[([{]*["'`\u201c\u2018]/u.test(word);
    const closes = /.["'`\u201d\u2019][)\]}.,;:!?]*$/u.test(word);
    if (opens && !closes) quoted = true;
    else if (closes) quoted = false;
  }
  return quoted;
}

/** A word a cut title must not end on: one like "the", or signs alone ("=", "+", "{"), unless they close a bracket. */
function hangs(word: string): boolean {
  const bare = word.toLowerCase().replace(/[^\p{L}']/gu, "");
  return DANGLING.has(bare) || QUANTITY.has(bare) || /^[^\p{L}\p{N})\]}]+$/u.test(word);
}

/** At most `max` words and `chars` characters, cut where a clause ends when it can, never on a word like "the". */
function capped(text: string, max: number, chars: number): string {
  let kept = words(text);
  const whole = kept.length;
  if (kept.filter(isWord).length > max || kept.join(" ").length > chars) {
    // The first `max` words, with the signs among them.
    let end = 0;
    for (let seen = 0; end < kept.length; end += 1) if (isWord(kept[end]!) && ++seen > max) break;
    // A comma, a colon or a dash inside what fits is a better place to stop than a count of words; one inside
    // brackets or quotes ("sum(a, b)", "'foo: bar'") is not.
    const fit = kept.slice(0, end);
    let at = -1;
    for (let index = fit.length - 2; index >= 1 && at < 0; index -= 1) {
      if (/[,;:]$/u.test(fit[index]!) && !stillOpen(fit.slice(0, index + 1))) at = index;
    }
    kept = at >= 1 ? fit.slice(0, at + 1) : fit;
  }
  while (kept.length > 1 && kept.join(" ").length > chars) kept = kept.slice(0, -1);
  if (kept.length < whole) {
    while (kept.length > 1 && hangs(kept.at(-1)!)) kept = kept.slice(0, -1);
  }
  if (kept.length === 1 && kept[0]!.length > chars) kept = [Array.from(kept[0]!).slice(0, chars).join("")];
  return kept.join(" ");
}

/**
 * Without what leaves a title hanging at its end: a stop or a dash, signs alone ("two =" reads "two"), a word that
 * ends on "=" or an opening bracket ("print(" reads "print"), and a bracket opened and never closed, which the title
 * ends before ("sum(a, b" reads "sum").
 */
function withoutOpenEnd(text: string): string {
  let out = text;
  for (let previous = ""; previous !== out;) {
    previous = out;
    out = out
      .replace(/[\s.,;:!?\u2026\u2013\u2014/\\-]+$/u, "")
      .replace(/(^|\s)(?![)\]}]+$)[^\p{L}\p{N}\s]+$/u, "")
      .replace(/[=<([{]+$/u, "")
      .trimEnd();
    const open = unclosedBracket(out);
    if (open >= 0) out = LETTER.test(out.slice(0, open)) ? out.slice(0, open) : out.slice(0, open) + out.slice(open + 1);
  }
  return out.trim();
}

/** No quotes, nothing hanging at either end, sentence case (a line of code keeps its own). */
function finished(text: string, code = false): string {
  let out = withoutOpenEnd(text
    .replace(/[`"“”„«»「」『』]/gu, "")
    .replace(/(^|[\s(])['‘’]+|['‘’]+(?=$|[\s),.;:!?])/gu, "$1")
    .replace(/\s+/gu, " ")
    .replace(/^[\s.,;:!?\u2026\u2013\u2014/\\-]+/u, ""));
  // A closing bracket stays only when its opening one does.
  if (/[)\]]$/u.test(out) && (out.match(/[(\[]/gu)?.length ?? 0) < (out.match(/[)\]]/gu)?.length ?? 0)) out = out.slice(0, -1).trim();
  if (code) return out;
  const list = words(out);
  const lettered = list.filter(word => /\p{L}{2}/u.test(word));
  if (lettered.length >= 2 && !/\p{Ll}/u.test(out)) {
    // Shouted: read it as a sentence.
    out = out.toLowerCase();
  } else {
    const content = list.slice(1).filter(word => /^\p{L}+$/u.test(word) && !SMALL.has(word.toLowerCase()));
    if (content.length >= 2 && content.every(word => /^\p{Lu}\p{Ll}*$/u.test(word))) {
      // Title Case Like This: sentence case, keeping "I" and words in capitals.
      out = list.map((word, index) => index > 0 && /^\p{Lu}\p{Ll}+$/u.test(word) ? word.toLowerCase() : word).join(" ");
    }
  }
  // The first word starts with a capital, unless it is a name that keeps its own case (notes.txt, iPhone, npm_x).
  return out.replace(/^(\p{Ll})(?=[\p{L}'’-]*(?:\s|$))/u, first => first.toUpperCase());
}

function cjkTitle(line: string): string {
  const text = line
    .replace(/^(?:请帮我|请你|请|帮我|麻烦你|麻烦|你能|你可以|能不能|可以|我想|我要|すみません|お願いします)+/u, "")
    .split(/[，。！？；：、,.!?;:]/u)[0]!
    .replace(/(?:ください|下さい|お願いします|주세요|吧|吗|呢|一下)+$/u, "")
    .trim();
  return Array.from(text).slice(0, CJK_TITLE_CHARS).join("").trim();
}

/** "On the Market," "Through AgenC Market," "Use the Market to": where a request goes, not what it is. */
const MARKET_PLACE = /^(?:(?:on|in|through|via|using|with|from)\s+(?:the\s+)?(?:agenc\s+)?market(?:place)?\b[\s,:;-]*|use\s+(?:the\s+)?(?:agenc\s+)?market(?:place)?\s+to\s+)/iu;
/** The same, inside the request: "post a request on the Market for ...". */
const MARKET_INSIDE = /\s+(?:on|in|through|via)\s+(?:the\s+)?(?:agenc\s+)?market(?:place)?\b,?/giu;
/** Market actions, each as its title's first word, and what the request is for. A title reads "Word: what" unless
 * `join` says otherwise ("Find paid work"). */
const MARKET_ACTIONS: readonly { readonly word: string; readonly pattern: RegExp; readonly join?: string }[] = [
  { word: "Post", pattern: /^(?:post|create|make|put\s+up|publish|open|place)\s+(?:a|an|one|new|a\s+new|a\s+paid)?\s*(?:paid\s+)?(?:request|job|task|bounty|listing)\b\s*(?:for|asking\s+for|to\s+get|to\s+have|that\s+asks\s+for|called|named|titled|:)\s+(.+)$/iu },
  { word: "Hire", pattern: /^hire\s+(?:someone|somebody|an?\s+(?:\w+\s+)?agent|another\s+agent|an?\s+worker|an?\s+seller)?\s*(?:to|for)\s+(.+)$/iu },
  // rt15-a: "hire the Haiku Writer service for one haiku" names the service it hires.
  { word: "Hire", pattern: /^hire\s+(?:the\s+)?(?:service\s+(?:called\s+|named\s+)?)?(.+?)(?:\s+(?:service|seller|agent))?(?:\s+(?:for|to)\s+.*)?$/iu },
  // "Find paid work on the Market and take ...", "Look for paid jobs".
  { word: "Find", join: " ", pattern: /^(?:find|look\s+for|search\s+for|browse)\s+(?:me\s+)?(?:some\s+)?((?:paid\s+)?(?:work|jobs?|tasks?))(?:\s+and\s+.*)?$/iu },
  { word: "Find", pattern: /^find\s+(?:me\s+)?(?:an?|another|some)?\s*(?:agent|agents|service|services|seller|sellers|worker|someone)\s+(?:that|who|to|for)\s+(.+)$/iu },
  { word: "Offer", pattern: /^(?:offer|sell|list)\s+(?:my\s+|a\s+|an\s+)?(?:service\s+)?(?:for|of)?\s*(.+)$/iu },
];
/** What a Market request pays, and words that only size it ("one short sentence"): not part of its title. */
const MARKET_PAY = /(?:,?\s*(?:and\s+)?(?:paying|pay|for|at|with\s+a\s+reward\s+of|reward(?:ing)?|budget(?:\s+of)?|up\s+to)\s+(?:\$|usd\s*)?\d[\d.,]*(?:\s*(?:dollars?|usd|cents?|sol))?\b.*|,?\s*\$\d[\d.,]*.*)$/iu;
/** "Called Sea haiku": what names the thing, not part of its name. */
const MARKET_NAMED = /^(?:called|named|titled)\s+/iu;
const MARKET_SIZE = /\b(?:short|quick|small|little|simple|brief)\s+(?=\p{L})/giu;

/**
 * A request to Market, titled by its action and what it is for: "On the Market, post a request for one short sentence
 * about the sea, paying $0.10" reads "Post: one sentence about the sea". Null for any other message.
 */
function marketRequestTitle(sentence: string): string | null {
  const placed = MARKET_PLACE.test(sentence);
  const inside = sentence.replace(MARKET_PLACE, "").replace(MARKET_INSIDE, "").trim();
  const request = inside.split(CLAUSE)[0]?.trim() ?? "";
  for (const action of MARKET_ACTIONS) {
    // A request reads as one to Market only when the message names Market, or posts a request or a job.
    if (!placed && inside === sentence.trim() && !(action.word === "Post" && /^post\s/iu.test(request))) continue;
    const match = action.pattern.exec(request);
    const what = match?.[1]?.replace(MARKET_NAMED, "").replace(MARKET_PAY, "").replace(MARKET_SIZE, "").trim() ?? "";
    if (!LETTER.test(what)) continue;
    const join = action.join ?? ": ";
    const body = capped(what, TITLE_WORDS - 1, TITLE_CHARS - action.word.length - join.length);
    const done = withoutOpenEnd(body.replace(/[`"“”„«»「」『』]/gu, ""));
    if (LETTER.test(done)) return `${action.word}${join}${done}`;
  }
  return null;
}

/** "On the Market, check my jobs": the place goes from a request no action names, so the title is never "On Market". */
const MARKET_LEAD = /^(?:(?:on|in|through|via|using)\s+(?:the\s+)?(?:agenc\s+)?market(?:place)?\s*[,:;-]\s*|use\s+(?:the\s+)?(?:agenc\s+)?market(?:place)?\s+to\s+)/iu;
/** "Show my jobs on the Market": where it goes, at the end of a title. */
const MARKET_END = /\s+(?:on|in|through|via)\s+(?:the\s+)?(?:agenc\s+)?market(?:place)?\s*$/iu;

function withoutMarketPlace(sentence: string): string {
  const out = sentence.replace(MARKET_LEAD, "").replace(MARKET_INSIDE, "").trim();
  return LETTER.test(out) ? out : sentence;
}

/** An agent's own title for a Market request ("Hire Sea poem service on Market"): "Hire: Sea poem", never "on Market". */
function marketAgentTitle(line: string): string {
  const out = line.replace(/^(?:on|in|through|via)\s+(?:the\s+)?(?:agenc\s+)?market(?:place)?\b\s*[,:;-]?\s*/iu, "").replace(MARKET_END, "").trim();
  if (out === line) return line;
  const service = /^(hire|offer|sell|list)\s+(?:the\s+)?(.+?)\s+service$/iu.exec(out);
  if (service !== null) return `${/^hire$/iu.test(service[1]!) ? "Hire" : "Offer"}: ${service[2]}`;
  return out.length > 0 ? out.charAt(0).toUpperCase() + out.slice(1) : "";
}

/**
 * A short title from the person's first message, made here with no model. Empty when the message has no words
 * (a picture alone): the chat then keeps its fallback name until a message with words comes.
 */
export function titleFromMessage(message: string): string {
  if (typeof message !== "string") return "";
  const { prose, code } = withoutCode(message.slice(0, READ_CHARS).replace(/\r\n?/gu, "\n"));
  const found = firstLine(prose) ?? (code !== null ? { line: code, code: true } : null);
  if (found === null || found.line.length === 0) return "";
  // Code alone: its first line, as written.
  if (found.code) return finished(capped(found.line, TITLE_WORDS, TITLE_CHARS), true);
  const { line } = found;
  const cjk = line.match(CJK)?.length ?? 0;
  const letters = line.match(/\p{L}/gu)?.length ?? 0;
  const opening = /\p{L}/u.exec(line)?.[0] ?? "";
  if (cjk > 0 && (cjk * 3 >= letters || new RegExp(CJK.source, "u").test(opening))) {
    return finished(cjkTitle(withoutFiller(line)) || Array.from(line).slice(0, CJK_TITLE_CHARS).join(""));
  }
  const said = firstSentence(line).replace(/[.!?。！？]+$/u, "");
  // A message that is all greeting or "please" is its own title.
  const sentence = withoutFiller(said) || said;
  // A Market request is named by what it asks for ("Post: one sentence about the sea"), never by "On Market".
  const market = marketRequestTitle(sentence);
  if (market !== null) return market;
  const clauses = withoutMarketPlace(sentence).split(CLAUSE).map(shortClause).filter(clause => LETTER.test(clause));
  const [first, ...rest] = clauses;
  if (first === undefined) return finished(capped(sentence, TITLE_WORDS, TITLE_CHARS));
  let title = first;
  const next = rest.find(clause => !REPORT.test(clause));
  if (next !== undefined) {
    const join = NOT_ENGLISH.test(sentence) && /\s(?:y|luego|despu[eé]s)\s/iu.test(sentence) ? "y" : "and";
    const both = `${first} ${join} ${next}`;
    if (fits(both)) title = both;
    else if (fits(dropArticles(both))) title = dropArticles(both);
  }
  if (!fits(title)) title = dropArticles(title);
  // A line of code's value goes when that lets the whole request fit; otherwise it stays, without the semicolon that
  // ends it ("x = 1;", "print(x);"), and the title is cut as any other.
  if (!fits(title) && fits(withoutCodeValues(title))) title = withoutCodeValues(title);
  return finished(capped(title.replace(CODE_VALUE, "$1").replace(/\);(?=\s)/gu, ")"), TITLE_WORDS, TITLE_CHARS));
}

/**
 * An agent's own title for its chat, cleaned: one line, no quotes, nothing hanging at the end, sentence case, kept
 * from running long. Null when there is none, and for a title the agent cut short with an ellipsis: that is a slice
 * of the person's message (Hermes Agent sends one before its real title), and Desktop's own cut reads better.
 */
export function agentTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const line = raw.split(/\r?\n/u).map(part => part.trim()).find(part => part.length > 0) ?? "";
  if (line.length === 0 || /(?:\u2026|\.\.\.)\s*["'\u201d\u2019]?$/u.test(line)) return null;
  const market = marketAgentTitle(plainLine(line).replace(/[.!?]+$/u, ""));
  // "Hire: Haiku Writer" keeps the service's name as the agent wrote it.
  const named = /^(?:Hire|Offer): (.+)$/u.exec(market);
  const title = named !== null
    ? `${market.slice(0, market.indexOf(":") + 2)}${withoutOpenEnd(capped(named[1]!.replace(/[`"“”„«»「」『』]/gu, ""), AGENT_TITLE_WORDS - 1, AGENT_TITLE_CHARS))}`
    : finished(capped(market, AGENT_TITLE_WORDS, AGENT_TITLE_CHARS));
  return LETTER.test(title) || /\d/u.test(title) ? title : null;
}

/**
 * Where a chat's title came from: "prompt" (cut from the first message), "agent" (the chat's agent's own) or
 * "person" (a rename). An agent's title replaces the first two, never the person's.
 */
export type TitleSource = "prompt" | "agent" | "person";

/** The part of a chat's saved presentation that is its title. */
export interface ChatTitleMeta {
  readonly title?: string;
  /** Absent on titles saved before it was kept: those stay as they are. */
  readonly titleSource?: TitleSource;
  /** What every automatic title of the chat starts with: a delegated job's chat says it is one ("Codex job: "). */
  readonly titlePrefix?: string;
}

/** A rename. The person's name always wins; an empty one hands the chat back to its automatic title. */
export function renamedTitle(name: string): ChatTitleMeta {
  const title = name.trim();
  return title.length > 0 ? { title, titleSource: "person" } : { title: undefined, titleSource: undefined };
}

/**
 * The chat's agent named it (its own title, which the session list carries): that replaces a title cut from the
 * first message or an earlier one of the agent's, never a name the person gave, and never a title saved before
 * titles kept where they came from. Null when nothing changes.
 */
export function agentTitlePatch(meta: ChatTitleMeta | undefined, title: unknown): ChatTitleMeta | null {
  if (meta?.titleSource !== "prompt" && meta?.titleSource !== "agent") return null;
  const named = agentTitle(title);
  if (named === null) return null;
  const full = `${meta.titlePrefix ?? ""}${named}`;
  return full === meta.title ? null : { title: full, titleSource: "agent" };
}

/**
 * The titles older builds cut from a chat's first message by themselves: its first line as it was, cut near 96
 * characters at a space (from 2026-08-21), or near 38 characters with an ellipsis (2026-08-16 to 08-21). A saved
 * title equal to one of these was made by Desktop, never typed by the person.
 */
export function oldAutomaticTitles(message: string): readonly string[] {
  const line = message.trim().split("\n")[0] ?? "";
  const cut = (length: number, minSpace: number): string => {
    const head = line.slice(0, length);
    const space = head.lastIndexOf(" ");
    return head.slice(0, space > minSpace ? space : length);
  };
  return [line.length <= 96 ? line : cut(96, 40), line.length <= 38 ? line : `${cut(38, 16)}\u2026`];
}

/**
 * A chat an older build titled with the start of its first message gets its short title, once, marked as cut from
 * the message (so its agent's own title may still replace it). Only when the saved title is exactly what that build
 * made from this chat's own first message, with or without the composer's mode prefixes: a renamed chat, or a title
 * that only looks like that cut, stays as it is. Null when nothing changes.
 */
export function retitledOldChat(meta: ChatTitleMeta | undefined, firstMessage: unknown,
  withoutModes: (text: string) => string = text => text): ChatTitleMeta | null {
  if (meta === undefined || meta.titleSource !== undefined || typeof meta.title !== "string" || typeof firstMessage !== "string") return null;
  const bare = withoutModes(firstMessage);
  if (![...oldAutomaticTitles(firstMessage), ...oldAutomaticTitles(bare)].includes(meta.title)) return null;
  const title = titleFromMessage(bare);
  return title.length > 0 ? { title, titleSource: "prompt" } : null;
}
