/**
 * What an AgenC of 0.1.18 to 0.1.38 sealed with another key on a Mac, opened again when the person asks for it.
 *
 * Such a start used the keychain entry "Chromium Safe Storage" in place of AgenC's own (secureStorage.ts). What it
 * sealed is "v10" and AES-128-CBC under a key made from that entry's password (Chromium 130, os_crypt_mac.mm). macOS
 * asks the person before it hands that password out, so it is read only after they pressed the button for it: never at
 * a start, never by itself, once for each press.
 *
 * That cipher says nothing about a wrong key, so a value counts as opened only when it is what it must be: the
 * wallet's secret opens the wallet's own file, a provider key has the shape of one, an agent's token has its tag. It
 * is then sealed with AgenC's own key. The text as it was stays beside the file (`<file>.earlier`) until a later start
 * has opened the new one.
 */

import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { EarlierKeyResult } from "../shared/market.js";
import { changeProviderKey, macosKeychainFallbackAllowed, providerKeysPath } from "./keystore.js";
import { connectionFile, connectionHost } from "./market/marketConnection.js";
import { marketJobRoomsDir } from "./market/marketRooms.js";
import { decodeSecret, opensWallet, secretPath, writePrivate, type SecretSealer } from "./market/marketSecrets.js";
import { PAID_AGENT_FILE, SAVED_ROOM_LOGINS, slotHolds } from "./market/paidAgent.js";
import { secureStorage } from "./secureStorage.js";

/** The keychain entry Chromium names by default. */
export const EARLIER_ENTRY = { service: "Chromium Safe Storage", account: "Chromium" } as const;

export const EARLIER_KEY_WORDS = {
  storage: "AgenC cannot use its own keychain entry now, so nothing was changed. Quit AgenC, open it again, and let it use AgenC Safe Storage when macOS asks.",
  refused: "macOS did not let AgenC read that entry. Nothing was changed.",
  noEntry: "Your keychain has no entry named Chromium Safe Storage. Nothing was changed.",
  notThis: "That entry does not open it. Nothing was changed.",
  notSaved: "It opened, but could not be saved again. Nothing was lost. Check that this computer's disk has free space, then try again.",
} as const;

/** Whether that entry can be tried here: a Mac's login keychain, and AgenC's own key to seal with again. Asks for no other entry. */
export function earlierKeyOffered(): boolean {
  try { return macosKeychainFallbackAllowed() && secureStorage.isEncryptionAvailable(); } catch { return false; }
}

/** Opens with `password` what Electron 33 sealed on a Mac. Null when it does not open; noise is still possible. */
export function openSealed(password: string, sealed: Buffer): string | null {
  if (sealed.subarray(0, 3).toString("latin1") !== "v10") return null;
  const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
    return Buffer.concat([decipher.update(sealed.subarray(3)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  } finally {
    key.fill(0);
  }
}

type Content = Record<string, unknown>;

/** One of this app's files with sealed values: which fields hold them, and what each value must be. */
interface SealedFile {
  readonly path: string;
  readonly holds: "wallet" | "keys" | "connection" | "agent";
  readonly fields: (content: Content) => readonly string[];
  readonly fits: (content: Content, value: string) => boolean;
}

function sealedFiles(userDataPath: string): readonly SealedFile[] {
  const rooms = marketJobRoomsDir(userDataPath);
  const logins = join(rooms, SAVED_ROOM_LOGINS);
  const saved = existsSync(logins) ? new Set(readdirSync(logins).map((name) => name.replace(/\.earlier$/, ""))) : [];
  const one = (content: Content): string[] => (typeof content.sealed === "string" ? ["sealed"] : []);
  return [
    {
      path: secretPath(userDataPath), holds: "wallet", fields: one,
      fits: (_content, value) => { const secret = decodeSecret(value); return secret !== null && opensWallet(userDataPath, secret); },
    },
    {
      path: providerKeysPath(userDataPath), holds: "keys", fields: Object.keys,
      fits: (_content, value) => /^[\x20-\x7e]{1,16384}$/.test(value),
    },
    {
      path: connectionFile(userDataPath), holds: "connection", fields: one,
      fits: (content, value) => { try { return /^https:\/\/[\x21-\x7e]+$/i.test(value) && connectionHost(value) === content.host; } catch { return false; } },
    },
    ...[join(rooms, PAID_AGENT_FILE), ...[...saved].map((name) => join(logins, name))].map((path): SealedFile => ({
      path, holds: "agent", fields: one, fits: (slot, value) => slotHolds(rooms, slot, value),
    })),
  ];
}

function read(path: string): Content | null {
  try {
    const content: unknown = JSON.parse(readFileSync(path, "utf8"));
    return content !== null && typeof content === "object" && !Array.isArray(content) ? content as Content : null;
  } catch {
    return null;
  }
}

/** A value AgenC's own key opens, as text. */
function ownValue(sealer: SecretSealer, sealed: string): string | null {
  try { return sealer.decryptString(Buffer.from(sealed, "base64")); } catch { return null; }
}

/** The fields of a file that hold sealed text, and not a word for where the value is instead ("macos-keychain:v1"). */
function sealedFields(file: SealedFile, content: Content): readonly string[] {
  return file.fields(content).filter((field) => typeof content[field] === "string" && !(content[field] as string).includes(":"));
}

const beside = (path: string): string => `${path}.earlier`;

/** Open with `password` what does not open with AgenC's own key, and seal it with that one. Each file is changed whole or not at all. */
function sealAgain(userDataPath: string, sealer: SecretSealer, password: string): Extract<EarlierKeyResult, { ok: true }> {
  let wallet: "opened" | "locked" | undefined;
  let connection = false;
  let opened = 0;
  let locked = 0;
  for (const file of sealedFiles(userDataPath)) {
    const content = read(file.path);
    if (content === null) continue;
    const earlier: Record<string, string> = {};
    let left = 0;
    for (const field of sealedFields(file, content)) {
      const sealed = content[field] as string;
      const own = ownValue(sealer, sealed);
      if (own !== null && file.fits(content, own)) continue;
      const value = openSealed(password, Buffer.from(sealed, "base64"));
      if (value === null || !file.fits(content, value)) {
        // A wrong key opens one text in 256 as noise. A wallet that does not open with it is as locked as the others.
        if (own === null || file.holds === "wallet") left += 1;
        continue;
      }
      const again = sealer.encryptString(value).toString("base64");
      if (ownValue(sealer, again) !== value) throw new Error("Secure storage does not open what it just sealed");
      earlier[field] = sealed;
      content[field] = again;
    }
    const changed = Object.keys(earlier).length;
    if (changed > 0) {
      // The oldest text stays: an earlier press may have left one that no later start has settled yet.
      writePrivate(beside(file.path), JSON.stringify({ ...earlier, ...read(beside(file.path)) }));
      const write = (): void => writePrivate(file.path, JSON.stringify(content));
      if (file.holds === "keys") changeProviderKey(write);
      else write();
    }
    if (file.holds === "wallet") {
      wallet = changed > 0 ? "opened" : left > 0 ? "locked" : undefined;
      continue;
    }
    if (file.holds === "connection" && changed > 0) connection = true;
    opened += changed;
    locked += left;
  }
  return { ok: true, ...(wallet !== undefined && { wallet }), ...(connection && { connection }), opened, locked };
}

/** The person pressed the button: read that entry, which macOS asks them about, and open what it opens. Never throws. */
export async function openWithEarlierKey(options: {
  readonly userDataPath: string;
  readonly sealer: SecretSealer;
  readonly ask: () => Promise<string | undefined>;
}): Promise<EarlierKeyResult> {
  try {
    if (!options.sealer.isEncryptionAvailable()) return { ok: false, message: EARLIER_KEY_WORDS.storage };
  } catch {
    return { ok: false, message: EARLIER_KEY_WORDS.storage };
  }
  let password: string | undefined;
  try {
    password = await options.ask();
  } catch {
    return { ok: false, message: EARLIER_KEY_WORDS.refused };
  }
  if (!password) return { ok: false, message: EARLIER_KEY_WORDS.noEntry };
  try {
    const done = sealAgain(options.userDataPath, options.sealer, password);
    return done.wallet === "opened" || done.opened > 0 ? done : { ok: false, message: EARLIER_KEY_WORDS.notThis };
  } catch {
    // Never the error's own text: it could name what was being sealed.
    return { ok: false, message: EARLIER_KEY_WORDS.notSaved };
  }
}

/**
 * At a later start: forget the old text of every value that opens with AgenC's own key now, and of one that is gone
 * because the person removed it. The wallet's stays until its secret opens. Reads no other keychain entry.
 */
export function settleEarlierKey(userDataPath: string, sealer: SecretSealer): void {
  for (const file of sealedFiles(userDataPath)) {
    const kept = read(beside(file.path));
    if (kept === null) continue;
    const content = read(file.path);
    for (const field of Object.keys(kept)) {
      const sealed = content?.[field];
      const own = typeof sealed === "string" ? ownValue(sealer, sealed) : null;
      if (sealed === undefined ? file.holds !== "wallet" : own !== null && file.fits(content!, own)) delete kept[field];
    }
    if (Object.keys(kept).length === 0) rmSync(beside(file.path), { force: true });
    else writePrivate(beside(file.path), JSON.stringify(kept));
  }
}
