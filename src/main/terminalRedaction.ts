/** Model-facing terminal output only. The visible PTY stays untouched. */
interface SecretRange { start: number; end: number; marker: string }
export interface TerminalRedactionCut { readonly quote: "'" | '"' | null; readonly escaped: boolean; readonly privateKey: boolean }

const SECRET_CELL = "\ue000";
const PRIVATE_KEY_CELL = "\ue001";
const MAX_NORMALIZED_OUTPUT = 64 * 1024;
const MAX_COLUMN = 1000;
const NAME = "(?:[A-Za-z_][A-Za-z0-9_]*_(?:KEY|TOKEN|SECRET|PASSWORD)|API_?KEY|ACCESS_?TOKEN|REFRESH_?TOKEN|CLIENT_?SECRET|PRIVATE_?KEY|AUTHORIZATION|BEARER|PASSWORD|PASSWD|SECRET|TOKEN|KEY)";
const VALUE = "[^\\s;,}\\\"'\\x00-\\x1f\\x7f]+";
const QUOTE_OPENERS = [
  new RegExp(`\\b(?:export\\s+|env\\s+|set\\s+)?${NAME}\\s*=\\s*['\"]$`, "i"),
  new RegExp(`\"${NAME}\"\\s*:\\s*['\"]$`, "i"),
  new RegExp(`\\$env:${NAME}\\s*=\\s*['\"]$`, "i"),
  new RegExp(`\\bSet-Item\\s+(?:-Path\\s+)?(?:['\"]?env:${NAME}['\"]?)\\s+(?:-Value\\s+)?['\"]$`, "i"),
];
function unknownLongQuoteOpener(tail: string): boolean {
  let index = tail.length - 2;
  while (index >= 0 && /\s/u.test(tail[index]!)) index -= 1;
  if (tail[index] === "=" || tail[index] === ":") return true;
  return /(?:KEY|TOKEN|SECRET|PASSWORD)\s+['"]$/i.test(tail);
}

function privateMarker(text: string, kind: "BEGIN" | "END", from = 0): { start: number; end: number } | null {
  const prefix = `-----${kind} `;
  for (let start = text.indexOf(prefix, from); start >= 0; start = text.indexOf(prefix, start + prefix.length)) {
    let at = start + prefix.length;
    while (at < text.length && (text[at] === " " || text[at]! >= "A" && text[at]! <= "Z")) at += 1;
    if (text.slice(at - "PRIVATE KEY".length, at) === "PRIVATE KEY" && text.startsWith("-----", at))
      return { start, end: at + 5 };
  }
  return null;
}

function mergeRanges(ranges: SecretRange[]): SecretRange[] {
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const distinct: SecretRange[] = [];
  for (const range of ranges) {
    const last = distinct.at(-1);
    if (last && range.start < last.end) last.end = Math.max(last.end, range.end);
    else distinct.push({ ...range });
  }
  return distinct;
}

/** Only evicted bytes are fed here, so this state describes the retained buffer's left edge. */
export class TerminalRedactionBoundary {
  #quote: "'" | '"' | null = null;
  #escaped = false;
  #privateKey = false;
  #tail = "";
  #tailOverflow = false;
  get cut(): TerminalRedactionCut { return { quote: this.#quote, escaped: this.#escaped, privateKey: this.#privateKey }; }
  feed(text: string): void {
    for (const char of text) {
      if (this.#quote) {
        if (this.#escaped) this.#escaped = false;
        else if (char === "\\") this.#escaped = true;
        else if (char === this.#quote) { this.#quote = null; this.#tail = ""; this.#tailOverflow = false; }
        continue;
      }
      this.#tail += char;
      if (this.#tail.length > 256) { this.#tail = this.#tail.slice(-256); this.#tailOverflow = true; }
      if (char === "-" && this.#tail.endsWith("PRIVATE KEY-----")) {
        if (privateMarker(this.#tail, "BEGIN")?.end === this.#tail.length || this.#tailOverflow) this.#privateKey = true;
        if (this.#privateKey && privateMarker(this.#tail, "END")?.end === this.#tail.length) this.#privateKey = false;
      }
      if (!this.#privateKey && (char === "'" || char === '"') &&
        (QUOTE_OPENERS.some(pattern => pattern.test(this.#tail)) ||
          this.#tailOverflow && unknownLongQuoteOpener(this.#tail))) {
        this.#quote = char;
        this.#tail = "";
        this.#tailOverflow = false;
      } else if (char === "\n" && !QUOTE_OPENERS.some(pattern => pattern.test(this.#tail + '"')) ||
        char === ";" || char === "}") {
        this.#tail = "";
        this.#tailOverflow = false;
      }
    }
  }
}

function echoedPrefixLength(text: string, input: string): number {
  const scan = input + "\0" + text.slice(-input.length);
  const prefix = new Uint32Array(scan.length);
  for (let index = 1; index < scan.length; index += 1) {
    let candidate = prefix[index - 1]!;
    while (candidate > 0 && scan[index] !== scan[candidate]) candidate = prefix[candidate - 1]!;
    if (scan[index] === scan[candidate]) candidate += 1;
    prefix[index] = candidate;
  }
  return prefix[scan.length - 1] ?? 0;
}

/** Render the controls we understand. An unknown control discards its line. */
export function normalizeTerminalText(raw: string): string {
  let result = "", line: string[] = [], column = 0, discard = false, erased = false;
  const visibleLine = (): string => erased ? line.join("").replace(/ +$/u, "") : line.join("");
  const flush = (): void => { if (!discard) result = (result + visibleLine() + "\n").slice(-MAX_NORMALIZED_OUTPUT); line = []; column = 0; discard = false; erased = false; };
  const move = (target: number): void => {
    column = Math.min(MAX_COLUMN - 1, target);
    while (line.length < column) line.push(" ");
  };
  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i]!;
    if (char === "\r" && raw[i + 1] === "\n") { flush(); i += 1; continue; }
    if (char === "\n") { flush(); continue; }
    if (discard) continue;
    if (char === "\r") { column = 0; continue; }
    if (char === "\b") { column = Math.max(0, column - 1); continue; }
    if (char === "\t") { move((Math.floor(column / 8) + 1) * 8); continue; }
    if (char === "\u0007") continue;
    if (char === "\u001b") {
      if (raw[i + 1] === "]") {
        const end = raw.indexOf("\u0007", i + 2);
        const st = raw.indexOf("\u001b\\", i + 2);
        const finish = end < 0 ? st : st < 0 ? end : Math.min(end, st);
        if (finish < 0) { discard = true; continue; }
        i = finish + (finish === st ? 1 : 0);
        continue;
      }
      if (raw[i + 1] === "[") {
        const match = /\u001b\[([0-?]*)([ -/]*)([@-~])/y;
        match.lastIndex = i;
        const parsed = match.exec(raw);
        if (!parsed) { discard = true; continue; }
        i += parsed[0].length - 1;
        const [, params, intermediates, command] = parsed;
        if (intermediates || !/^(?:\d{0,6})(?:;\d{0,6})*$/.test(params!)) { discard = true; continue; }
        const number = params ? Number(params.split(";")[0]) : 0;
        if (command === "m") continue;
        if (params?.includes(";")) { discard = true; continue; }
        if (command === "K" && number <= 2) {
          erased = true;
          if (number === 0) line.length = Math.min(line.length, column);
          else if (number === 1) { move(column); for (let j = 0; j <= column; j += 1) line[j] = " "; }
          else { for (let j = 0; j < line.length; j += 1) line[j] = " "; }
          continue;
        }
        if (command === "D") { column = Math.max(0, column - (number || 1)); continue; }
        if (command === "C") { move(column + (number || 1)); continue; }
        if (command === "G") { move(Math.max(0, (number || 1) - 1)); continue; }
        if (command === "X") {
          erased = true;
          for (let j = column; j < Math.min(line.length, column + (number || 1)); j += 1) line[j] = " ";
          continue;
        }
        discard = true;
        continue;
      }
      discard = true;
      continue;
    }
    if (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || char === SECRET_CELL || char === PRIVATE_KEY_CELL) {
      // The sentinel cells are inserted only by the redaction pass below.
      if (char !== SECRET_CELL && char !== PRIVATE_KEY_CELL) { discard = true; continue; }
    }
    move(column);
    line[column] = char;
    column = Math.min(MAX_COLUMN - 1, column + 1);
  }
  return (result + (discard ? "" : visibleLine())).slice(-MAX_NORMALIZED_OUTPUT);
}

function secretRanges(text: string, withholdTail = false, typedInput: readonly string[] = []): SecretRange[] {
  const ranges: SecretRange[] = [];
  const add = (pattern: RegExp, group = 0, marker = "[redacted]"): void => {
    for (const match of text.matchAll(pattern)) {
      const value = match[group];
      if (!value) continue;
      const start = (match.index ?? 0) + (group === 0 ? 0 : match[0].lastIndexOf(value));
      ranges.push({ start, end: start + value.length, marker });
    }
  };
  for (let begin = privateMarker(text, "BEGIN"); begin; begin = privateMarker(text, "BEGIN", begin.end)) {
    const end = privateMarker(text, "END", begin.end);
    if (end) { ranges.push({ start: begin.start, end: end.end, marker: "[redacted private key]" }); begin = { ...begin, end: end.end }; }
    else { if (withholdTail) ranges.push({ start: begin.start, end: text.length, marker: "[redacted private key]" }); break; }
  }
  add(/\bBearer\s+([^\s,;'"\\]+)/gi, 1);
  add(/\b(?:sk-ant-|sk-|xai-|ghp_|gho_|github_pat_|glpat-|xox[BP]-)[A-Za-z0-9_-]{8,}\b/gi);
  add(/\bAKIA[0-9A-Z]{16}\b/g);
  add(/\bAIza[A-Za-z0-9_-]{12,}\b/g);
  add(new RegExp(`\\b(?:export\\s+|env\\s+|set\\s+)?${NAME}\\s*=\\s*(${VALUE})`, "gi"), 1);
  add(new RegExp(`"${NAME}"\\s*:\\s*(${VALUE})`, "gi"), 1);
  add(new RegExp(`\\$env:${NAME}\\s*=\\s*(${VALUE})`, "gi"), 1);
  add(new RegExp(`\\bSet-Item\\s+(?:-Path\\s+)?(?:['"]?env:${NAME}['"]?)\\s+(?:-Value\\s+)?(${VALUE})`, "gi"), 1);
  const addQuoted = (pattern: RegExp): void => {
    let scannedThrough = 0;
    for (const match of text.matchAll(pattern)) {
      const quote = match[1];
      if (!quote) continue;
      const start = (match.index ?? 0) + match[0].length - 1;
      if (start < scannedThrough) continue;
      let end = start + 1;
      while (end < text.length) {
        if (text[end] === "\\") { end += 2; continue; }
        if (text[end] === quote) { end += 1; break; }
        end += 1;
      }
      scannedThrough = end;
      ranges.push({ start, end: Math.min(end, text.length), marker: "[redacted]" });
    }
  };
  addQuoted(new RegExp(`\\b(?:export\\s+|env\\s+|set\\s+)?${NAME}\\s*=\\s*(['"])`, "gi"));
  addQuoted(new RegExp(`"${NAME}"\\s*:\\s*(['"])`, "gi"));
  addQuoted(new RegExp(`\\$env:${NAME}\\s*=\\s*(['"])`, "gi"));
  addQuoted(new RegExp(`\\bSet-Item\\s+(?:-Path\\s+)?(?:['"]?env:${NAME}['"]?)\\s+(?:-Value\\s+)?(['"])`, "gi"));
  for (const input of typedInput) {
    if (!input) continue;
    for (let index = text.indexOf(input); index >= 0; index = text.indexOf(input, index + 1))
      ranges.push({ start: index, end: index + input.length, marker: "[redacted]" });
    // A cursor read can happen while the PTY has echoed only the beginning.
    // Include even a one-character prefix; masking it is safer than exposing it.
    const length = echoedPrefixLength(text, input);
    if (length > 0 && length < input.length)
      ranges.push({ start: text.length - length, end: text.length, marker: "[redacted]" });
  }
  if (withholdTail) {
    // A cursor read can stop halfway through either a key name or its value.
    // Until a delimiter arrives, the final token has no safe classification.
    let start = text.length;
    while (start > 0 && !/[\s,;{}]/u.test(text[start - 1]!)) start -= 1;
    if (start < text.length && !text.endsWith("[redacted]") && !text.endsWith("[redacted private key]"))
      ranges.push({ start, end: text.length, marker: "[redacted]" });
  }
  return mergeRanges(ranges);
}

function redactSlice(text: string, start: number, end: number, ranges: readonly SecretRange[]): string {
  let result = "", cursor = start;
  for (const range of ranges) {
    if (range.end <= start || range.start >= end) continue;
    result += text.slice(cursor, Math.max(cursor, range.start)) + range.marker;
    cursor = Math.min(end, range.end);
  }
  return result + text.slice(cursor, end);
}

function cutRanges(text: string, startsMidStream: boolean, cut?: TerminalRedactionCut): SecretRange[] {
  if (!startsMidStream || !text) return [];
  const firstNewline = text.indexOf("\n");
  let uncertainEnd = firstNewline < 0 ? text.length : firstNewline + 1;
  let quote = cut?.quote ?? null;
  let escaped = cut?.escaped ?? false;
  for (let index = 0; index < text.length; index += 1) {
    if (firstNewline >= 0 && index > firstNewline && !quote) break;
    const char = text[index]!;
    if (escaped) escaped = false;
    else if (quote && char === "\\") escaped = true;
    else if (char === quote) quote = null;
    else if (!quote && (char === "'" || char === '"') && (firstNewline < 0 || index < firstNewline) &&
      (index === 0 || !/[A-Za-z0-9]/u.test(text[index - 1]!))) quote = char;
    if (firstNewline >= 0 && index > firstNewline && !quote) {
      const newline = text.indexOf("\n", index + 1);
      uncertainEnd = newline < 0 ? text.length : newline + 1;
      break;
    }
    if (index === text.length - 1 && quote) uncertainEnd = text.length;
  }
  if (cut?.privateKey || text.slice(0, uncertainEnd).includes("PRIVATE KEY-----")) {
    const end = privateMarker(text, "END");
    uncertainEnd = Math.max(uncertainEnd, end?.end ?? text.length);
  }
  const ranges: SecretRange[] = [];
  let start = 0;
  for (let index = 0; index < uncertainEnd; index += 1) {
    if (text[index] !== "\n") continue;
    if (index > start) ranges.push({ start, end: index, marker: cut?.privateKey ? "[redacted private key]" : "[redacted]" });
    start = index + 1;
  }
  if (start < uncertainEnd) ranges.push({ start, end: uncertainEnd, marker: cut?.privateKey ? "[redacted private key]" : "[redacted]" });
  return ranges;
}

export function redactTerminalText(text: string): string {
  return redactWithControls(text, false);
}

function redactWithControls(raw: string, withholdTail: boolean, typedInput: readonly string[] = [],
  inherited: readonly SecretRange[] = []): string {
  const ranges = mergeRanges([...secretRanges(raw, withholdTail, typedInput), ...inherited]);
  let masked = "", cursor = 0;
  for (const range of ranges) {
    masked += raw.slice(cursor, range.start) +
      (range.marker === "[redacted private key]" ? PRIVATE_KEY_CELL : SECRET_CELL).repeat(range.end - range.start);
    cursor = range.end;
  }
  masked += raw.slice(cursor);
  const rendered = normalizeTerminalText(masked)
    .replace(/\ue001+/g, "[redacted private key]")
    .replace(/\ue000+/g, "[redacted]");
  return redactSlice(rendered, 0, rendered.length, secretRanges(rendered, withholdTail, typedInput))
    .slice(-MAX_NORMALIZED_OUTPUT);
}

/** Match a cursor slice against the whole retained stream before redacting. */
export function redactTerminalResult<T extends { readonly text: string; readonly state?: string; readonly startCursor?: number }>(
  value: T, context = value.text, contextStartsMidStream = false, typedInput: readonly string[] = [],
  cut?: TerminalRedactionCut, contextStartCursor?: number): T {
  if (!value.text) return value;
  const withholdTail = value.state !== "exited";
  const ranges = mergeRanges([...secretRanges(context, withholdTail, typedInput), ...cutRanges(context, contextStartsMidStream, cut)]);
  let index = value.text === context ? 0 : undefined;
  if (index === undefined && value.startCursor !== undefined && contextStartCursor !== undefined) {
    const offset = value.startCursor - contextStartCursor;
    if (offset >= 0 && context.slice(offset, offset + value.text.length) === value.text) index = offset;
  }
  if (index === undefined) {
    index = context.indexOf(value.text);
    if (index < 0 || context.indexOf(value.text, index + 1) >= 0 && ranges.length > 0)
      return { ...value, text: "[redacted]" };
  }
  const inherited = ranges.filter(range => range.start < index + value.text.length && range.end > index)
    .map(range => ({ ...range, start: Math.max(0, range.start - index), end: Math.min(value.text.length, range.end - index) }));
  return { ...value, text: redactWithControls(value.text, withholdTail, typedInput, inherited) };
}
