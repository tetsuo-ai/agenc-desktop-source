/**
 * A link an MCP server asks the user to open, checked before it is shown.
 * The raw string can hide where it goes: bidi controls reorder it, a
 * lookalike host reads as another site, `trusted.example@evil.example`
 * opens evil.example, and a long link pushes its host out of sight. So the
 * dialog shows the parsed host and origin, which are ASCII, and the full
 * link as the parser serializes it, with everything unusual percent-encoded.
 */
export type ElicitationLink =
  | {
      readonly valid: true;
      /** The full link, serialized: ASCII only. */
      readonly href: string;
      readonly origin: string;
      /** The host the link opens, in ASCII (international names in punycode). */
      readonly host: string;
      /** A user name or password sits before the host. */
      readonly credentials: boolean;
    }
  | {
      readonly valid: false;
      /** The raw text with invisible and direction characters spelled out. */
      readonly shown: string;
    };

/** Characters that are invisible or reorder text, shown as code points. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb]/gu;

export function spellOutHidden(text: string): string {
  return text.replace(HIDDEN, (char) => `<U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`);
}

export function elicitationLinkOf(raw: string | undefined): ElicitationLink {
  if (raw === undefined) return { valid: false, shown: "" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { valid: false, shown: spellOutHidden(raw) };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { valid: false, shown: spellOutHidden(raw) };
  }
  return {
    valid: true,
    href: url.href,
    origin: url.origin,
    host: url.hostname,
    credentials: url.username.length > 0 || url.password.length > 0,
  };
}
