/**
 * The secret that unlocks the wallet's keys.
 *
 * The wallet service keeps its keys in an encrypted file and needs this secret
 * to open it. The secret is 32 random bytes that only this app can read back:
 * sealed with Electron safeStorage (the OS keychain), or where safeStorage
 * cannot protect it, kept as an item in the OS keychain itself: the macOS
 * login Keychain, or on Linux the desktop keyring. It is never written in the
 * clear, never passed on a command line, and never put in the provider-key
 * store (whose values are injected into Core's environment).
 *
 * Losing this secret means losing the wallet: the keys cannot be decrypted
 * without it. It lives with the OS account, like the provider keys do.
 */

import { replaceFileSync } from "../replaceFile.js";
import { createDecipheriv, createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { hostedMarketLaunch } from "../hostedMarketLaunch.js";

/**
 * Written beside the wallet in place of a sealed value, so a later run knows
 * the secret is an item in that OS keychain and not in the file.
 */
const KEYCHAIN_MARKERS = {
  "macos-keychain": "macos-keychain:v1",
  "linux-keyring": "linux-keyring:v1",
} as const;
export type KeychainKind = keyof typeof KEYCHAIN_MARKERS;
const KEYCHAIN_SERVICE_PREFIX = "ai.tetsuo.agenc.desktop.wallet";
const KEYCHAIN_ACCOUNT = "unlock";

/** The slice of Electron safeStorage this module needs (a seam for tests). */
export interface SecretSealer {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

export interface KeychainLike {
  get(service: string, account: string): string | undefined;
  set(service: string, account: string, secret: string): void;
  delete?(service: string, account: string): void;
}

export interface MarketSecretsOptions {
  readonly userDataPath: string;
  readonly sealer: SecretSealer;
  /**
   * The OS keychain, when this run can reach one. A new secret goes there
   * only when the sealer cannot protect it; a secret already kept there is
   * read from it whatever the sealer can do today.
   */
  readonly keychain?: KeychainLike;
  /** Which keychain `keychain` is. Defaults to the macOS login Keychain. */
  readonly keychainKind?: KeychainKind;
  /** How this run started (`hostedMarketLaunch`). Tests pass their own. */
  readonly platform?: NodeJS.Platform;
  readonly argv?: readonly string[];
}

/**
 * Why there is no secret. "sealed": secure storage works, but what is kept does not open with its key. "storage":
 * secure storage cannot be used now, or its own entry cannot be read. "file": the file with it is missing, damaged or
 * may not be read. "none": there is none yet, and nowhere safe to keep one.
 */
export type MarketSecretProblem = "sealed" | "storage" | "file" | "none";

export class MarketSecretsError extends Error {
  constructor(message: string, readonly problem: MarketSecretProblem) {
    super(message);
    this.name = "MarketSecretsError";
  }
}

/** The file beside the wallet that holds the sealed secret, or says which keychain has it. */
export function secretPath(userDataPath: string): string {
  return join(userDataPath, "wallet", "unlock.json");
}

// These Mac launches can use the login Keychain. They may only see
// contact text if the unlock secret itself stays in a sealed file. Check
// a pending replacement too. Never open Keychain or repair a file here.
export function sealedForMessages(userDataPath: string): boolean {
  const path = secretPath(userDataPath);
  try {
    for (const file of [path, path + ".new"]) {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) {
        if (file === path && walletMade(userDataPath)) return false;
        continue;
      }
      if (!stat.isFile() || stat.size > 65536) return false;
      const { sealed } = JSON.parse(readFileSync(file, "utf8"));
      if (typeof sealed !== "string" || inKeychain(sealed) || !sealed ||
          Buffer.from(sealed, "base64").toString("base64") !== sealed) return false;
    }
    return true;
  } catch { return false; }
}

function keychainService(userDataPath: string): string {
  const profile = createHash("sha256").update(resolve(userDataPath)).digest("hex").slice(0, 32);
  return `${KEYCHAIN_SERVICE_PREFIX}.${profile}`;
}

function sealerWorks(sealer: SecretSealer): boolean {
  try {
    return sealer.isEncryptionAvailable();
  } catch {
    return false;
  }
}

/** `from` takes the place of `path`, and is on the disk when this returns. */
function moveInto(from: string, path: string): void {
  replaceFileSync(from, path);
  if (process.platform === "win32") return;
  const folder = openSync(dirname(path), "r");
  try { fsyncSync(folder); } finally { closeSync(folder); }
}

/** Whole or not at all, and on the disk when this returns: a wallet is made with this secret right after. */
export function writePrivate(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, body, { mode: 0o600, flag: "wx", flush: true });
  try { moveInto(temporary, path); }
  catch (error) {
    // A failed Windows rename must not block the next exclusive write.
    if (process.platform === "win32") {
      try { rmSync(temporary, { force: true }); } catch { /* Report the original error. */ }
    }
    throw error;
  }
}

/** The wallet program's own file. It opens only with the secret kept here. */
export function walletPath(userDataPath: string): string {
  return join(userDataPath, "wallet", "mainnet", "vault.json");
}

function walletMade(userDataPath: string): boolean {
  try {
    lstatSync(walletPath(userDataPath));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** The secret as this module writes it down, or null: any other text is none. */
export function decodeSecret(encoded: string | undefined): Buffer | null {
  if (encoded === undefined || !/^[A-Za-z0-9+/]{43,}={0,2}$/.test(encoded)) return null;
  const secret = Buffer.from(encoded, "base64");
  return secret.length >= 32 ? secret : null;
}

/**
 * Whether `secret` opens the wallet that is here, by the check value the wallet program keeps in its file for that
 * (agenc-protocol, packages/agenc-wallet/src/vault.ts). True where no wallet was made yet: there is none to miss.
 */
export function opensWallet(userDataPath: string, secret: Buffer): boolean {
  if (!walletMade(userDataPath)) return true;
  try {
    const { version, kdf, check } = JSON.parse(readFileSync(walletPath(userDataPath), "utf8")) as {
      version: number; kdf: { name: string; N: number; r: number; p: number; salt: string }; check: { nonce: string; sealed: string };
    };
    // The same bounds as the wallet program's own.
    if (version !== 1 || kdf.name !== "scrypt" || !Number.isSafeInteger(kdf.N) || kdf.N < 16_384 || kdf.N > 1_048_576 || kdf.r !== 8 || kdf.p !== 1) return false;
    const key = scryptSync(secret, Buffer.from(kdf.salt, "base64"), 32, { N: kdf.N, r: 8, p: 1, maxmem: 96 * 1024 * 1024 });
    try {
      const sealed = Buffer.from(check.sealed, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(check.nonce, "base64"));
      decipher.setAAD(Buffer.from("agenc-wallet:check"));
      decipher.setAuthTag(sealed.subarray(-16));
      const opened = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
      const expected = Buffer.from("agenc-wallet-vault-v1");
      return opened.length === expected.length && timingSafeEqual(opened, expected);
    } finally {
      key.fill(0);
    }
  } catch {
    return false;
  }
}

const STILL_THERE = "Nothing was deleted, and your balance and agents are still there.";
const OR_A_BACKUP = "If you have a backup, you can restore it instead.";

/**
 * What a person reads when the key to their money does not open: what stands in the way and what they can do about it
 * here. Until 0.1.38 it was "Unlock your login keychain" for every cause and on Linux too, also while that keychain was
 * unlocked (issue 56). `kept` says which keychain holds it, null when it is sealed beside the wallet.
 */
function lockedWords(kept: KeychainKind | null, why: "sealed" | "unusable" | "gone"): string {
  if (kept !== null) {
    const name = kept === "linux-keyring" ? "keyring" : "login keychain";
    return why === "gone"
      ? `The key to your money is not in your ${name} any more. Your balance and agents are still there. If you have a backup, you can restore it.`
      : `The key to your money could not be read from your ${name}. ${STILL_THERE} Unlock your ${name} and try again. ${OR_A_BACKUP}`;
  }
  if (why === "sealed") return `AgenC cannot open the key to your money. ${STILL_THERE} ${OR_A_BACKUP}`;
  // On a Mac Electron asks for its entry once in a run, so only a new start asks again.
  const [what, first] = process.platform === "darwin" ? ["its own keychain entry, AgenC Safe Storage", "Quit AgenC, open it again, and allow that entry when macOS asks."]
    // `--hosted-market` picks the keyring for its own start. The app's icon, in the same session, can be without it.
    : process.platform === "linux" ? ["this computer's keyring", "Unlock the keyring, then quit AgenC and open it the way you did when you set up Market."]
    : ["this computer's secure storage", "Quit AgenC and open it again."];
  return `AgenC could not use ${what}, so it cannot open the key to your money. ${STILL_THERE} ${first} ${OR_A_BACKUP}`;
}

/**
 * The sealed secret or the marker kept for this profile, or null where there is none to lose: no file and no wallet,
 * or a damaged file and no wallet, which is moved aside. A new secret must never take the place of one a wallet needs:
 * on 0.1.38 a file that could not be read or parsed counted as no wallet yet, and its replacement opened nothing.
 */
function storedSecret(userDataPath: string): string | null {
  const path = secretPath(userDataPath);
  let problem: "missing" | "damaged" | "unreadable";
  try {
    const { sealed } = JSON.parse(readFileSync(path, "utf8")) as { sealed?: unknown };
    if (typeof sealed === "string") return sealed;
    problem = "damaged";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    problem = code === "ENOENT" ? "missing" : code === undefined ? "damaged" : "unreadable";
  }
  if (problem !== "unreadable" && !walletMade(userDataPath)) {
    if (problem === "damaged") replaceFileSync(path, `${path}.damaged-${Date.now()}`);
    return null;
  }
  const home = homedir();
  const shown = path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
  throw new MarketSecretsError(problem === "unreadable"
    ? `AgenC could not read the file with the key to your money: ${shown}. Nothing was changed. Check that your user account may read it, then try again.`
    : `The file with the key to your money is ${problem}: ${shown}. Nothing else was changed, and your balance and agents are still there. Put this file back from a copy of this computer, then try again. ${OR_A_BACKUP}`, "file");
}

/** True when a wallet has been created for this profile before. */
export function marketSecretExists(userDataPath: string): boolean {
  try {
    lstatSync(secretPath(userDataPath));
    return true;
  } catch (error) {
    // Let the guarded open explain an inaccessible profile or a missing unlock file.
    // Only a confirmed absence of both files means this is a new profile.
    return (error as NodeJS.ErrnoException).code !== "ENOENT" || walletMade(userDataPath);
  }
}

const NOT_SAVED = "The key to your money could not be saved on this computer. Check that its disk has free space, then try again.";

/** A secret that is written down beside the one in use, and how it takes that one's place. */
export interface NewUnlockSecret {
  readonly secret: Buffer;
  /** The wallet has it now. The file that was there is moved aside, never deleted. After a failure the next start does it (`waitingSecret`). */
  keep(): void;
  /** It was not used after all. */
  drop(): void;
}

/** `unlock.json.new` takes the place of the file in use, which is moved aside, never deleted. */
function takeNewSecret(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })) replaceFileSync(path, `${path}.replaced-${Date.now()}`);
  moveInto(`${path}.new`, path);
}

/**
 * Make a secret, for a new wallet or for one put back from a backup while the secret kept here does not open. It is on
 * the disk when this returns (`unlock.json.new`), so `keep`, once a wallet needs it, only renames; nothing that is in
 * use is touched before. Throws {@link MarketSecretsError} when the OS cannot keep a secret safely.
 */
export function newUnlockSecret(options: MarketSecretsOptions): NewUnlockSecret {
  const path = secretPath(options.userDataPath);
  const next = `${path}.new`;
  const made = randomBytes(32);
  const encoded = made.toString("base64");
  const written = (secret: Buffer, sealed: string, undo = (): void => {}): NewUnlockSecret => {
    const text = secret.toString("base64");
    const drop = (): void => {
      // A restore that ended badly can have put its wallet in place all the same: this is that wallet's only secret then.
      if (walletMade(options.userDataPath) && opensWallet(options.userDataPath, Buffer.from(text, "base64"))) return;
      try { rmSync(next, { force: true }); } catch { /* nothing was written */ }
      try { undo(); } catch { /* an item that stays in the keychain opens nothing, and the next try uses it */ }
    };
    try {
      writePrivate(next, JSON.stringify({ sealed }));
    } catch {
      drop();
      throw new MarketSecretsError(NOT_SAVED, "file");
    }
    return { secret, keep: () => takeNewSecret(path), drop };
  };
  const seal = (): NewUnlockSecret | null => {
    if (!sealerWorks(options.sealer)) return null;
    let sealed: string;
    try {
      sealed = options.sealer.encryptString(encoded).toString("base64");
    } catch {
      // A positive probe is not a guarantee; try the keychain where allowed.
      return null;
    }
    return written(made, sealed);
  };
  const store = (): NewUnlockSecret | null => {
    const { keychain } = options;
    if (keychain === undefined) return null;
    const service = keychainService(options.userDataPath);
    let there: Buffer | null = null;
    try {
      // An item that is already there can be the secret of a wallet that was moved away. It is used, not written over.
      there = decodeSecret(keychain.get(service, KEYCHAIN_ACCOUNT));
      if (there === null) keychain.set(service, KEYCHAIN_ACCOUNT, encoded);
    } catch {
      return null; // Reported below.
    }
    const marker = KEYCHAIN_MARKERS[options.keychainKind ?? "macos-keychain"];
    return there !== null ? written(there, marker) : written(made, marker, () => keychain.delete?.(service, KEYCHAIN_ACCOUNT));
  };
  // `--hosted-market` picks a sealer for its own start only. The app's icon, in the same session, has none and reads the
  // keychain item, so such a start keeps a new secret there first.
  const hosted = hostedMarketLaunch(options.platform ?? process.platform, options.argv ?? process.argv);
  const kept = hosted ? store() ?? seal() : seal() ?? store();
  if (kept !== null) return kept;
  throw new MarketSecretsError(
    "This computer has no secure storage to keep the key to your money in, so real money cannot be held safely here.",
    "none",
  );
}

const inKeychain = (sealed: string): boolean => (Object.values(KEYCHAIN_MARKERS) as string[]).includes(sealed);

/** The secret behind what a key file holds: sealed text, or the word for the keychain that has it. Null when it does not open. */
function readSecret(sealed: string, options: MarketSecretsOptions): Buffer | null {
  try {
    return decodeSecret(inKeychain(sealed) ? options.keychain?.get(keychainService(options.userDataPath), KEYCHAIN_ACCOUNT)
      : sealerWorks(options.sealer) ? options.sealer.decryptString(Buffer.from(sealed, "base64")) : undefined);
  } catch {
    return null;
  }
}

/** Whether the keychain that should hold the secret can be read and has no such item any more. */
function goneFromKeychain(options: MarketSecretsOptions): boolean {
  try {
    return options.keychain !== undefined && options.keychain.get(keychainService(options.userDataPath), KEYCHAIN_ACCOUNT) === undefined;
  } catch {
    return false;
  }
}

/**
 * The secret of a restore that was cut short once the backup was back (the computer stopped, or `keep` failed): it
 * waits in `unlock.json.new` and opens the wallet that is here, and the file in use does not. It takes that one's
 * place now, or at a later start. Null in every other case, with nothing changed.
 */
function waitingSecret(options: MarketSecretsOptions): Buffer | null {
  const path = secretPath(options.userDataPath);
  if (!existsSync(`${path}.new`) || !walletMade(options.userDataPath)) return null;
  const opening = (file: string): Buffer | null => {
    try {
      const secret = readSecret((JSON.parse(readFileSync(file, "utf8")) as { sealed: string }).sealed, options);
      return secret !== null && opensWallet(options.userDataPath, secret) ? secret : null;
    } catch {
      return null;
    }
  };
  const secret = opening(`${path}.new`);
  if (secret === null || opening(path) !== null) return null;
  try { takeNewSecret(path); } catch { /* it opens the wallet from where it is */ }
  return secret;
}

/**
 * Read the unlock secret, creating it on first use. Throws
 * {@link MarketSecretsError} with a sentence for the panel when the OS cannot
 * keep a secret safely, or when the one a wallet needs cannot be read: that
 * one is left as it is, never replaced.
 */
export function loadOrCreateUnlockSecret(options: MarketSecretsOptions): Buffer {
  const waiting = waitingSecret(options);
  if (waiting !== null) return waiting;
  const sealed = storedSecret(options.userDataPath);
  if (sealed === null) {
    const made = newUnlockSecret(options);
    try {
      made.keep();
    } catch {
      made.drop();
      throw new MarketSecretsError(NOT_SAVED, "file");
    }
    return made.secret;
  }
  const secret = readSecret(sealed, options);
  if (secret !== null) return secret;
  const kept = (Object.keys(KEYCHAIN_MARKERS) as KeychainKind[]).find((kind) => KEYCHAIN_MARKERS[kind] === sealed) ?? null;
  const why = kept !== null ? (goneFromKeychain(options) ? "gone" : "unusable") : sealerWorks(options.sealer) ? "sealed" : "unusable";
  throw new MarketSecretsError(lockedWords(kept, why), why === "sealed" ? "sealed" : "storage");
}
