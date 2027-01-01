/**
 * Where paid jobs run. Kept apart from the rest of the wallet's wiring so the
 * session list can ask about it without loading anything else.
 */

import { join, sep, win32 } from "node:path";

/** The folder that holds one room per earning agent. */
export function marketJobRoomsDir(userDataPath: string): string {
  return join(userDataPath, "market-jobs");
}

/**
 * Where a job's agent is told it works: an empty throwaway folder whose name
 * says nothing about the person (their home folder's name is their user
 * name, and a stranger's job can ask the agent where it is). The job's files
 * are not here: they are on the disk of the job's virtual computer.
 */
export const JOB_PROJECT_PREFIX = "/tmp/agenc-market-job-";

/** True for a folder a paid job runs in. Its runs are the wallet's work, not chats. */
export function isMarketJobRoom(folder: string, userDataPath: string, platform = process.platform): boolean {
  if (platform === "win32") {
    const rooms = win32.join(userDataPath, "market-jobs");
    const rel = win32.relative(win32.toNamespacedPath(rooms), win32.toNamespacedPath(folder));
    if (!win32.isAbsolute(rel) && rel !== ".." && !rel.startsWith("..\\")) return true;
  }
  const rooms = marketJobRoomsDir(userDataPath);
  return (
    folder === rooms ||
    folder.startsWith(`${rooms}${sep}`) ||
    folder.startsWith(JOB_PROJECT_PREFIX) ||
    // macOS reports /tmp by its real name.
    folder.startsWith(`/private${JOB_PROJECT_PREFIX}`)
  );
}
