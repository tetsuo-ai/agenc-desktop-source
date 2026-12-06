import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { DaemonBridge } from "./daemon.js";
import type { OutsideSessionRoute } from "./ipc.js";
import type { RollbackConversation, RollbackService } from "./rollback.js";
import type { TrustedConnectionsSender } from "./trustedSender.js";

export const ROLLBACK_CHANNELS = [
  "agenc:checkpointList", "agenc:checkpointPreview", "agenc:checkpointRestore", "agenc:checkpointUndo",
] as const;

/** Core chats through the daemon bridge, outside agents through their chat host. */
export function rollbackConversation(bridge: DaemonBridge, outside: OutsideSessionRoute | null): RollbackConversation {
  const isOutside = (sessionId: string) => outside?.owns(sessionId) === true;
  return {
    cwd: sessionId => isOutside(sessionId)
      ? outside!.cwdOf?.(sessionId) ?? null
      : bridge.snapshot.sessions.find(session => session.sessionId === sessionId)?.cwd ?? null,
    busy: sessionId => isOutside(sessionId)
      ? outside!.busy?.(sessionId) === true
      : bridge.snapshot.activeTurns.some(turn => turn.sessionId === sessionId),
    kind: sessionId => isOutside(sessionId) ? "outside" : "core",
    rewind: async (sessionId, turn) => {
      if (isOutside(sessionId)) {
        if (outside!.rewind === undefined) return { ok: false, message: "This chat cannot be taken back." };
        return outside!.rewind(sessionId, turn);
      }
      const result = await bridge.rewindConversation(sessionId, turn);
      return { ...result, conversation: "rewound" as const };
    },
    // Core has no way to put a rewound conversation back: an undo there restores the files only.
    undo: async sessionId => isOutside(sessionId) && outside!.undoRewind !== undefined
      ? outside!.undoRewind(sessionId) : { ok: false, message: "This conversation cannot be put back." },
    canUndo: sessionId => isOutside(sessionId) && outside!.canUndo?.(sessionId) === true,
    dropUndo: sessionId => { if (isOutside(sessionId)) outside!.dropUndo?.(sessionId); },
  };
}

/** Restores change the person's files: the native window's main frame only. */
export function registerRollbackIpc(service: RollbackService, trusted: TrustedConnectionsSender): void {
  const authorize = (event: IpcMainInvokeEvent): void => {
    if (!trusted(event) || event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
      throw new Error("Checkpoints are only available in AgenC Desktop.");
    }
  };
  ipcMain.handle("agenc:checkpointList", (event, sessionId: unknown) => { authorize(event); return service.list(String(sessionId)); });
  ipcMain.handle("agenc:checkpointPreview", (event, sessionId: unknown, turn: unknown) => {
    authorize(event); return service.preview(String(sessionId), String(turn));
  });
  ipcMain.handle("agenc:checkpointRestore", (event, sessionId: unknown, turn: unknown, selected: unknown) => {
    authorize(event);
    if (selected !== undefined && (!Array.isArray(selected) || selected.length > 2000 ||
      selected.some(file => !file || typeof file.path !== "string" || typeof file.version !== "string"))) {
      throw new Error("Invalid file selection.");
    }
    return service.restore(String(sessionId), String(turn), selected);
  });
  ipcMain.handle("agenc:checkpointUndo", (event, sessionId: unknown) => { authorize(event); return service.undo(String(sessionId)); });
}
