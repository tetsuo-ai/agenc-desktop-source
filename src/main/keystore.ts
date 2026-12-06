/**
 * Provider API keys entered in the app. Electron safeStorage remains the
 * primary backend. On macOS, some unsigned/local bundles report safeStorage
 * unavailable even though the login Keychain itself works; those profiles
 * use a generic-password item instead. No provider secret is ever plaintext
 * in the metadata file, a process argument, a log, or an error message.
 * Decrypted values are injected only into provider-aware daemon and model
 * commands; plugin, MCP, marketplace, git, and gh commands never receive them.
 */

import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { app, safeStorage } from "electron";
import { macosKeychain } from "./macosKeychain.js";

const ENV_VAR_NAME = /^[A-Z][A-Z0-9_]*$/;
const MACOS_KEYCHAIN_MARKER = "macos-keychain:v1";
const MACOS_KEYCHAIN_SERVICE_PREFIX = "ai.tetsuo.agenc.desktop.provider-keys";

function storePath(): string {
  return join(app.getPath("userData"), "provider-keys.json");
}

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
    renameSync(temporaryPath, path);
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

function macosKeychainService(): string {
  return macosKeychainServiceForUserData(app.getPath("userData"));
}

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function unavailable(): never {
  throw new Error(
    "Secure OS key storage is unavailable. The key cannot be stored safely.",
  );
}

function writeStoreOrThrow(store: Record<string, string>): void {
  try {
    writeStore(store);
  } catch {
    throw new Error("Secure provider-key metadata could not be saved");
  }
}

/** Transactionally replace one generic-password value plus its local marker. */
function setMacosKeychainValue(
  store: Record<string, string>,
  name: string,
  secret: string,
): void {
  const service = macosKeychainService();
  const previous = macosKeychain.get(service, name);
  macosKeychain.set(service, name, secret);
  try {
    writeStore({ ...store, [name]: MACOS_KEYCHAIN_MARKER });
  } catch {
    try {
      if (previous === undefined) macosKeychain.delete(service, name);
      else macosKeychain.set(service, name, previous);
    } catch {
      // Keep the original failure generic; neither error may expose a secret.
    }
    throw new Error("Secure provider-key metadata could not be saved");
  }
}

/** Env-var names with a stored key (never the values). */
export function listProviderKeys(): readonly string[] {
  return Object.keys(readStore()).sort();
}

// Keychain edits can take effect before the encrypted manifest is replaced.
function changeProviderKey(action: () => void): void {
  const epoch = storePath() + ".epoch";
  mkdirSync(dirname(epoch),{recursive:true,mode:0o700});
  writeFileSync(epoch,"changing",{mode:0o600,flush:true});
  try { action(); } finally { writeFileSync(epoch,randomUUID(),{mode:0o600,flush:true}); }
}
export function setProviderKey(envVar: string, value: string): void {
  changeProviderKey(()=>saveProviderKey(envVar,value));
}
function saveProviderKey(envVar: string, value: string): void {
  const name = envVar.trim();
  if (!ENV_VAR_NAME.test(name)) {
    throw new Error("The provider key slot is invalid");
  }
  const secret = value.trim();
  if (secret.length === 0) {
    throw new Error("The key is empty");
  }

  const store = readStore();
  const fallbackAllowed = macosKeychainFallbackAllowed();
  // Once a row lives in Keychain, updates stay there. This avoids duplicating
  // a credential merely because safeStorage becomes available on a later run.
  if (store[name] === MACOS_KEYCHAIN_MARKER) {
    if (!fallbackAllowed) unavailable();
    setMacosKeychainValue(store, name, secret);
    return;
  }

  if (encryptionAvailable()) {
    try {
      const encrypted = safeStorage.encryptString(secret).toString("base64");
      writeStoreOrThrow({ ...store, [name]: encrypted });
      return;
    } catch {
      // A positive availability probe is not a guarantee: a locked or
      // unavailable login keychain can still make the actual operation fail.
      if (!fallbackAllowed) unavailable();
    }
  } else if (!fallbackAllowed) {
    unavailable();
  }

  setMacosKeychainValue(store, name, secret);
}

export function deleteProviderKey(envVar: string): void {
  changeProviderKey(()=>removeProviderKey(envVar));
}
function removeProviderKey(envVar: string): void {
  const name = envVar.trim();
  if (!ENV_VAR_NAME.test(name)) return;
  const store = readStore();
  if (store[name] === undefined) return;
  const next = { ...store };
  delete next[name];

  if (store[name] !== MACOS_KEYCHAIN_MARKER) {
    writeStoreOrThrow(next);
    return;
  }
  if (!macosKeychainFallbackAllowed()) {
    throw new Error(
      "Secure OS key storage is unavailable. The key cannot be deleted safely.",
    );
  }

  const service = macosKeychainService();
  const previous = macosKeychain.get(service, name);
  if (previous !== undefined) macosKeychain.delete(service, name);
  try {
    writeStore(next);
  } catch {
    try {
      if (previous !== undefined) macosKeychain.set(service, name, previous);
    } catch {
      // Best-effort rollback; the manifest still contains the old marker.
    }
    throw new Error("Secure provider-key metadata could not be saved");
  }
}

/** Read exactly one saved credential. Unlike spawn-env lookup, storage failures
 * are reported so an explicit balance check cannot claim a locked key is absent. */
export function getProviderKey(envVar: string): string | undefined {
  if (!ENV_VAR_NAME.test(envVar)) throw new Error("The provider key slot is invalid");
  const encoded = readStore()[envVar];
  if (encoded === undefined) return undefined;
  try {
    if (encoded === MACOS_KEYCHAIN_MARKER) {
      if (!macosKeychainFallbackAllowed()) throw new Error("unavailable");
      const value = macosKeychain.get(macosKeychainService(), envVar);
      if (!value) throw new Error("unavailable");
      return value;
    }
    if (!encryptionAvailable()) throw new Error("unavailable");
    const value = safeStorage.decryptString(Buffer.from(encoded, "base64"));
    if (!value) throw new Error("unavailable");
    return value;
  } catch {
    throw new Error("The saved provider key could not be read from secure storage");
  }
}

/** Decrypted key map for spawn-env injection. Skips undecryptable rows. */
export function decryptProviderKeys(): Record<string, string> {
  const out: Record<string, string> = {};
  const store = readStore();
  // On a brand-new profile there is nothing to decrypt. Avoid touching any
  // OS keychain in that case, because doing so can display SecurityAgent
  // before Core has even spawned.
  if (Object.keys(store).length === 0) return out;

  let canDecryptSafeStorage: boolean | undefined;
  const fallbackAllowed = macosKeychainFallbackAllowed();
  const service = fallbackAllowed ? macosKeychainService() : undefined;
  for (const [name, encoded] of Object.entries(store)) {
    if (encoded === MACOS_KEYCHAIN_MARKER) {
      if (service === undefined) continue;
      try {
        const value = macosKeychain.get(service, name);
        if (value !== undefined && value.length > 0) out[name] = value;
      } catch {
        // Locked, denied, or removed Keychain item — fail closed for this row.
      }
      continue;
    }

    if (canDecryptSafeStorage === undefined) {
      canDecryptSafeStorage = encryptionAvailable();
    }
    if (!canDecryptSafeStorage) continue;
    try {
      out[name] = safeStorage.decryptString(Buffer.from(encoded, "base64"));
    } catch {
      // Key from another machine/user profile — ignore.
    }
  }
  return out;
}
