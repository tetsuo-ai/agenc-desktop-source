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

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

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
}

export class MarketSecretsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketSecretsError";
  }
}

function secretPath(userDataPath: string): string {
  return join(userDataPath, "wallet", "unlock.json");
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

function writePrivate(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, body, { mode: 0o600, flag: "wx" });
  renameSync(temporary, path);
}

/** True when a wallet has been created for this profile before. */
export function marketSecretExists(userDataPath: string): boolean {
  try {
    readFileSync(secretPath(userDataPath));
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the unlock secret, creating it on first use. Throws
 * {@link MarketSecretsError} with a sentence for the panel when the OS cannot
 * keep a secret safely.
 */
export function loadOrCreateUnlockSecret(options: MarketSecretsOptions): Buffer {
  const path = secretPath(options.userDataPath);
  let stored: { sealed?: unknown } | null = null;
  try {
    stored = JSON.parse(readFileSync(path, "utf8")) as { sealed?: unknown };
  } catch {
    stored = null;
  }

  if (stored !== null && typeof stored.sealed === "string") {
    const inKeychain = (Object.values(KEYCHAIN_MARKERS) as string[]).includes(stored.sealed);
    try {
      const encoded = inKeychain
        ? options.keychain?.get(keychainService(options.userDataPath), KEYCHAIN_ACCOUNT)
        : sealerWorks(options.sealer)
          ? options.sealer.decryptString(Buffer.from(stored.sealed, "base64"))
          : undefined;
      const secret = encoded === undefined ? Buffer.alloc(0) : Buffer.from(encoded, "base64");
      if (secret.length >= 32) return secret;
    } catch {
      // Fall through to the one honest answer below.
    }
    const keychainName = stored.sealed === KEYCHAIN_MARKERS["linux-keyring"] ? "keyring" : "login keychain";
    throw new MarketSecretsError(
      `The key to your money could not be read from this computer's secure storage. Unlock your ${keychainName} and try again.`,
    );
  }

  const secret = randomBytes(32);
  const encoded = secret.toString("base64");
  if (sealerWorks(options.sealer)) {
    try {
      writePrivate(path, JSON.stringify({ sealed: options.sealer.encryptString(encoded).toString("base64") }));
      return secret;
    } catch {
      // A positive probe is not a guarantee; try the keychain where allowed.
    }
  }
  if (options.keychain !== undefined) {
    try {
      options.keychain.set(keychainService(options.userDataPath), KEYCHAIN_ACCOUNT, encoded);
      writePrivate(path, JSON.stringify({ sealed: KEYCHAIN_MARKERS[options.keychainKind ?? "macos-keychain"] }));
      return secret;
    } catch {
      // Reported below.
    }
  }
  throw new MarketSecretsError(
    "This computer has no secure storage to keep the key to your money in, so real money cannot be held safely here.",
  );
}
