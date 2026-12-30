import { createPrivateKey } from "node:crypto";
import { bytesOf, holdsCode } from "../headless/bot/secrets.js";
import { readRecoveryCode } from "../headless/bot/owner/code.js";

// A Solana export and a transaction signature can both have 64 bytes.
// An export ends with the public key for its first 32 bytes. Check only
// the supplied text, never the person's addresses or any local files.
const pkcs8 = Buffer.from("302e020100300506032b657004220420", "hex");
const hexKey = /(?<![a-z0-9])(?:0x)?[a-f0-9]{64}(?![a-z0-9])/i;
const publicDigest = /\b(?:hash|checksum|digest|sha[- ]?256|fingerprint|commit)\b/i;
const tokens = /(?<![A-Za-z0-9])(?:(?:0[xX])?[a-fA-F0-9]{128}|[1-9A-HJ-NP-Za-km-z]{64,90})(?![A-Za-z0-9])/g;
export function walletText(text: string, privateLabel: boolean): boolean {
  if (/agenc-wallet-backup|\.agencbackup/i.test(text) || holdsCode(text)) return true;
  if (hexKey.test(text) && (privateLabel || !publicDigest.test(text))) return true;
  for (const [code] of text.matchAll(/\b[a-z0-9]{28}\b/gi)) {
    if ("code" in readRecoveryCode(code)) return true;
  }
  const transaction = !privateLabel && /\b(?:transactions?|tx|signatures?|sig|solscan|explorer)\b/iu.test(text);
  for (const [token] of text.matchAll(tokens)) {
    const bytes = token.length >= 128 ? Buffer.from(token.replace(/^0x/i, ""), "hex") : bytesOf(token);
    if (bytes?.length === 64) {
      const key = createPrivateKey({ key: Buffer.concat([pkcs8, bytes.subarray(0, 32)]), format: "der", type: "pkcs8" });
      if (Buffer.from(key.export({ format: "jwk" }).x!, "base64url").equals(bytes.subarray(32))) return true;
      // The high byte of an Ed25519 signature's little-endian scalar is at most 16.
      if (bytes[63]! <= 16 && !privateLabel) continue;
    }
    if (!transaction && token.length >= 85) return true;
  }
  return false;
}
