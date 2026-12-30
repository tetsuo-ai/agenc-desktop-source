import { wordsForAgent } from "../../../../shared/strangersWords.js";
import { agentText, personalData, reviewable } from "../../../messages/agentTools.js";
import type { BotPaths } from "../contract.js";
import { holdsCode, holdsKey } from "../secrets.js";
import { keysHere } from "../store/key.js";
import { check, type Relay } from "./relay.js";

// These never admit an exception, even inside a value the person approved.
const credential = /\b(?:password|passwd|passcode|passphrase|mnemonic|recovery (?:words|phrase|code)|(?:signing|ssh)[ -]?key|bearer|otp|totp|2fa|mfa|pin|cvv|cvc|one[ -]?time code|session cookie|auth token)\b\s*(?:(?:is|es)\s+|[:=]\s*|\s+(?!(?:field|input|label|dialog|form|screen|page|reset|button|policy|is|was|es|has|hasnt|failed|missing|required|invalid|expires)\b))\S{3,}|(?:密码|验证码|私钥)\s*(?:是|[:=])?\s*\S{3,}|\b(?:pwd|pass|auth|key|token|cookie)\s*[:=]\s*\S+|\b(?:otp|pin|code|c[oó]digo)\s*(?:is|es|:|=)?\s*(?:\d[\s-]?){4,8}\b|^code\s+[a-z]{5,}$/iu;
const token = /-----BEGIN|(?:^|[^\w])(?:sk-|xai-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|pk_live_|AIza)\S{6,}|\beyJ[A-Za-z0-9_-]{12,}\.[\w-]+\.[\w-]+|\b[A-Fa-f0-9]{64}\b|(?:^|\s)[A-Za-z0-9+/]{76,}={0,2}(?=\s|$)/u;
const financial = /\b(?:iban|routing|sort code|bank (?:account|details|number)|acct|account (?:number|no|id)|credit card|debit card|card (?:number|no|details))\b.{0,18}\d|\b[a-z]{2}\d{2}(?:\s*[a-z\d]){11,30}\b|(?:\p{Nd}[\s()./-]*){13}/iu;
const shortCode = /^(?=[A-Z0-9]{5,8}$)(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*\d)[A-Z0-9]+$|\b(?:code|otp|pin|código)\s*[:=]?\s*[A-Z0-9]{5,8}\b/u;
const email = /[^\s@]+@[^\s@]+|\b[\w.+-]+\s*(?:\[at\]|\(at\)|\sat\s)\s*[\w-]+(?:\.[\w-]+|\s*(?:\[dot\]|\(dot\)|\sdot\s)\s*\w{2,})/iu;
const numbers = /(?<![\p{L}\d])(?:\p{Nd}[\s+()./-]*){9}|(?:\+\d[\s()./-]*)(?:\d[\s()./-]*){6}|(?:\d[ ()/-]+){2,}\d{2,}|(?:\b(?:call|phone|mobile|tel|fax|sms|whatsapp|m[oó]vil|tel[eé]fono)\b|电话).{0,15}\p{Nd}{3}|(?:\b(?:zero|one|two|three|four|five|six|seven|eight|nine)[\s,-]+){3}|(?:^|\s)\d{6}(?=\s|$)/iu;
const post = /\b(?:p\.?\s*o\.?\s*box|post office box|postal code|zip code|postcode|street address|home address|mailing address|apartment|apt|suite)\b.{0,25}\d|\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b/iu;
const street = /\b\d{1,5}[a-z]?\s+(?:[\p{L}'.-]+\s+){1,5}(?:street|st|road|rd|ave(?:nue)?|blvd|boulevard|drive|dr|lane|ln|court|ct|place|pl|way|circle|trail|terrace|parkway|pkwy|highway|hwy|square|close|crescent)\b|\b(?:rue|allée|chemin|calle|avenida|via|plaza|paseo|route|broadway|strand|flat|building|unit)\b.{0,38}\d|\b\d{1,5}\s+(?:rue|allée|chemin|calle|via|plaza|route|broadway)\b|(?:straße|strasse|weg|platz)\s*\d|(?:路|街|巷|道|弄)\s*\d+\s*(?:号|楼|室)/iu;
const postal = (text: string) => post.test(text) || street.test(text);
const held = "Held back for privacy. Do not retry or disguise the value.";

/** Host-only, for one send. A name, a yes or a value in tool arguments or a received message grants nothing. */
export type Approval = { name: string; values: readonly string[] };

// An approval names the complete value, including punctuation and spelling. Never remove a
// substring of a different address or number before checking the rest of the line.
function exceptApproved(body: string, values: readonly string[]): string {
  let rest = body;
  for (const value of values) {
    if (!value || value !== value.trim() || !body.includes(value)) continue;
    const address = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u.test(value);
    const phone = /^\+?[\d ().-]+$/.test(value) && /^\d{9,12}$/.test(value.replace(/\D/g, ""));
    const place = postal(value) && /\d/.test(value) && !numbers.test(value) && !email.test(value);
    if (!address && !phone && !place) continue;
    rest = rest.replaceAll(value, (match, pos: number, line: string) => {
      const before = line.slice(0, pos), after = line.slice(pos + match.length);
      if ((before && !/\s$/.test(before)) || (after && !/^(?:[.,!?])?(?:\s|$)/.test(after))) return match;
      if (phone && (/\d[\s+().-]*$/.test(before) || /^[\s+().-]*\d/.test(after))) return match;
      if (place && (/\d/.test(before) || !/^[.!?]?$/.test(after))) return match;
      return " ";
    });
  }
  return rest;
}

function knownKeys(paths: BotPaths, relay: Relay) {
  const keys = keysHere(paths);
  return {
    addresses: keys.addresses,
    secrets: [...keys.secrets, ...relay.secrets.map(s => Buffer.from(s, "base64url"))],
    // Include both encodings in the same separator-aware check as the relay.
    texts: [...keys.texts, ...relay.secrets,
      ...keys.secrets.flatMap(key => [key.toString("base64"), key.toString("base64url"), key.toString("hex")])],
  };
}

export function inspect(paths: BotPaths, relay: Relay) {
  // Empty polls and previously seen lines need no key lookup.
  let known: ReturnType<typeof knownKeys> | undefined;
  return (value: string, outgoing = false, values: readonly string[] = []) => {
    check((!outgoing || Buffer.byteLength(value) <= 1200) && reviewable(value) && !wordsForAgent(value).hidden, "Held back. Use visible text up to 1,200 bytes and 12 lines.");
    const plain = value.normalize("NFKC");
    known ??= knownKeys(paths, relay);
    // Keep the original check for encoded values. Also compare known keys
    // when the sender has spaced or punctuated individual characters.
    const tight = plain.replace(/\s+/g, "");
    const compact = plain.replace(/[^A-Za-z0-9]/g, "");
    // Desktop's text filter and all known-key checks see the complete text.
    check(agentText(value) && !holdsCode(plain) && !holdsKey(value, known) &&
      (compact === value || !holdsKey(compact, known)) &&
      !known.texts.some(key => {
        const part = key.replace(/[^A-Za-z0-9]/g, "");
        return tight.includes(key) || (part.length >= 28 && compact.includes(part));
      }), held);
    // Only the bot's extra pattern checks need to distinguish public references
    // and settings from literal credentials. Do not mark the rest of a line safe.
    const references = plain
      .replace(/\b(sha-?256(?: of the file)?(?: is)?[ :]+)[a-f0-9]{64}\b/giu, "$1digest")
      .replace(/\b(transaction|signature|tx|sig)[ :]+[1-9A-HJ-NP-Za-km-z]{85,90}(?=[.,!?]?(?:\s|$))/gu, "$1 reference");
    const settings = plain
      .replace(/^\s*password_(?:min|max)_length\s*=\s*\d{1,3}\s*$/gimu, "length setting")
      .replace(/^\s*[a-z_]\w*\s*=\s*process\.env\.[a-z_]\w*\s*$/gimu, "environment setting")
      .replace(/\bpassword(?:\s+is\s+(?:required|different|missing|invalid|empty)|\s*[:=]\s*none)[.!?]?[ \t]*$/gimu, "field status");
    check(!token.test(references) && !credential.test(settings.replaceAll("_", " ")), held);
    if (outgoing) {
      const prose = plain.replace(/\b[a-f\d]{40}\b/giu, "commit");
      check(!financial.test(prose), held + " It looks like financial details.");
      const rest = exceptApproved(value, values).normalize("NFKC")
        .replace(/\b(?:19|20)\d\d[-/]\d\d[-/]\d\d\b/g, "date");
      if (rest !== plain && values.length) check(!/\b\d{5,}\b/.test(rest), held);
      const wording = rest.replace(/\b[a-f\d]{40}\b/giu, "commit").replace(
        /\b(?:SHA(?:256|384|512)|BASE64|ED25519|RTX\d{3,5}|HTTP\d{3})\b/gu, "term");
      check(!shortCode.test(wording), held + " It looks like a code.");
      check(!numbers.test(wording), held + " It looks like a phone or account number.");
      check(!email.test(rest), held + " It looks like an email address.");
      check(!postal(rest), held + " It looks like a postal address.");
      check(!personalData(wording), held);
    }
    return value;
  };
}

export { reviewable };
