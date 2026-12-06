/** Presentational contracts from timeline1/DESIGN.md section 3.1.
 * Keep structural compatibility with the phase 2 turn model.
 */
export interface ChangesPart {
  readonly id: string;
  readonly files: readonly {
    readonly path: string;
    readonly added: number;
    readonly removed: number;
    readonly op: string;
    readonly stepIds?: readonly string[];
    /** A binary file: its zero line counts do not mean it is unchanged. */
    readonly binary?: boolean;
    /** A write over a file whose earlier content was never seen: no line counts are known. */
    readonly linesUnknown?: true;
  }[];
  readonly diff?: string;
  readonly sectionSteps?: readonly string[];
  readonly from: "tools" | "checkpoint";
  /** A snapshot that could not compare the folder: unavailable, not "no changes". */
  readonly skipped?: boolean;
  /** Core's note on what a snapshot leaves out. */
  readonly note?: string;
  /** Core kept a diff the card can ask for, file by file. */
  readonly diffAvailable?: boolean;
  /** Core cut the diff at its size cap. */
  readonly diffTruncated?: boolean;
}
export interface MediaPart {
  readonly id: string;
  readonly paths: readonly string[];
  readonly origin: "made" | "opened" | "attached";
}
export interface PlanPart {
  readonly id: string;
  readonly steps: readonly { readonly text: string; readonly state: "pending" | "running" | "done" }[];
}
export interface ReasoningPart {
  readonly id: string;
  readonly preview: string;
  readonly text?: string;
}
export interface StepPart {
  readonly id: string;
  readonly kind: "command" | "read" | "edit" | "write" | "search" | "fetch" | "agent" | "market" | "other";
  readonly tool: string;
  readonly title: string;
  readonly target?: string;
  readonly state: "running" | "done" | "failed" | "denied";
  readonly output?: string;
  readonly outputDropped?: boolean;
  readonly startedAt?: number;
  readonly durationMs?: number;
  readonly media?: readonly string[];
}
export interface TurnUsage {
  readonly input?: number;
  readonly output?: number;
  readonly cached?: number;
  readonly reasoning?: number;
  readonly costUsd?: number;
  readonly planCall?: boolean;
  readonly mark: "reported" | "estimated" | "missing";
}
export type TurnEnd = import("../../../../shared/chatTurn.js").TurnEnd;
