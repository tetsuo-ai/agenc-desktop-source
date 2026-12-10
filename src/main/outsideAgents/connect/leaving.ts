/**
 * "Desktop is quitting for an update." A Market bridge an outside agent started runs from the app's own binary, so it
 * would hold the update's bundle swap for as long as that agent keeps it open. Desktop leaves this owner-only file
 * just before it quits for an update; an idle bridge sees it (once Desktop is gone, within 150 s) and exits. The next Desktop
 * removes the file when it publishes its socket.
 */
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The folder name market-connect, as marketConnections.ts names it. A test holds the two equal. */
const CONNECT_DIR = "market-connect";

export const LEAVING_FILE = "leaving.json";

export function announceLeaving(userDataPath: string, pid = process.pid, now = Date.now()): void {
  const dir = join(userDataPath, CONNECT_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, LEAVING_FILE);
  const temp = `${file}.${pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ version: 1, pid, at: now })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

export function clearLeaving(dir: string): void {
  rmSync(join(dir, LEAVING_FILE), { force: true });
}
