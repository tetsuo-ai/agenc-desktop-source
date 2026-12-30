/** One background part per account. The kernel gives the lock back however the process that held it ended. */
import type { DatabaseSync } from "node:sqlite";

/** Two that ask in the same moment stand in each other's way, and neither gets it. So whoever finds it taken asks again a few times. */
const TRIES = 8, PAUSE_MS = 80;

export function tryLock(file: string): (() => void) | null {
  // Asked for at run time: bundlers and test runners do not know this module by name yet.
  const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite") as { DatabaseSync: typeof DatabaseSync };
  const db = new Database(file, { timeout: 0 });
  try {
    db.exec("PRAGMA journal_mode = DELETE; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS held (at INTEGER); COMMIT;");
  } catch (error) {
    db.close();
    if (/locked|busy/i.test((error as Error).message)) return null;
    throw error;
  }
  return () => db.close();
}

/** Null when another process holds it. */
export function takeLock(file: string): (() => void) | null {
  for (let tries = 1; ; tries++) {
    const unlock = tryLock(file);
    if (unlock || tries === TRIES) return unlock;
    // Not the same pause for both. Nothing else goes on in this process yet.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE_MS * Math.random());
  }
}
