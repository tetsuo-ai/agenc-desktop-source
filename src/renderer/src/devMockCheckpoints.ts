/**
 * Checkpoints in the browser preview (?timeline=1): every turn sent in the
 * preview gets a pretend checkpoint, and a restore lists a few files. Nothing
 * here touches a folder.
 */
import type { CheckpointApi, CheckpointFile, CheckpointList } from "../../shared/checkpoints.js";

const turns = new Map<string, number>();
let undo: CheckpointList["undo"] = null;
const FILES: readonly CheckpointFile[] = [
  { path: "src/auth/login.ts", change: "restore" },
  { path: "src/auth/redirect.test.ts", change: "remove" },
  { path: "docs/auth.md", change: "add" },
];

/** The preview's prompt calls this for each message it takes. */
export function noteMockTurn(clientMessageId: string): void {
  if (!turns.has(clientMessageId)) turns.set(clientMessageId, Date.now());
  undo = null;
}

export function createMockCheckpoints(): CheckpointApi {
  return {
    checkpointList: async () => ({ points: [...turns].map(([turn, at]) => ({ turn, at })), undo }),
    checkpointPreview: async () => ({ ok: true, files: FILES, skipped: [], conversation: true }),
    checkpointRestore: async (sessionId, turn) => {
      undo = { turn, at: Date.now(), conversation: true };
      return { ok: true, files: FILES, conversation: "rewound", sessionId };
    },
    checkpointUndo: async (sessionId) => {
      undo = null;
      return { ok: true, files: FILES, conversation: "rewound", sessionId };
    },
  };
}
