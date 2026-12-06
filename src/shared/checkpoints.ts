/**
 * Checkpoints and rollback (behind AGENC_DESKTOP_TIMELINE=1).
 *
 * Before each turn Desktop records the chat's project folder. A turn's restore
 * puts the files back as they were before that turn and takes the
 * conversation back to that point. A restore first records the current state,
 * so it can be undone.
 */

/** What a restore does to one file. */
export type CheckpointFileChange = "restore" | "remove" | "add";

export interface CheckpointFile {
  /** Path inside the project, with forward slashes. */
  readonly path: string;
  /** "add": the file comes back; "restore": its content goes back; "remove": the turn made it, it goes. */
  readonly change: CheckpointFileChange;
}

/** The exact working version the person saw when choosing a file. */
export interface CheckpointConflict extends CheckpointFile { readonly version: string }

/** One checkpoint the renderer may offer, keyed by the turn's message id. */
export interface CheckpointPoint {
  /** The turn's clientMessageId. */
  readonly turn: string;
  readonly at: number;
}

export interface CheckpointList {
  readonly points: readonly CheckpointPoint[];
  /** The last restore of this chat, while it can be undone. */
  readonly undo: { readonly turn: string; readonly at: number; readonly conversation: boolean } | null;
}

export interface CheckpointPreview {
  readonly ok: boolean;
  readonly files: readonly CheckpointFile[];
  readonly conflicts?: readonly CheckpointConflict[];
  readonly undoConversation?: boolean;
  /** Files too large to keep, left as they are. */
  readonly skipped: readonly string[];
  /** The conversation goes back too (false: files only, the reason is in `message`). */
  readonly conversation: boolean;
  readonly message?: string;
}

export interface CheckpointRestoreResult {
  readonly ok: boolean;
  readonly message?: string;
  /** Files changed on disk. */
  readonly files: readonly CheckpointFile[];
  /** How the conversation went back: the engine's own way, a new agent session seeded with the transcript, or not at all. */
  readonly conversation: "rewound" | "seeded" | "none";
  /** The chat to show afterwards (the same id unless a new chat was made). */
  readonly sessionId: string;
}

/** The renderer's side (preload), registered only with the timeline switch on. */
export interface CheckpointApi {
  readonly checkpointList: (sessionId: string) => Promise<CheckpointList>;
  readonly checkpointPreview: (sessionId: string, turn: string) => Promise<CheckpointPreview>;
  readonly checkpointRestore: (sessionId: string, turn: string, selected?: readonly CheckpointConflict[]) => Promise<CheckpointRestoreResult>;
  readonly checkpointUndo: (sessionId: string) => Promise<CheckpointRestoreResult>;
}
