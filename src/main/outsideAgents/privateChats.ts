/**
 * A chat with one of the person's own agents and no project works in a folder Desktop makes for that chat:
 * `<userData>-chats/<chat id>`, new, empty and private (0700). It sits beside Desktop's own folder, never inside it,
 * because every outside agent is walled off from userData (confinement.ts), like delegation's `<userData>-jobs/`
 * worktrees. The wall around such a chat is the one every chat gets; the folder is its project.
 */
import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import type { SessionInfo } from "../../shared/types.js";

/** Where the folders go: a sibling of Desktop's own folder ("AgenC" -> "AgenC-chats"). */
export function privateChatsRoot(userDataPath: string): string {
  return join(dirname(userDataPath), `${basename(userDataPath)}-chats`);
}

const CHAT_FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const COULD_NOT_MAKE = "Desktop could not make a private folder for this chat.";

/** A folder only `uid` reaches: a real folder (no link), its own, 0700. */
function ownPrivateFolder(path: string, uid: number): void {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== uid) throw new Error(COULD_NOT_MAKE);
  if ((info.mode & 0o777) !== 0o700) chmodSync(path, 0o700);
}

/**
 * Makes the chat's folder and returns it. It is always new: a folder already there under that name is refused, so a
 * chat never starts in what another chat left. `check` may refuse the made folder (the wall's own rules); it is then
 * removed again, and the person reads Desktop's own sentence, since they chose no folder.
 */
export function makePrivateChatFolder(root: string, chat: string, options: {
  readonly uid?: number;
  readonly check?: (folder: string) => void;
} = {}): string {
  if (!CHAT_FOLDER_NAME.test(chat)) throw new Error(COULD_NOT_MAKE);
  const uid = options.uid ?? process.getuid?.() ?? 0;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  ownPrivateFolder(root, uid);
  const folder = join(root, chat);
  try {
    mkdirSync(folder, { mode: 0o700 });
  } catch {
    throw new Error(COULD_NOT_MAKE);
  }
  try {
    ownPrivateFolder(folder, uid);
    options.check?.(folder);
  } catch {
    rmSync(folder, { recursive: true, force: true });
    throw new Error(COULD_NOT_MAKE);
  }
  return folder;
}

/**
 * Tells whether a chat's folder is one of these: right inside the root. Path arithmetic on every session list; the
 * root is also matched as the kernel sees it (read once it exists), since Core may report a resolved path.
 */
export function privateChatFolders(root: string, realpath: (path: string) => string = realpathSync): (cwd: string | undefined) => boolean {
  const written = resolve(root);
  let real: string | null = null;
  return cwd => {
    if (typeof cwd !== "string" || cwd.length === 0) return false;
    const folder = resolve(cwd);
    if (!CHAT_FOLDER_NAME.test(basename(folder))) return false;
    const parent = dirname(folder);
    if (parent === written) return true;
    // Only a folder whose parent has the root's name can be the root reached through a link.
    if (basename(parent) !== basename(written)) return false;
    if (real === null) {
      try { real = realpath(written); } catch { return false; }
    }
    return parent === real;
  };
}

/** The session list with each chat that works in one of these folders marked, Core's and the outside agents' alike. */
export function markPrivateChatFolders(sessions: readonly SessionInfo[], holds: (cwd: string | undefined) => boolean): SessionInfo[] {
  return sessions.map(session => holds(session.cwd) ? { ...session, privateFolder: true as const } : session);
}
