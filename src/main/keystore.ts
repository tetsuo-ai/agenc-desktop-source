/**
 * Provider API keys entered in the app. Electron safeStorage remains the
 * primary backend. On macOS, some unsigned/local bundles report safeStorage
 * unavailable even though the login Keychain itself works; those profiles
 * use a generic-password item instead. On Linux the same goes for a session
 * Electron does not take for a desktop: there each key is an item of the
 * desktop keyring, as the wallet's is. With neither, no key is saved, and
 * the person reads what to do. No provider secret is ever plaintext
 * in the metadata file, a process argument, a log, or an error message.
 * Decrypted values are injected only into provider-aware daemon and model
 * commands; plugin, MCP, marketplace, git, and gh commands never receive them.
 */

import { replaceFileSync } from "./replaceFile.js";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { app } from "electron";
import { LinuxKeyring, linuxKeyringAvailable, secretToolPath } from "./linuxKeyring.js";
import { macosKeychain } from "./macosKeychain.js";
import { PROVIDER_KEY_SLOTS } from "./providerEnvOverrides.js";
import { secureStorage } from "./secureStorage.js";
import { SAVED_KEY_CLOSED } from "../shared/providerBalance.js";

const ENV_VAR_NAME = /^[A-Z][A-Z0-9_]*$/;
const MACOS_KEYCHAIN_MARKER = "macos-keychain:v1";
const LINUX_KEYRING_MARKER = "linux-keyring:v1";
const MACOS_KEYCHAIN_SERVICE_PREFIX = "ai.tetsuo.agenc.desktop.provider-keys";
/** Core can list a provider this app does not know yet, and Settings shows it with Add key. */
const UNKNOWN_KEY_NAME = "This version of AgenC cannot keep a key for this provider. Update AgenC, then add the key again.";

export function providerKeysPath(userDataPath: string): string {
  return join(userDataPath, "provider-keys.json");
}

function storePath(): string {
  return providerKeysPath(app.getPath("userData"));
}

/** Every row of the file, also one no provider reads: a save keeps what is there. */
function readStore(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(storePath(), "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          ENV_VAR_NAME.test(entry[0]) &&
          typeof entry[1] === "string" &&
          entry[1].length > 0,
      ),
    );
  } catch {
    // First run, a removed profile, or an unreadable legacy file.
    return {};
  }
}

/** The rows that are a provider's key. Core gets these as its environment, so no other name is listed, opened or handed on. */
function providerRows(): Record<string, string> {
  return Object.fromEntries(Object.entries(readStore()).filter(([name]) => PROVIDER_KEY_SLOTS.has(name)));
}

/** Same-directory replace: readers see the old complete map or the new one. */
function writeStore(store: Record<string, string>): void {
  const path = storePath();
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporaryPath = join(
    directory,
    `.provider-keys.${process.pid}.${randomUUID()}.tmp`,
  );
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(descriptor, JSON.stringify(store, null, 2));
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    replaceFileSync(temporaryPath, path);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    try {
      unlinkSync(temporaryPath);
    } catch {
      // A successful rename has already removed the temporary path.
    }
  }
}

export function macosKeychainFallbackAllowed(
  platform: NodeJS.Platform = process.platform,
  argv: readonly string[] = process.argv,
): boolean {
  return (
    platform === "darwin" &&
    !argv.some(
      (argument) =>
        argument === "--use-mock-keychain" ||
        argument.startsWith("--use-mock-keychain="),
    )
  );
}

/** A stable but non-identifying service isolates normal and test profiles. */
export function macosKeychainServiceForUserData(userDataPath: string): string {
  const profile = createHash("sha256")
    .update(resolve(userDataPath))
    .digest("hex")
    .slice(0, 32);
  return `${MACOS_KEYCHAIN_SERVICE_PREFIX}.${profile}`;
}

function keychainService(): string {
  return macosKeychainServiceForUserData(app.getPath("userData"));
}

/** The OS keychain itself, and what a row says when its key is an item there. */
interface OsKeychain {
  readonly marker: string;
  get(service: string, name: string): string | undefined;
  set(service: string, name: string, secret: string): void;
  delete(service: string, name: string): void;
}

/** The macOS login Keychain, or the Linux desktop keyring, when this run can reach one. */
function osKeychain(): OsKeychain | undefined {
  if (macosKeychainFallbackAllowed()) {
    return {
      marker: MACOS_KEYCHAIN_MARKER,
      get: (service, name) => macosKeychain.get(service, name),
      set: (service, name, secret) => macosKeychain.set(service, name, secret),
      delete: (service, name) => macosKeychain.delete(service, name),
    };
  }
  if (!linuxKeyringAvailable()) return undefined;
  // The name the person reads in their password manager.
  const item = (name: string): LinuxKeyring => new LinuxKeyring(`AgenC provider key ${name}`);
  return {
    marker: LINUX_KEYRING_MARKER,
    get: (service, name) => item(name).get(service, name),
    set: (service, name, secret) => item(name).set(service, name, secret),
    delete: (service, name) => item(name).delete(service, name),
  };
}

const inKeychain = (row: string | undefined): boolean => row === MACOS_KEYCHAIN_MARKER || row === LINUX_KEYRING_MARKER;

/**
 * The Linux keyring did not open when the keys were read. Each further question would put its password prompt up again
 * and hold the app meanwhile, so it is asked again only when the person looks at their saved keys or changes one.
 */
let keyringClosed = false;

function encryptionAvailable(): boolean {
  try {
    return secureStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

/** On Linux: what the person can do so that a keyring is there. */
function keyringNeeded(): string {
  return secretToolPath() === null ? "Install libsecret-tools"
    : "Start or unlock your keyring (GNOME Keyring, KWallet or KeePassXC)";
}

function unavailable(): never {
  throw new Error(
    process.platform === "linux" ? `${keyringNeeded()}, then save the key again.`
      : "Secure OS key storage is unavailable. The key cannot be stored safely.",
  );
}

/**
 * By name, what helps where a saved key does not open and saving it again would not work either. A name that is not here
 * can be saved again. A key that is an item of the keyring is changed there, also in a session where Electron can seal.
 */
export function lockedKeyHints(names: readonly string[]): Readonly<Record<string, string>> {
  if (process.platform !== "linux" || (osKeychain() !== undefined && !keyringClosed)) return {};
  const store = readStore();
  const seals = encryptionAvailable();
  return Object.fromEntries(names.filter((name) => !seals || inKeychain(store[name]))
    .map((name) => [name, `${keyringNeeded()}, then open AgenC again.`]));
}

function writeStoreOrThrow(store: Record<string, string>): void {
  try {
    writeStore(store);
  } catch {
    throw new Error("Secure provider-key metadata could not be saved");
  }
}

/** Transactionally replace one keychain item plus its local marker. */
function setKeychainValue(
  keychain: OsKeychain,
  store: Record<string, string>,
  name: string,
  secret: string,
): void {
  const service = keychainService();
  let previous: string | undefined;
  try {
    previous = keychain.get(service, name);
    keychain.set(service, name, secret);
  } catch (error) {
    // A keyring that stayed locked, or answers nothing: the person can do something about it.
    keyringClosed = keychain.marker === LINUX_KEYRING_MARKER;
    if (keyringClosed) unavailable();
    throw error;
  }
  try {
    writeStore({ ...store, [name]: keychain.marker });
  } catch {
    try {
      if (previous === undefined) keychain.delete(service, name);
      else keychain.set(service, name, previous);
    } catch {
      // Keep the original failure generic; neither error may expose a secret.
    }
    throw new Error("Secure provider-key metadata could not be saved");
  }
}

/** Env-var names with a stored key (never the values). */
export function listProviderKeys(): readonly string[] {
  return Object.keys(providerRows()).sort();
}

// Keychain edits can take effect before the encrypted manifest is replaced.
export function changeProviderKey(action: () => void): void {
  const epoch = storePath() + ".epoch";
  mkdirSync(dirname(epoch),{recursive:true,mode:0o700});
  writeFileSync(epoch,"changing",{mode:0o600,flush:true});
  try { action(); } finally { writeFileSync(epoch,randomUUID(),{mode:0o600,flush:true}); }
}
export function setProviderKey(envVar: string, value: string): void {
  keyringClosed = false;
  changeProviderKey(()=>saveProviderKey(envVar,value));
}
function saveProviderKey(envVar: string, value: string): void {
  const name = envVar.trim();
  if (!PROVIDER_KEY_SLOTS.has(name)) {
    throw new Error(UNKNOWN_KEY_NAME);
  }
  const secret = value.trim();
  if (secret.length === 0) {
    throw new Error("The key is empty");
  }
  // Such a key never opened again (`openRow`), and the keyring takes none.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(secret)) {
    throw new Error("The key has a line break in it. Copy it again, whole and alone.");
  }

  const store = readStore();
  const keychain = osKeychain();
  // Once a row lives in the keychain, updates stay there. This avoids duplicating
  // a credential merely because safeStorage becomes available on a later run.
  if (inKeychain(store[name])) {
    if (keychain?.marker !== store[name]) unavailable();
    setKeychainValue(keychain!, store, name, secret);
    return;
  }

  if (encryptionAvailable()) {
    try {
      const encrypted = secureStorage.encryptString(secret).toString("base64");
      writeStoreOrThrow({ ...store, [name]: encrypted });
      return;
    } catch {
      // A positive availability probe is not a guarantee: a locked or
      // unavailable login keychain can still make the actual operation fail.
    }
  }
  if (keychain === undefined) unavailable();
  setKeychainValue(keychain!, store, name, secret);
}

export function deleteProviderKey(envVar: string): void {
  keyringClosed = false;
  changeProviderKey(()=>removeProviderKey(envVar));
}
function removeProviderKey(envVar: string): void {
  const name = envVar.trim();
  if (!ENV_VAR_NAME.test(name)) return;
  const store = readStore();
  if (store[name] === undefined) return;
  const next = { ...store };
  delete next[name];

  if (!inKeychain(store[name])) {
    writeStoreOrThrow(next);
    return;
  }
  const keychain = osKeychain();
  if (keychain?.marker !== store[name]) {
    throw new Error(
      process.platform === "linux" ? `${keyringNeeded()}, then remove the key again.`
        : "Secure OS key storage is unavailable. The key cannot be deleted safely.",
    );
  }

  const service = keychainService();
  let previous: string | undefined;
  try {
    previous = keychain!.get(service, name);
    if (previous !== undefined) keychain!.delete(service, name);
  } catch (error) {
    keyringClosed = keychain!.marker === LINUX_KEYRING_MARKER;
    if (keyringClosed) throw new Error(`${keyringNeeded()}, then remove the key again.`);
    throw error;
  }
  try {
    writeStore(next);
  } catch {
    try {
      if (previous !== undefined) keychain!.set(service, name, previous);
    } catch {
      // Best-effort rollback; the manifest still contains the old marker.
    }
    throw new Error("Secure provider-key metadata could not be saved");
  }
}

/**
 * What a sealed row holds, or undefined when it does not open. Sealed with another key it opens to noise about once in
 * 256 times, because that cipher checks only its padding (issue 56). No key anyone saved here holds such characters, so
 * noise is no key: it must not reach Core or a provider as one.
 */
function openRow(encoded: string): string | undefined {
  const value = secureStorage.decryptString(Buffer.from(encoded, "base64"));
  // eslint-disable-next-line no-control-regex
  return value.length === 0 || /[\u0000-\u001f\u007f\ufffd]/.test(value) ? undefined : value;
}

/** Read exactly one saved credential. Unlike spawn-env lookup, storage failures
 * are reported so an explicit balance check cannot claim a locked key is absent. */
export function getProviderKey(envVar: string): string | undefined {
  if (!PROVIDER_KEY_SLOTS.has(envVar)) throw new Error("The provider key slot is invalid");
  const encoded = readStore()[envVar];
  if (encoded === undefined) return undefined;
  try {
    if (inKeychain(encoded)) {
      const value = keychainValue(osKeychain(), encoded, envVar);
      if (!value) throw new Error("unavailable");
      return value;
    }
    if (!encryptionAvailable()) throw new Error("unavailable");
    const value = openRow(encoded);
    if (value === undefined) throw new Error("unavailable");
    return value;
  } catch {
    throw new Error(SAVED_KEY_CLOSED);
  }
}

/** The value behind a row that names a keychain. Undefined when it is another one, does not open, or has no such item. */
function keychainValue(keychain: OsKeychain | undefined, row: string, name: string): string | undefined {
  if (keychain?.marker !== row || keyringClosed) return undefined;
  try {
    return keychain!.get(keychainService(), name);
  } catch {
    keyringClosed = row === LINUX_KEYRING_MARKER;
    return undefined;
  }
}

/** The saved keys that do not open now, by name. Asked for when the person looks at them. */
export function lockedProviderKeys(): readonly string[] {
  keyringClosed = false;
  const opened = decryptProviderKeys();
  return listProviderKeys().filter((name) => !opened[name]);
}

/** Decrypted key map for spawn-env injection. Skips undecryptable rows. */
export function decryptProviderKeys(): Record<string, string> {
  const out: Record<string, string> = {};
  const store = providerRows();
  // On a brand-new profile there is nothing to decrypt. Avoid touching any
  // OS keychain in that case, because doing so can display SecurityAgent
  // before Core has even spawned.
  if (Object.keys(store).length === 0) return out;

  let canDecryptSafeStorage: boolean | undefined;
  const keychain = osKeychain();
  for (const [name, encoded] of Object.entries(store)) {
    if (inKeychain(encoded)) {
      // Locked, denied, or removed Keychain item: fail closed for this row.
      const value = keychainValue(keychain, encoded, name);
      if (value !== undefined && value.length > 0) out[name] = value;
      continue;
    }

    if (canDecryptSafeStorage === undefined) {
      canDecryptSafeStorage = encryptionAvailable();
    }
    if (!canDecryptSafeStorage) continue;
    try {
      const value = openRow(encoded);
      if (value !== undefined) out[name] = value;
    } catch {
      // Key from another machine/user profile — ignore.
    }
  }
  return out;
}
