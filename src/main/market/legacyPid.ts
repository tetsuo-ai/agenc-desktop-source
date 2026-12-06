import { readFileSync } from "node:fs";

/** The pinned wallet retires an empty legacy file, even if it is still open.
 * Only a live PID blocks startup, including Desktop's PID since the wallet runs separately. */
export function legacyPidBlocksStart(file: string): boolean {
  let contents: string;
  try { contents = readFileSync(file, "utf8"); }
  catch { return false; }
  const pid = Number(contents.trim());
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
