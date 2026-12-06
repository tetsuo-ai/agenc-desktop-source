/**
 * For an agent whose CLI has no `mcp remove` (or no `mcp add`): Desktop
 * changes the agent's own documented config file, only on the person's click.
 *
 * Every change keeps a copy of the file as it was (`<file>.agenc-backup`,
 * owner-only) and can be undone while nobody changed the file since. Only the
 * one entry Desktop added (`agenc_market` under the agent's MCP key) is touched:
 * the rest of the file, its comments included, stays byte for byte when an
 * entry is removed. Adding one to a file with comments is refused (the person
 * gets the snippet instead), because a rewrite would drop them.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface FileChange {
  readonly file: string;
  readonly backup: string | null;
  /** sha256 of the file right after Desktop's change; undo only while it still matches. */
  readonly afterSha256: string;
  /** Desktop made the file (there was none): undo removes it. */
  readonly created: boolean;
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

// ------------------------------------------------------------------ JSONC scan

type Token =
  | { kind: "punct"; value: "{" | "}" | "[" | "]" | ":" | ","; start: number; end: number }
  | { kind: "string"; value: string; start: number; end: number }
  | { kind: "literal"; start: number; end: number };

/** Tokens of a JSON-with-comments text, and whether it has comments. Throws on what JSON would not read. */
export function scanJsonc(text: string): { tokens: Token[]; comments: boolean } {
  const tokens: Token[] = [];
  let comments = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "﻿") { i += 1; continue; }
    if (c === "/" && text[i + 1] === "/") { comments = true; while (i < text.length && text[i] !== "\n") i += 1; continue; }
    if (c === "/" && text[i + 1] === "*") {
      comments = true;
      const close = text.indexOf("*/", i + 2);
      if (close === -1) throw new Error("Unclosed comment.");
      i = close + 2;
      continue;
    }
    if ("{}[]:,".includes(c)) { tokens.push({ kind: "punct", value: c as "{", start: i, end: i + 1 }); i += 1; continue; }
    if (c === "\"") {
      let j = i + 1;
      while (j < text.length && text[j] !== "\"") { if (text[j] === "\\") j += 1; j += 1; }
      if (j >= text.length) throw new Error("Unclosed string.");
      tokens.push({ kind: "string", value: JSON.parse(text.slice(i, j + 1)) as string, start: i, end: j + 1 });
      i = j + 1;
      continue;
    }
    const literal = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i));
    if (literal === null) throw new Error("Not JSON.");
    tokens.push({ kind: "literal", start: i, end: i + literal[0].length });
    i += literal[0].length;
  }
  return { tokens, comments };
}

/** The text as plain JSON: comments and trailing commas out. */
export function parseJsonc(text: string): unknown {
  const { tokens } = scanJsonc(text);
  let out = "";
  tokens.forEach((token, index) => {
    const next = tokens[index + 1];
    if (token.kind === "punct" && token.value === "," && next?.kind === "punct" && (next.value === "}" || next.value === "]")) return;
    out += text.slice(token.start, token.end);
  });
  return out.trim().length === 0 ? {} : JSON.parse(out);
}

/** Index of the token that closes the value starting at `index`. */
function valueEnd(tokens: Token[], index: number): number {
  const first = tokens[index];
  if (first === undefined) throw new Error("Not JSON.");
  if (first.kind !== "punct") return index;
  let depth = 0;
  for (let i = index; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.kind !== "punct") continue;
    if (token.value === "{" || token.value === "[") depth += 1;
    if (token.value === "}" || token.value === "]") { depth -= 1; if (depth === 0) return i; }
  }
  throw new Error("Not JSON.");
}

/** The members of the object whose `{` is tokens[open]: key token index, value range. */
function members(tokens: Token[], open: number): Array<{ key: string; keyIndex: number; valueIndex: number; valueEndIndex: number }> {
  const found = [];
  let i = open + 1;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (token.kind === "punct" && token.value === "}") return found;
    if (token.kind === "punct" && token.value === ",") { i += 1; continue; }
    if (token.kind !== "string" || tokens[i + 1]?.kind !== "punct" || (tokens[i + 1] as { value: string }).value !== ":") throw new Error("Not JSON.");
    const end = valueEnd(tokens, i + 2);
    found.push({ key: token.value, keyIndex: i, valueIndex: i + 2, valueEndIndex: end });
    i = end + 1;
  }
  throw new Error("Not JSON.");
}

/**
 * The text without `path[last]` inside the object at `path[..last]`, the rest
 * kept as it is, or null when there is no such entry.
 */
export function removeJsoncMember(text: string, path: readonly string[]): string | null {
  const { tokens } = scanJsonc(text);
  if (tokens[0]?.kind !== "punct" || tokens[0].value !== "{") return null;
  let open = 0;
  for (let depth = 0; depth < path.length; depth += 1) {
    const list = members(tokens, open);
    const index = list.findIndex(entry => entry.key === path[depth]);
    if (index === -1) return null;
    const entry = list[index]!;
    if (depth < path.length - 1) {
      const value = tokens[entry.valueIndex]!;
      if (value.kind !== "punct" || value.value !== "{") return null;
      open = entry.valueIndex;
      continue;
    }
    // Remove "key": value and one comma next to it, from the end of the previous token on.
    const before = tokens[entry.keyIndex - 1]!;
    const after = tokens[entry.valueEndIndex + 1];
    let start: number;
    let end: number;
    if (after?.kind === "punct" && after.value === ",") {
      // From the removed member's line to the next member's line, so the next one keeps its indent.
      const next = tokens[entry.valueEndIndex + 2];
      start = lineStartAfter(text, before.end, tokens[entry.keyIndex]!.start);
      end = lineStartAfter(text, after.end, next?.start ?? after.end);
    } else if (before.kind === "punct" && before.value === ",") {
      start = tokens[entry.keyIndex - 2]!.end;
      end = tokens[entry.valueEndIndex]!.end;
    } else {
      start = before.end;
      end = tokens[entry.valueEndIndex]!.end;
    }
    return text.slice(0, start) + text.slice(end);
  }
  return null;
}

/** From `from`, skip to the start of the line holding `to`, when only blanks lie between. */
function lineStartAfter(text: string, from: number, to: number): number {
  const gap = text.slice(from, to);
  const newline = gap.lastIndexOf("\n");
  if (newline === -1 || /[^\s]/.test(gap.slice(0, newline))) return from;
  return from + newline;
}

// ------------------------------------------------------------------ edits

function ensureNotLink(file: string): void {
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw new Error("That settings file is a link; change it by hand.");
}

function writeAtomic(file: string, content: string, mode?: number): void {
  const temp = `${file}.agenc-${process.pid}.tmp`;
  writeFileSync(temp, content, mode === undefined ? undefined : { mode });
  if (mode !== undefined) chmodSync(temp, mode);
  renameSync(temp, file);
}

function keepBackup(file: string, before: string): string {
  const backup = `${file}.agenc-backup`;
  writeAtomic(backup, before, 0o600);
  return backup;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Remove Desktop's entry from a JSON or JSONC settings file. Null when it was not there. */
export function removeEntryFromJsonFile(file: string, path: readonly string[]): FileChange | null {
  ensureNotLink(file);
  if (!existsSync(file)) return null;
  const before = readFileSync(file, "utf8");
  const after = removeJsoncMember(before, path);
  if (after === null) return null;
  // The result must read as the old settings minus exactly that entry.
  const expected = parseJsonc(before) as Record<string, unknown>;
  let parent: Record<string, unknown> = expected;
  for (const key of path.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
  delete parent[path[path.length - 1]!];
  if (!sameJson(parseJsonc(after), expected)) throw new Error("Could not remove the entry cleanly; remove it by hand.");
  const backup = keepBackup(file, before);
  writeAtomic(file, after);
  return { file, backup, afterSha256: sha256(after), created: false };
}

/**
 * Add (or replace) Desktop's entry in a plain JSON settings file. A file with
 * comments is refused: the person gets the snippet to paste instead.
 */
export function addEntryToJsonFile(file: string, path: readonly string[], value: unknown): FileChange {
  ensureNotLink(file);
  const exists = existsSync(file);
  const before = exists ? readFileSync(file, "utf8") : "";
  if (exists && scanJsonc(before).comments) throw new Error("That settings file has comments; add the entry by hand.");
  const settings = (before.trim().length === 0 ? {} : parseJsonc(before)) as Record<string, unknown>;
  if (settings === null || typeof settings !== "object" || Array.isArray(settings)) throw new Error("That settings file is not an object.");
  let parent: Record<string, unknown> = settings;
  for (const key of path.slice(0, -1)) {
    const next = parent[key];
    if (next === undefined) parent[key] = {};
    else if (next === null || typeof next !== "object" || Array.isArray(next)) throw new Error("That settings file has an unexpected shape.");
    parent = parent[key] as Record<string, unknown>;
  }
  parent[path[path.length - 1]!] = value;
  const after = `${JSON.stringify(settings, null, 2)}\n`;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const backup = exists ? keepBackup(file, before) : null;
  writeAtomic(file, after, exists ? undefined : 0o600);
  return { file, backup, afterSha256: sha256(after), created: !exists };
}

/** Put the file back as it was before Desktop's change, if nobody changed it since. */
export function undoFileChange(change: FileChange): { ok: true } | { ok: false; message: string } {
  ensureNotLink(change.file);
  const now = existsSync(change.file) ? readFileSync(change.file, "utf8") : null;
  if (now === null || sha256(now) !== change.afterSha256) {
    return { ok: false, message: "The settings file changed since, so it was left as it is." };
  }
  if (change.created) { rmSync(change.file, { force: true }); return { ok: true }; }
  if (change.backup === null || !existsSync(change.backup)) return { ok: false, message: "The copy of the old settings is gone." };
  writeAtomic(change.file, readFileSync(change.backup, "utf8"));
  return { ok: true };
}
