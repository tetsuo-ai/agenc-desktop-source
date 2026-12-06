/**
 * Rollback (behind AGENC_DESKTOP_TIMELINE=1): a turn's restore puts the
 * project's files back as they were before the turn and takes the
 * conversation back to that point, for Core and outside agents alike.
 *
 * Order: the files first (the checkpoint service records the current state
 * as the undo point before it writes), then the conversation. If the
 * conversation cannot go back, the files are put back as they were, so a
 * restore is whole or not at all. A new message makes the restore final.
 */
import { checkpointEvents } from "./checkpointEvents";
import type { IpcEvent } from "../shared/types";
import type { CheckpointConflict, CheckpointFile, CheckpointList, CheckpointPreview, CheckpointRestoreResult } from "../shared/checkpoints";
import { checkpointErrorMessage, type CheckpointService } from "./checkpoints";

export interface RollbackConversation {
  /** The chat's folder, or null when the chat is unknown. */
  cwd(sessionId: string): string | null;
  /** A turn runs (or waits on the person) in this chat. */
  busy(sessionId: string): boolean;
  /** Can the conversation go back (and be put back) here, and how. */
  kind(sessionId: string): "core" | "outside";
  rewind(sessionId: string, turn: string): Promise<{ ok: boolean; conversation?: "rewound" | "seeded"; message?: string }>;
  /** Puts the conversation back as it was before the last rollback; absent: it cannot. */
  undo?(sessionId: string): Promise<{ ok: boolean; message?: string }>;
  canUndo?(sessionId: string): boolean;
  dropUndo?(sessionId: string): void;
}

export interface RollbackService {
  /** Before a turn: record the checkpoint (bounded wait) and make an earlier restore final. */
  beforeTurn(sessionId: string, turn: string): Promise<void>;
  /**
   * Starts the turn's checkpoint and admits the turn at once. `recorded` settles when the
   * checkpoint is taken (or given up): the turn may prepare meanwhile, but must not reach the
   * agent before it, so nothing the turn does can change the folder first.
   */
  submit<T>(sessionId: string, turn: string, admit: (recorded: Promise<void>) => Promise<T>): Promise<T>;
  observe(event: IpcEvent): Promise<void>;
  list(sessionId: string): Promise<CheckpointList>;
  preview(sessionId: string, turn: string): Promise<CheckpointPreview>;
  restore(sessionId: string, turn: string, selected?: readonly CheckpointConflict[]): Promise<CheckpointRestoreResult>;
  undo(sessionId: string): Promise<CheckpointRestoreResult>;
}

/** Core lists every method it answers, internal ones included, in `initialize`'s `daemon.methods`. */
export function coreAdvertisesMethod(capabilities: unknown, method: string): boolean {
  if (capabilities === null || typeof capabilities !== "object") return false;
  const methods = (capabilities as Record<string, unknown>)["daemon.methods"];
  return methods !== null && typeof methods === "object" && !Array.isArray(methods) && (methods as Record<string, unknown>)[method] === true;
}

const TURN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

export function createRollbackService(options: {
  readonly checkpoints: CheckpointService;
  readonly conversation: RollbackConversation;
  /** How long a turn waits for its checkpoint before it goes ahead without one. */
  readonly recordTimeoutMs?: number;
  readonly log?: (line: string) => void;
}): RollbackService {
  const { checkpoints, conversation } = options;
  const saving = new Map<string, Promise<void>>();
  const events = checkpointEvents((chat, turn, edits) => {
    const done = checkpoints.recordEdits(chat, turn, edits).catch(() => undefined);
    saving.set(chat, done);
    void done.then(() => { if (saving.get(chat) === done) saving.delete(chat); });
    return done;
  });
  const failed = (sessionId: string, message: string, files: readonly CheckpointFile[] = []): CheckpointRestoreResult =>
    ({ ok: false, message, files, conversation: "none", sessionId });
  const valid = (sessionId: unknown, turn?: unknown): sessionId is string =>
    typeof sessionId === "string" && TURN_ID.test(sessionId) && (turn === undefined || (typeof turn === "string" && TURN_ID.test(turn)));

  /** An undo is the end of it: no redo is offered. */
  const settle = async (sessionId: string) => {
    await checkpoints.dropUndo(sessionId).catch(() => undefined);
    conversation.dropUndo?.(sessionId);
  };
  const pending = new Set<string>();
  async function exclusive<T>(sessionId: string, action: () => Promise<T>): Promise<T> {
    if (pending.has(sessionId)) throw new Error("Wait for the current chat action to finish.");
    pending.add(sessionId);
    try { return await action(); } finally { pending.delete(sessionId); }
  }
  async function restore(sessionId: string, turn: string, selected?: readonly CheckpointConflict[]): Promise<CheckpointRestoreResult> {
    if (!valid(sessionId, turn)) return failed(String(sessionId), "That turn is not valid.");
    if (conversation.busy(sessionId)) return failed(sessionId, "Stop the running turn first.");
    let files: readonly CheckpointFile[];
    try {
      await saving.get(sessionId);
      files = (await checkpoints.restore(sessionId, turn, selected)).files;
    } catch (error) {
      return failed(sessionId, checkpointErrorMessage(error));
    }
    let rewound: Awaited<ReturnType<RollbackConversation["rewind"]>>;
    try {
      rewound = await conversation.rewind(sessionId, turn);
    } catch (error) {
      rewound = { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    if (!rewound.ok) {
      // Whole or not at all: the files go back as they were.
      try { await checkpoints.undo(sessionId); }
      catch (error) { return failed(sessionId, `The chat could not go back. ${checkpointErrorMessage(error)}`); }
      await checkpoints.dropUndo(sessionId).catch(() => undefined);
      return failed(sessionId, rewound.message ?? "The conversation could not go back.");
    }
    return { ok: true, files, conversation: rewound.conversation ?? "rewound", sessionId };
  }

  async function undo(sessionId: string): Promise<CheckpointRestoreResult> {
    if (!valid(sessionId)) return failed(String(sessionId), "That chat is not valid.");
    if (conversation.busy(sessionId)) return failed(sessionId, "Stop the running turn first.");
    let files: readonly CheckpointFile[];
    try {
      files = (await checkpoints.undo(sessionId, conversation.canUndo?.(sessionId) === true)).files;
    } catch (error) {
      return failed(sessionId, checkpointErrorMessage(error));
    }
    if (conversation.canUndo?.(sessionId) === true && conversation.undo !== undefined) {
      const back = await conversation.undo(sessionId).catch((error: unknown) => ({ ok: false, message: String(error) }));
      if (!back.ok) {
        await checkpoints.undo(sessionId).catch(() => undefined);
        return failed(sessionId, back.message ?? "The conversation could not be put back.");
      }
      await settle(sessionId);
      return { ok: true, files, conversation: "rewound", sessionId };
    }
    await settle(sessionId);
    return { ok: true, files, conversation: "none", sessionId };
  }
  return {
    observe: events.observe,
    async beforeTurn(sessionId, turn) {
      if (!valid(sessionId, turn)) return;
      const cwd = conversation.cwd(sessionId);
      // A message sent during a turn is refused or queued; the folder is mid-turn, not before one.
      if (cwd === null || conversation.busy(sessionId)) return;
      if (await checkpoints.undoPoint(sessionId).catch(() => null)) await checkpoints.dropUndo(sessionId).catch(() => undefined);
      conversation.dropUndo?.(sessionId);
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), options.recordTimeoutMs ?? 15_000); });
      const result = await Promise.race([checkpoints.record(sessionId, turn, cwd), late]);
      clearTimeout(timer);
      if (result === "late") options.log?.(`checkpoint: the turn went ahead without one (${sessionId})`);
      else if (!result.ok) options.log?.(`checkpoint: none for this turn: ${result.message}`);
      else events.begin(sessionId, turn);
    },
    async list(sessionId) {
      if (!valid(sessionId)) return { points: [], undo: null };
      const points = (await checkpoints.points(sessionId).catch(() => [])).map(point => ({ turn: point.turn, at: point.at }));
      const undo = await checkpoints.undoPoint(sessionId).catch(() => null);
      return {
        points,
        undo: undo === null ? null : { ...undo, conversation: conversation.canUndo?.(sessionId) === true },
      };
    },
    async preview(sessionId, turn) {
      if (!valid(sessionId, turn)) return { ok: false, files: [], skipped: [], conversation: false, message: "That turn is not valid." };
      try {
        await saving.get(sessionId);
        const result = await checkpoints.preview(sessionId, turn);
        return { ok: true, ...result, conversation: true, undoConversation: conversation.kind(sessionId) === "outside" };
      } catch (error) {
        return { ok: false, files: [], skipped: [], conversation: false, message: checkpointErrorMessage(error) };
      }
    },
    restore: (sessionId, turn, selected) => exclusive(sessionId, () => restore(sessionId, turn, selected))
      .catch((error: Error) => failed(sessionId, error.message)),
    undo: sessionId => exclusive(sessionId, () => undo(sessionId)).catch((error: Error) => failed(sessionId, error.message)),
    submit(sessionId, turn, admit) {
      if (pending.has(sessionId)) return Promise.reject(new Error("Wait for the current chat action to finish."));
      pending.add(sessionId);
      // beforeTurn reads the chat's folder and busy state before its first await, so before
      // the admission below makes the chat busy. The chat stays exclusive until both the
      // checkpoint and the admission settled, as when one followed the other.
      const recorded = this.beforeTurn(sessionId, turn).catch(() => undefined);
      let admission: ReturnType<typeof admit>;
      try { admission = admit(recorded); } catch (error) { admission = Promise.reject(error); }
      void Promise.allSettled([recorded, admission]).then(() => pending.delete(sessionId));
      return admission;
    },
  };
}
