import { renameSync } from "node:fs";
import { rename } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";

function retry(error: unknown, attempt: number, platform: NodeJS.Platform) {
  if (platform !== "win32" || attempt === 3 ||
      !["EBUSY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  return 10 << attempt;
}

export async function replaceFile(from: string, to: string, platform = process.platform): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) { await pause(retry(error, attempt, platform)); }
  }
}

/** A Windows reader can briefly deny delete sharing. Keep both names intact
 * until rename succeeds. Bound the wait even on the synchronous quit path. */
export function replaceFileSync(from: string, to: string, move = renameSync, platform = process.platform): void {
  for (let attempt = 0; ; attempt++) {
    try { return move(from, to); }
    catch (error) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retry(error, attempt, platform));
    }
  }
}
