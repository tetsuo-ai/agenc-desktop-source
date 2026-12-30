import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { secureStorage } from "../secureStorage.js";

export const allowAgents = "Let agents use Messages.\n";
const direct = "Show my internet address to the chat server.\n";

// Only one exact value in a private file records the native confirmation.
// This preference also applies before a profile exists.
function readChoice(path: string, accepts: (bytes: Buffer, mode: number) => boolean) {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.uid !== process.getuid?.() || file.nlink !== 1 ||
          file.mode & 0o077 || file.size < 1 || file.size > 4096) return false;
      const bytes = Buffer.alloc(file.size + 1);
      return readSync(fd,bytes) === file.size && accepts(bytes.subarray(0,file.size), file.mode);
    } finally { closeSync(fd); }
  } catch { return false; }
}

export function confirmed(path: string, choice: string) {
  return readChoice(path, bytes => bytes.equals(Buffer.from(choice)));
}

function syncDirectory(path: string) {
  const dir = openSync(dirname(path),"r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

// Absence is off. Do not depend on allocating another file to withdraw
// consent. If removal fails, replace the choice or clear its private file.
function clearChoice(path: string, off: string) {
  try { unlinkSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    try { return saveChoice(path, off); }
    catch {
      const fd = openSync(path, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const file = fstatSync(fd);
        if (!file.isFile() || file.uid !== process.getuid?.() || file.nlink !== 1) throw error;
        ftruncateSync(fd, 0);
        fsyncSync(fd);
      } finally { closeSync(fd); }
      return;
    }
  }
  syncDirectory(path);
}

export function clearAgentChoice(path: string) {
  clearChoice(path, "Keep agents out of Messages.\n");
}

export function saveChoice(path: string, choice: string | Buffer) {
  const temp = path+"."+randomBytes(12).toString("hex");
  try {
    writeFileSync(temp, choice, {mode:0o600,flag:"wx",flush:true});
    renameSync(temp,path);
    syncDirectory(path);
  } catch (e) {
    try { unlinkSync(temp); } catch { /* Already renamed or never created. */ }
    throw e;
  }
}

// An absent file means Hide. Do not touch the keychain until the file
// exists and has passed the same ownership and size checks as a choice.
export function readHidden(path: string) {
  try { if (lstatSync(path+".hidden", {throwIfNoEntry:false})) return true; }
  catch { return true; }
  return !readChoice(path, (bytes,mode) => (mode & 0o7777) === 0o600 && !bytes.equals(Buffer.from(direct)) &&
    secureStorage.isEncryptionAvailable() && secureStorage.decryptString(bytes) === direct);
}

function forgetDirect(path: string) {
  try { clearChoice(path, ""); }
  catch (error) {
    // A locked consent file may survive all three attempts. Any marker,
    // even an incomplete one, requires another native confirmation.
    writeFileSync(path+".hidden", "", {mode:0o600,flag:"wx",flush:true});
    syncDirectory(path);
    throw error;
  }
}

export function saveHidden(path: string, hidden: boolean) {
  // Revocation must also work with the keyring locked or the disk full.
  if (hidden) return forgetDirect(path);
  try {
    if (!secureStorage.isEncryptionAvailable()) throw Error("Unlock your keychain.");
    const sealed = secureStorage.encryptString(direct);
    if (!sealed.length || sealed.length > 4096 || sealed.equals(Buffer.from(direct))) throw Error("Cannot save this choice.");
    saveChoice(path,sealed);
    if (lstatSync(path+".hidden", {throwIfNoEntry:false})) {
      unlinkSync(path+".hidden");
      syncDirectory(path);
    }
    if (readHidden(path)) throw Error("Cannot confirm this choice.");
  } catch (e) {
    // rename may already have published a direct choice before fsync failed.
    forgetDirect(path);
    throw e;
  }
}
