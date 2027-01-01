/**
 * Redaction for diagnostic text that goes to the app log. Error text from a
 * backend or a relay can carry credentials (a ticket in a URL, a bearer token,
 * a key in NAME=value form). The log keeps the shape of the failure and drops
 * the secret material. This is for logs only; nothing here decides what the
 * renderer may show.
 */
import { format } from "node:util";
import { redactTerminalText } from "./terminalRedaction.js";

const MAX_LOG_TEXT = 4096;
export const JOB_FAILURE_LINE_CHARS = 300;

/** One line as it may reach a log: no control characters or escapes, bounded. */
export function cleanFailureLine(line: string): string {
  // eslint-disable-next-line no-control-regex
  return line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim().slice(0, JOB_FAILURE_LINE_CHARS);
}

// The words can be anybody's, a megabyte of them too. So each pattern looks only so far ahead from where it starts, and a
// long text takes time by its length, not by its square.
const CREDENTIALS: readonly (readonly [RegExp, string])[] = [
  // Private Messages addresses and shared contact links.
  [/\b(?:agenc:[a-z_][\w-]{2,31}(?::|%3a)|(?:https?:\/\/)?(?:www\.)?agenc\.ag\/chat#)[^\s"'<>]*/gi, "[redacted]"],
  // A name and password in an address.
  [/\b([a-z][a-z0-9+.-]{0,100}:\/\/)[^\s/@"'<>]+@/giu, "$1[redacted]@"],
  // Authorization schemes and JWT-shaped tokens. Here and below a value has a digit, as every key has and a word has not.
  [/\b(Bearer|Basic)\s+(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{8,}/giu, "$1 [redacted]"],
  [/(?:(?<![A-Za-z0-9_-])|(?<=-)(?=[A-Za-z0-9_-]{0,500}\.))eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/gu, "[redacted]"],
  // Keys by the beginning their provider gives them. One the provider masked itself has a star in it and stays.
  [/(?<![A-Za-z0-9])(?:sk|xai|gsk|csk|nvapi|r8|hf|ghp|gho|ghs|ghu|github_pat|glpat|tvly|xox[abprs])[-_](?![A-Za-z0-9_-]{0,200}\*)(?=[A-Za-z_-]{0,100}\d)[A-Za-z0-9_-]{16,}/gu, "[redacted]"],
  [/(?<![A-Za-z0-9])(?:AIza(?![A-Za-z0-9_-]{0,200}\*)[A-Za-z0-9_-]{30,}|A[KS]IA[0-9A-Z]{16}(?![A-Za-z0-9_*-]))/gu, "[redacted]"],
  // A value that is named a credential: NAME=value, "name": "value", ?api-key=value.
  [/((?:api[-_]?key|access[-_]?key|secret|token|password|passphrase|private[-_]?key)["']?\s*[:=]\s*["']?)(?![^\s"'<>,;&}]{0,200}\*)(?=[^\s"'<>,;&}]{0,100}\d)[^\s"'<>,;&}*]{12,}/giu, "$1[redacted]"],
];

/**
 * A text without the credentials in it, and otherwise as it was: ids, paths, addresses and a key its provider masked
 * stay. For what a person reads of a failure, which a provider or a program worded, and for every line of the app log.
 */
export function hideCredentials(text: string): string {
  return CREDENTIALS.reduce((safe, [pattern, put]) => safe.replace(pattern, put), text);
}

/** From now on every line this process logs goes through `hideCredentials`: the system can keep what an app prints. */
export function guardConsole(target: Pick<Console, "debug" | "log" | "info" | "warn" | "error"> = console): void {
  for (const level of ["debug", "log", "info", "warn", "error"] as const) {
    const write = target[level].bind(target);
    target[level] = (...args: unknown[]): void => write(hideCredentials(format(...args)));
  }
}

export function redactForLog(value: unknown): string {
  const raw = value instanceof Error ? (value.stack ?? value.message) : typeof value === "string" ? value : safeJson(value);
  const text = raw
    // URL user info, query strings and fragments: tickets, tokens and signatures live there.
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu, "$1[redacted]@")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#][^\s"'<>]*/giu, "$1?[redacted]")
    // Authorization schemes and JWT-shaped tokens.
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/giu, "$1 [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/gu, "[redacted]")
    // Long opaque strings (keys, tickets, session ids) outside ordinary words.
    .replace(/(?<![A-Za-z0-9/_.-])[A-Za-z0-9_+/=-]{32,}(?![A-Za-z0-9/_.-])/gu, "[redacted]");
  // Apply the console's provider-specific rules to the final visible text.
  // Do this before truncating so a value crossing the log limit is masked in full.
  return hideCredentials(redactTerminalText(hideCredentials(text))).slice(0, MAX_LOG_TEXT);
}

function safeJson(value: unknown): string {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
}
