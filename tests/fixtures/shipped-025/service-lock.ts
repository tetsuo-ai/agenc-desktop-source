// Frozen from agenc-protocol dcab4e2d, packages/agenc-wallet/src/store.ts.
// The only substitution is the local Error constructor for WalletError.
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Folders this process already has open (a pid check cannot see those). */
const heldHere = new Set<string>();

/** Take the one-service-per-folder lock. Returns the release function. */
export function acquireServiceLock(directory: string): () => void {
  const file = path.join(directory, "service.lock");
  if (heldHere.has(file)) {
    throw new Error(
      "The wallet is already open in another program on this computer.",
    );
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(file, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      let released = false;
      heldHere.add(file);
      return () => {
        if (released) return;
        released = true;
        heldHere.delete(file);
        try {
          unlinkSync(file);
        } catch {
          // Already removed.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let owner = Number.NaN;
      try {
        owner = Number(readFileSync(file, "utf8").trim());
      } catch {
        // Unreadable lock: treat as stale below.
      }
      if (Number.isSafeInteger(owner) && owner > 0 && owner !== process.pid && processIsAlive(owner)) {
        throw new Error(
          "The wallet is already open in another program on this computer.",
        );
      }
      try {
        unlinkSync(file);
      } catch {
        // Lost a race with another starter; the retry settles it.
      }
    }
  }
  throw new Error("The wallet is already open in another program on this computer.");
}
