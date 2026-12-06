/**
 * Redaction for diagnostic text that goes to the app log. Error text from a
 * backend or a relay can carry credentials (a ticket in a URL, a bearer token,
 * a key in NAME=value form). The log keeps the shape of the failure and drops
 * the secret material. This is for logs only; nothing here decides what the
 * renderer may show.
 */
import { redactTerminalText } from "./terminalRedaction.js";

const MAX_LOG_TEXT = 4096;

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
  return redactTerminalText(text).slice(0, MAX_LOG_TEXT);
}

function safeJson(value: unknown): string {
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
}
