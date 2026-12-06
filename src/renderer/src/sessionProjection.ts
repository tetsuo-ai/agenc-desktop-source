/**
 * Pure per-session state machine and transcript projection.
 *
 * The daemon transcript is the canonical base. Locally submitted messages and
 * live turn events live in a separate ordered overlay until a versioned
 * snapshot proves that they have been committed. This separation is what makes
 * an asynchronous transcript load safe while a turn is being submitted or
 * streamed.
 */

import type {
  ActiveTurnInfo,
  ApprovalDeniedStage,
  DisplayAttachment,
  PromptAdmission,
  TranscriptSnapshot,
  TranscriptTurnFailure,
  TurnResultInfo,
  UiTurnEvent,
} from "../../shared/types.js";
import { DAEMON_STOPPED_TURN_NOTICE } from "../../shared/types.js";
import { keptWorkFor, type KeptTurnWork } from "../../shared/coreTurnWork.js";
import type { TurnMark } from "./turnMarks.js";
import type { CompactionMark } from "./compactionMarks.js";
import { textPreviewStart } from "../../shared/textPreview.js";
import { earlierRow, earlierRowsFrom } from "./earlierRows.js";

export interface ToolItem {
  readonly kind: "tool";
  readonly id: string;
  readonly requestId: string;
  readonly toolName: string;
  readonly input?: unknown;
  readonly state: "running" | "done";
  /**
   * The runtime answered this call. `state: "done"` does not mean that: a turn
   * that stops or fails marks every call still running as done, with no result
   * at all, so anything that treats a call's arguments as fact has to read this
   * instead.
   */
  readonly settled?: boolean;
  /**
   * The runtime answered this call without an error, at least once.
   *
   * Once the runtime has accepted this invocation, later presentation changes
   * cannot take that acceptance back.
   */
  readonly acceptedAnswer?: boolean;
  /**
   * The turn that made this call. Anything deciding whether a call still
   * belongs to the work in flight needs this: terminal rows are not a
   * reliable boundary, since a repeated transport error appends none.
   */
  readonly turnId?: string;
  /**
   * The operation that made this call. A turn is not named until the daemon
   * says so, and a call can be made and answered before that, so the operation
   * is the identity that is there from the first event of a prompt.
   */
  readonly operationId?: string;
  readonly exitCode?: number;
  /** Bounded text the tool returned, for the activity rows. */
  readonly output?: string;
  readonly pictures?: readonly string[];
  readonly displayAttachments?: readonly DisplayAttachment[];
  readonly completionEventId?: string;
  readonly isError?: boolean;
  /**
   * The user denied this call on its permission card, so it never ran. The
   * transcript states the decision; it is not an error.
   */
  readonly approvalDenied?: boolean;
  /** `sandbox_escalation`: the denied call had already run once in the sandbox. */
  readonly approvalDeniedStage?: ApprovalDeniedStage;
  /** What the call does, in words, for its "You denied" line (an outside agent's step; its tool name is an id). */
  readonly actionName?: string;
  /** Live telemetry for a spawned agent (status, tool uses, tokens). */
  readonly agent?: {
    /** The spawned agent's own session, which its approval requests name. */
    readonly threadId?: string;
    readonly status?: string;
    readonly toolUses?: number;
    readonly tokens?: number;
    readonly nickname?: string;
    readonly roleName?: string;
    readonly prompt?: string;
    readonly provider?: string;
    readonly model?: string;
    readonly terminalReason?: string;
    readonly result?: string;
    readonly consentOutcome?: "consent_denied" | "consent_unavailable";
    /** Event-sourced lane clock: first status seen / terminal status seen. */
    readonly startedAt?: number;
    readonly finishedAt?: number;
  };
}

/** Where a finished Goal's change is, for the chat's Apply button. */
export interface GoalApplyTarget {
  readonly runId: string;
  /** The project folder the Goal was sent from. */
  readonly cwd: string;
  /** The delivered commit Core named, when it named one. */
  readonly commit: string | null;
}

export type TranscriptItem =
  | {
      readonly kind: "user";
      readonly imageAttachments?: readonly string[];
      readonly textAttachments?: readonly string[];
      readonly id: string;
      readonly text: string;
      readonly delivery?: "committed" | "submitting" | "failed";
      readonly operationId?: string;
      readonly clientMessageId?: string;
      readonly failure?: string;
    }
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly text: string;
      readonly messageId?: string;
      readonly turnId?: string;
      /** A finished Goal's closing message: the change it can apply. */
      readonly goalApply?: GoalApplyTarget;
    }
  | ToolItem
  | { readonly kind: "media"; readonly origin?: "made" | "opened"; readonly id: string; readonly paths: readonly string[] }
  | { readonly kind: "status"; readonly id: string; readonly text: string }
  | {
      readonly kind: "error";
      readonly id: string;
      readonly text: string;
      /** The work this failure ended, where the event named it. */
      readonly turnId?: string;
      readonly operationId?: string;
      /** Core's structured abort reason, where a turn_aborted event gave one. */
      readonly abortReason?: TranscriptTurnFailure["abortReason"];
      /** The live connection ended before Core's durable abort reason was available. */
      readonly transportInterrupted?: true;
      readonly continued?: boolean;
      /** Core's turn_failed code of a reopened failure (the chat look). */
      readonly failureCode?: string;
    }
  | {
      readonly kind: "turn-result";
      readonly id: string;
      readonly ok: boolean;
      readonly text: string;
      /** The work this marker ends, where the event named it. */
      readonly turnId?: string;
      readonly operationId?: string;
      /** Presentation only: a canonical error already explains this same turn. */
      readonly failureDetailShown?: boolean;
      /** Structured terminal reason; older persisted markers may omit it. */
      readonly stopReason?: TurnResultInfo["stopReason"];
      readonly usage?: TurnResultInfo["usage"];
      readonly durationMs?: number;
      readonly timeline?: TurnMark["timeline"];
    };

export function isTurnInterruption(item: TranscriptItem): boolean {
  return item.kind === "error" && (item.abortReason !== undefined || item.transportInterrupted === true);
}

export type TurnPhase =
  | "idle"
  | "submitting"
  | "streaming"
  | "awaiting_user"
  | "stopping"
  | "completed";

export interface TurnOutcome {
  readonly operationId?: string;
  readonly turnId?: string;
  readonly outcome: "completed" | "stopped" | "failed";
  readonly message?: string;
  readonly finishedAt: number;
}

export interface SessionTurnState {
  readonly phase: TurnPhase;
  readonly operationId?: string;
  readonly clientMessageId?: string;
  readonly turnId?: string;
  readonly startedAt?: number;
  readonly permissionRequestIds: readonly string[];
  readonly elicitationRequestIds: readonly string[];
  readonly lastOutcome?: TurnOutcome;
}

type OverlayLayer = "optimistic" | "ephemeral" | "live-committed";

interface ProjectedItem {
  readonly item: TranscriptItem;
  readonly layer: "canonical" | OverlayLayer;
  readonly eventId?: string;
  /** Durable event id, or a live turn/connection/position until hydration pairs it. */
  readonly interruptionKey?: string;
  /** This durable abort has already absorbed one live interruption notice. */
  readonly interruptionClaimed?: boolean;
  /** A live notice without Core's event id pairs with an abort of its turn after this one. */
  readonly interruptionAfterSequence?: number;
  readonly sequence?: number;
  /** Display-only message beginning; sequence remains the latest durable identity. */
  readonly messageStartSequence?: number;
  readonly messageId?: string;
  /** Canonical text is only an artifact fallback, not the complete message. */
  readonly textPreview?: true;
  /** Durable sequence of the completion that settled this tool row. */
  readonly completionSequence?: number;
  /** A call from disk that is receiving live events after Core resumed its turn. */
  readonly resumedCall?: true;
  readonly streamId?: string;
  readonly turnId?: string;
  readonly clientMessageId?: string;
  readonly operationId?: string;
  readonly runId?: string;
  readonly historyEpoch?: string;
  /** Local terminal rows render after this durable cursor without claiming it. */
  readonly orderAfterSequence?: number;
  /** Completed-turn authority used only until a snapshot proves this row. */
  readonly terminalFallback?: boolean;
  /** Monotonic local overlay version, used to preserve events racing hydrate. */
  readonly overlayVersion?: number;
}

/** An answer, and what it says about the call it belongs to. */
interface ToolAnswer {
  readonly requestId: string;
  readonly output?: string;
  readonly isError?: boolean;
  readonly turnId?: string;
  readonly operationId?: string;
  /** Where the answer sits in the durable order, when it says. */
  readonly sequence?: number;
}

export interface LiveEventEnvelope {
  readonly event: UiTurnEvent;
  readonly operationId?: string;
  readonly clientMessageId?: string;
  readonly turnId?: string;
}

interface HydrationState {
  readonly status: "unloaded" | "loading" | "ready" | "failed";
  readonly requestId?: string;
  readonly startedOverlayVersion?: number;
  readonly startedTurnStateVersion?: number;
  /** Events are displayed immediately but retained here until rebase. */
  readonly buffered: readonly BufferedLiveEvent[];
}

interface BufferedLiveEvent {
  readonly envelope: LiveEventEnvelope;
  readonly receivedAt: number;
  /** True when an old run/epoch prevented this event from being projected. */
  readonly needsReplay: boolean;
  /** A reset without durable identity needs one request started after it. */
  readonly observedDuringRequestId?: string;
  /** Bounds automatic stale-snapshot follow-up to one per buffered edge. */
  readonly staleSnapshotCount?: number;
}

export interface ResyncReason {
  readonly code:
    | "event_conflict"
    | "cursor_conflict"
    | "gap"
    | "history_reset"
    | "snapshot_conflict";
  readonly message: string;
}

/**
 * The chat look (AGENC_DESKTOP_TIMELINE=1): what the chat showed before Core
 * compacted it. A compaction resets Core's transcript to a new epoch that
 * holds only the summary's continuation, so the resync that follows draws only
 * what Core now holds. These rows stay drawn above it, as they were, ending
 * with the compaction line. They are display rows: nothing live is matched
 * against them, and the model's context is Core's business.
 */
export interface EarlierRows {
  /** The epoch these rows lead into. A snapshot of another epoch means Core's history moved on without them. */
  readonly epoch: string;
  readonly items: readonly TranscriptItem[];
  /**
   * The epoch's first rows restate messages the compaction kept, which these
   * rows already show ("replacement:" ids): they are drawn once, here. Not
   * after a rewind: what Core restates then is the epoch's own conversation.
   */
  readonly hideRestated: boolean;
  /** Read back from Desktop's own store when the chat was opened again. */
  readonly stored?: true;
}

export interface SessionProjection {
  readonly canonical: readonly ProjectedItem[];
  readonly overlay: readonly ProjectedItem[];
  /** The chat look: the rows earlier compactions took out of Core's transcript. */
  readonly earlier?: EarlierRows;
  /** A compaction seen live: the rows shown before it, kept until the snapshot of its new epoch arrives. */
  readonly retiring?: readonly TranscriptItem[];
  /**
   * A rewind seen live. Core can rewind only within its current history,
   * which begins after the latest compaction line: the earlier rows stay.
   */
  readonly carryEarlier?: true;
  /** Live daemon state; intentionally separate from the permission chip. */
  readonly planModeActive: boolean;
  /** Canonical runtime-settings sequence that supplied `planModeActive`. */
  readonly planModeSequence?: number;
  readonly hydration: HydrationState;
  /** The loaded transcript's schema. Only 2 carries message ids. */
  readonly transcriptSchemaVersion?: TranscriptSnapshot["schemaVersion"];
  readonly snapshotTruncated?: boolean;
  /** The loaded transcript said Core cannot reopen this chat (TranscriptSnapshot.notContinuable). */
  readonly notContinuable?: boolean;
  /**
   * The chat look: the last open failed because Core closed this chat for
   * good (a damaged compaction summary, agenc-core #3613). The chat takes no
   * message and offers no Try again. The next open's outcome replaces it.
   */
  readonly closedByCore?: true;
  readonly turn: SessionTurnState;
  /** Accepted daemon turn-state transitions, including those racing a snapshot. */
  readonly turnStateVersion: number;
  /** A prior connection's logical turn may resume under a new daemon operation. */
  readonly connectionGeneration: number;
  readonly resumableTurn?: { readonly turnId: string; readonly generation: number };
  readonly runId?: string;
  readonly historyEpoch?: string;
  readonly snapshotCursor?: number;
  readonly appliedCursor?: number;
  readonly eventFingerprints: Readonly<Record<string, string>>;
  readonly sequenceEventIds: Readonly<Record<number, string>>;
  readonly overlayVersion: number;
  /** Changes when a stale snapshot earns one automatic follow-up request. */
  readonly resyncVersion: number;
  /** String overlap repair is deliberately confined to legacy text events. */
  readonly legacyTurnText: string;
  readonly needsResync?: ResyncReason;
  /** Why the last model phase threw, in the provider's own words. Set when
   *  the daemon reports one; cleared when a new user message is sent, so it
   *  only ever describes the turn on screen. */
  readonly streamFailure?: string;
}

export type SessionProjectionAction =
  | {
      readonly type: "submit_requested";
      readonly operationId: string;
      readonly clientMessageId: string;
      readonly itemId: string;
      readonly content: string;
      readonly submittedAt: number;
      readonly retryItemId?: string;
      readonly imageAttachments?: readonly string[];
      readonly textAttachments?: readonly string[];
    }
  | {
      readonly type: "admission_received";
      readonly admission: PromptAdmission;
      readonly receivedAt: number;
    }
  | {
      readonly type: "admission_failed";
      readonly operationId: string;
      readonly message: string;
      readonly failedAt: number;
    }
  | { readonly type: "turn_state"; readonly activeTurn: ActiveTurnInfo | null }
  | { readonly type: "stop_requested"; readonly operationId: string }
  | { readonly type: "stop_rejected"; readonly operationId: string }
  | { readonly type: "hydrate_started"; readonly requestId: string }
  | {
      readonly type: "hydrate_succeeded";
      readonly requestId: string;
      readonly snapshot: TranscriptSnapshot;
      /** Timing recalled from the local ledger; see turnMarks.ts. */
      readonly marks?: readonly TurnMark[];
      /** The chat look: where Core compacted by itself, recalled from compactionMarks.ts. */
      readonly compactions?: readonly CompactionMark[];
    }
  | { readonly type: "hydrate_failed"; readonly requestId: string; readonly message: string; readonly closed?: true }
  | { readonly type: "connection_invalidated" }
  | {
      readonly type: "live_event";
      readonly envelope: LiveEventEnvelope;
      readonly receivedAt: number;
      /** The chat look: a compaction keeps what the chat showed before it (EarlierRows). */
      readonly keepEarlier?: boolean;
    }
  | {
      readonly type: "turn_result";
      readonly result: TurnResultInfo;
      readonly operationId?: string;
      readonly turnId?: string;
      readonly receivedAt: number;
    }
  | {
      readonly type: "turn_error";
      readonly message: string;
      readonly retryable?: boolean;
      readonly operationId?: string;
      readonly clientMessageId?: string;
      readonly turnId?: string;
      readonly eventId?: string;
      readonly receivedAt: number;
    }
  | ({ readonly type: "permission_requested"; readonly pendingId: string } & TurnIdentity)
  | ({ readonly type: "permission_resolved"; readonly pendingId: string } & TurnIdentity)
  | ({ readonly type: "elicitation_requested"; readonly pendingId: string } & TurnIdentity)
  | ({ readonly type: "elicitation_resolved"; readonly pendingId: string } & TurnIdentity)
  | { readonly type: "append_local"; readonly items: readonly TranscriptItem[] };

const IDLE_TURN: SessionTurnState = {
  phase: "idle",
  permissionRequestIds: [],
  elicitationRequestIds: [],
};

export const HISTORY_UNAVAILABLE_ID = "history-unavailable";

/**
 * Marks the local status item that reports a compaction. Nothing in a snapshot
 * ever carries it, and the reset it describes is exactly what makes the next
 * snapshot arrive, so it has to be retained by name when the overlay is
 * reconciled — otherwise the notice dies in the refresh it triggered and
 * compaction stays as silent as it was (#178).
 */
const COMPACTION_NOTICE_PREFIX = "compaction-";

function isCompactionNotice(item: TranscriptItem): boolean {
  return item.kind === "status" && item.id.startsWith(COMPACTION_NOTICE_PREFIX);
}

/** The line a compaction left in the chat ("Context compacted..."), not a rollback's ("The full history is back"). */
export function isCompactionLine(item: TranscriptItem): boolean {
  return isCompactionNotice(item) && item.kind === "status" && item.text === compactionNoticeText("partial_compact");
}

/**
 * The chat look: the line of an automatic compaction (Core's
 * `context_compacted`), in the manual line's style. The turns around it stay
 * as they are. It is not a compaction line for Compact's rule
 * (compactCanHelp): the turn it happened in still holds what a Compact can
 * shrink.
 */
const AUTO_COMPACTION_PREFIX = `${COMPACTION_NOTICE_PREFIX}auto-`;
export const AUTO_COMPACTION_TEXT =
  "Context compacted automatically. The conversation grew too long, so the daemon summarized older messages; the agent continues from that summary.";

export function isAutoCompactionLine(item: TranscriptItem): boolean {
  return item.kind === "status" && item.id.startsWith(AUTO_COMPACTION_PREFIX);
}

function autoCompactionId(eventId: string | undefined, sequence: number | undefined, local: number): string {
  return `${AUTO_COMPACTION_PREFIX}${eventId ?? (sequence !== undefined ? `sequence-${sequence}` : `local-${local}`)}`;
}

/**
 * Where an automatic compaction's line goes. Core compacts before a model
 * call and reports it only after that call's output, so when the turn's newest
 * row is the reply Core wrote then, the line goes just before that reply.
 * When the call ran tools, the line stays at Core's report, after them.
 */
function autoCompactionPlace(
  state: SessionProjection,
  turnId: string | undefined,
  sequence: number | undefined,
): { readonly orderAfterSequence: number } | { readonly sequence: number } | Record<string, never> {
  if (turnId !== undefined) {
    const newest = [...orderedPlacements(state.canonical, "canonical"), ...orderedPlacements(state.overlay, "overlay")]
      .filter((placement) => placement.entry.turnId === turnId && placement.entry.item.kind !== "turn-result")
      .sort(comparePlacement)
      .at(-1);
    const start = newest?.entry.item.kind === "assistant" ? presentationSequence(newest.entry) : undefined;
    if (start !== undefined && start > 0 && (sequence === undefined || start < sequence)) return { orderAfterSequence: start - 1 };
  }
  return sequence !== undefined ? { sequence } : {};
}

/** The chat look: what the app keeps of an automatic compaction's line, for a chat opened again (compactionMarks.ts). */
export function autoCompactionMark(projection: SessionProjection, event: UiTurnEvent): CompactionMark | undefined {
  if (event.type !== "context_compacted" || event.sequence === undefined) return undefined;
  const id = autoCompactionId(event.eventId, event.sequence, 0);
  const line = projection.overlay.find((entry) => entry.item.id === id);
  const historyEpoch = event.historyEpoch ?? projection.historyEpoch;
  if (line === undefined || historyEpoch === undefined) return undefined;
  return {
    sequence: event.sequence,
    historyEpoch,
    ...(event.eventId !== undefined ? { eventId: event.eventId } : {}),
    ...(line.orderAfterSequence !== undefined ? { after: line.orderAfterSequence } : {}),
  };
}

interface TurnIdentity {
  readonly operationId?: string;
  readonly clientMessageId?: string;
  readonly turnId?: string;
}

/** Browser-free factory used both by the renderer and reducer tests. */
export function createSessionProjection(
  overrides: Partial<SessionProjection> = {},
): SessionProjection {
  return {
    canonical: [],
    overlay: [],
    planModeActive: false,
    hydration: { status: "unloaded", buffered: [] },
    turn: IDLE_TURN,
    turnStateVersion: 0,
    connectionGeneration: 0,
    eventFingerprints: {},
    sequenceEventIds: {},
    overlayVersion: 0,
    resyncVersion: 0,
    legacyTurnText: "",
    ...overrides,
  };
}

export function isTurnBusy(turn: SessionTurnState): boolean {
  return (
    turn.phase === "submitting" ||
    turn.phase === "streaming" ||
    turn.phase === "awaiting_user" ||
    turn.phase === "stopping"
  );
}

export function materializeTranscript(
  projection: SessionProjection,
): readonly TranscriptItem[] {
  const earlier = projection.earlier;
  if (earlier === undefined) return currentRows(projection);
  const current = currentRows(withoutRestated(projection));
  const taken = new Set(current.map((item) => item.id));
  // Item ids are React keys. A message sent again after the compaction (a
  // failed send keeps its row's id) must not share one with its earlier self.
  return [
    ...earlier.items.map((item) => taken.has(item.id) ? { ...item, id: `${item.id}${EARLIER_ID_SUFFIX}` } : item),
    ...current,
  ];
}

/** Core's id for a message its new epoch restates from the history it replaced. */
const REPLACEMENT_MESSAGE_PREFIX = "replacement:";
const EARLIER_ID_SUFFIX = "~earlier";

/**
 * Core restates the messages a compaction kept as its new epoch's first rows
 * ("replacement:" ids). While the earlier rows show them where they were, the
 * restatement is not drawn, and a later compaction does not keep it twice.
 */
function withoutRestated(projection: SessionProjection): SessionProjection {
  return projection.earlier?.hideRestated === true
    ? { ...projection, canonical: projection.canonical.filter((entry) => !entry.messageId?.startsWith(REPLACEMENT_MESSAGE_PREFIX)) }
    : projection;
}

/**
 * The rows a compaction takes out of Core's transcript: what the chat shows of
 * the current epoch, without what crosses the reset by itself (a message still
 * on its way, or one that failed to send: the overlay's own rows).
 */
function retiringRows(state: SessionProjection): readonly TranscriptItem[] {
  const rows = currentRows({ ...withoutRestated(state), overlay: state.overlay.filter((entry) => entry.layer !== "optimistic") })
    .filter((item) => item.id !== HISTORY_UNAVAILABLE_ID);
  // A turn Core failed live says why only in the timeline's memory, which a
  // chat opened again no longer has. The newest failed turn (the one Compact
  // was for) keeps Core's words on its end row, where its line reads them.
  const failure = state.streamFailure?.trim();
  let last = rows.length - 1;
  while (last >= 0 && rows[last]!.kind !== "turn-result") last -= 1;
  const end = last < 0 ? undefined : rows[last];
  if (failure === undefined || failure.length === 0 || end?.kind !== "turn-result" || end.ok ||
    end.stopReason !== "errored" || end.text !== "turn errored" ||
    rows.some((item) => item.kind === "error" && item.turnId !== undefined && item.turnId === end.turnId)) return rows;
  return rows.map((item, index) => index === last ? { ...end, text: failure } : item);
}

/** What the chat shows of Core's current epoch: the canonical rows and the live overlay. */
function currentRows(
  projection: SessionProjection,
): readonly TranscriptItem[] {
  const canonical = orderedPlacements(projection.canonical, "canonical");
  const overlay = orderedPlacements(projection.overlay, "overlay");
  const explainedFailures = new Set([...projection.canonical, ...projection.overlay]
    .filter((entry) => entry.item.kind === "error" && entry.turnId !== undefined)
    .map((entry) => entry.turnId));
  return [...closeTurnsLast([...canonical, ...overlay])]
    .sort(comparePlacement)
    .map(({ entry }) => entry.item.kind === "turn-result" && !entry.item.ok &&
      entry.item.text === "turn errored" && entry.turnId !== undefined && explainedFailures.has(entry.turnId)
      ? withEntryIdentity(entry, { ...entry.item, failureDetailShown: true })
      : withEntryIdentity(entry, entry.item));
}

/**
 * The work a row belongs to, taken from its placement when the row itself does
 * not carry it.
 *
 * A live event names its turn on the row, but a row rebuilt from a snapshot is
 * assembled from the snapshot's own fields, which land on the placement. Any
 * reader deciding whether a row belongs to the work in flight would otherwise
 * see identity appear and disappear depending on whether the transcript was
 * streamed or hydrated.
 */
function withEntryIdentity(entry: ProjectedItem, item: TranscriptItem): TranscriptItem {
  if (item.kind === "assistant") {
    const turnId = item.turnId ?? entry.turnId;
    return turnId === item.turnId ? item : { ...item, turnId };
  }
  if (item.kind !== "tool" && item.kind !== "error" && item.kind !== "turn-result") {
    return item;
  }
  const turnId = item.turnId ?? entry.turnId;
  const operationId = item.operationId ?? entry.operationId;
  if (turnId === item.turnId && operationId === item.operationId) return item;
  return {
    ...item,
    ...(turnId !== undefined ? { turnId } : {}),
    ...(operationId !== undefined ? { operationId } : {}),
  };
}

/**
 * A turn's closing line sorts after everything that turn produced.
 *
 * The marker is anchored where the durable cursor stood when the result
 * arrived, which is right only if nothing else of that turn is still on its
 * way. A turn that keeps writing after it reports — a verification pass, a
 * follow-up fix — persists those rows with higher sequences, and they sorted
 * below the marker: the timing line ended up stranded mid-conversation,
 * under whatever happened to be last at that instant, while the message that
 * actually ended the turn had nothing under it at all.
 *
 * Compare the full placement so unsequenced rows sharing an anchor also
 * precede the marker. Keep it immediately after the last row of its turn.
 */
function closeTurnsLast(
  placements: readonly ProjectedPlacement[],
): readonly ProjectedPlacement[] {
  const lastOfTurn = new Map<string, ProjectedPlacement>();
  for (const placement of placements) {
    const turnId = placement.entry.turnId;
    if (turnId === undefined || placement.entry.item.kind === "turn-result") {
      continue;
    }
    const seen = lastOfTurn.get(turnId);
    if (seen === undefined || comparePlacement(placement, seen) > 0) {
      lastOfTurn.set(turnId, placement);
    }
  }
  if (lastOfTurn.size === 0) return placements;
  return placements.map((placement) => {
    if (placement.entry.item.kind !== "turn-result") return placement;
    const turnId = placement.entry.turnId;
    if (turnId === undefined) return placement;
    const last = lastOfTurn.get(turnId);
    if (last === undefined) return placement;
    const anchored = last.anchor > placement.anchor
      ? { ...placement, anchor: last.anchor }
      : placement;
    return comparePlacement(last, anchored) < 0
      ? anchored
      : { ...placement, anchor: last.anchor, band: last.band, source: last.source, order: last.order + 0.5 };
  });
}

interface ProjectedPlacement {
  readonly entry: ProjectedItem;
  readonly anchor: number;
  /** Unsequenced rows stay before/after their nearest durable neighbor. */
  readonly band: 0 | 1 | 2;
  readonly source: "canonical" | "overlay";
  readonly order: number;
}

function presentationSequence(entry: ProjectedItem): number | undefined {
  return entry.item.kind === "assistant"
    ? entry.messageStartSequence ?? entry.sequence
    : entry.sequence;
}

function orderedPlacements(
  entries: readonly ProjectedItem[],
  source: ProjectedPlacement["source"],
): readonly ProjectedPlacement[] {
  return entries.map((entry, order) => {
    const sequence = presentationSequence(entry);
    if (sequence !== undefined) {
      return { entry, anchor: sequence, band: 1, source, order };
    }
    if (entry.orderAfterSequence !== undefined) {
      return {
        entry,
        anchor: entry.orderAfterSequence,
        band: 2,
        source,
        order,
      };
    }
    let previousSequence: number | undefined;
    for (let index = order - 1; index >= 0; index -= 1) {
      const previous = entries[index];
      if (previous !== undefined && presentationSequence(previous) !== undefined) {
        previousSequence = presentationSequence(previous);
        break;
      }
    }
    let nextSequence: number | undefined;
    for (let index = order + 1; index < entries.length; index += 1) {
      const next = entries[index];
      if (next !== undefined && presentationSequence(next) !== undefined) {
        nextSequence = presentationSequence(next);
        break;
      }
    }
    if (nextSequence !== undefined) {
      return { entry, anchor: nextSequence, band: 0, source, order };
    }
    if (previousSequence !== undefined) {
      return { entry, anchor: previousSequence, band: 2, source, order };
    }
    return {
      entry,
      anchor:
        source === "canonical"
          ? Number.NEGATIVE_INFINITY
          : Number.POSITIVE_INFINITY,
      band: 1,
      source,
      order,
    };
  });
}

function comparePlacement(
  left: ProjectedPlacement,
  right: ProjectedPlacement,
): number {
  if (left.anchor !== right.anchor) return left.anchor < right.anchor ? -1 : 1;
  if (left.band !== right.band) return left.band - right.band;
  if (left.source !== right.source) return left.source === "canonical" ? -1 : 1;
  return left.order - right.order;
}

export function reduceSessionProjection(
  state: SessionProjection,
  action: SessionProjectionAction,
): SessionProjection {
  switch (action.type) {
    case "submit_requested":
      return submitRequested(state, action);
    case "admission_received":
      return admissionReceived(state, action.admission, action.receivedAt);
    case "admission_failed":
      return rejectSubmission(
        state,
        action.operationId,
        action.message,
        action.failedAt,
      );
    case "turn_state": {
      const next = applyActiveTurn(state, action.activeTurn);
      return next.turn === state.turn
        ? next
        : { ...next, turnStateVersion: state.turnStateVersion + 1 };
    }
    case "stop_requested":
      return state.turn.operationId !== action.operationId || !isTurnBusy(state.turn)
        ? state
        : { ...state, turn: { ...state.turn, phase: "stopping" } };
    case "stop_rejected":
      return state.turn.operationId !== action.operationId || state.turn.phase !== "stopping"
        ? state
        : {
            ...state,
            turn: {
              ...state.turn,
              phase: hasBlockers(state.turn) ? "awaiting_user" : "streaming",
            },
          };
    case "hydrate_started":
      return {
        ...state,
        hydration: {
          status: "loading",
          requestId: action.requestId,
          startedOverlayVersion: state.overlayVersion,
          startedTurnStateVersion: state.turnStateVersion,
          buffered: state.hydration.buffered,
        },
      };
    case "hydrate_succeeded":
      return hydrateSucceeded(
        state,
        action.requestId,
        action.snapshot,
        action.marks ?? [],
        action.compactions ?? [],
      );
    case "hydrate_failed":
      return hydrateFailed(state, action.requestId, action.message, action.closed === true);
    case "connection_invalidated": {
      const generation = state.connectionGeneration + 1;
      const turnId = state.turn.turnId ?? state.turn.lastOutcome?.turnId;
      return {
        ...state,
        connectionGeneration: generation,
        ...(turnId !== undefined ? { resumableTurn: { turnId, generation } } : {}),
        turn: isTurnBusy(state.turn)
          ? terminalTurn(state.turn, {
              ...(state.turn.operationId !== undefined ? { operationId: state.turn.operationId } : {}),
              ...(turnId !== undefined ? { turnId } : {}),
              outcome: "stopped",
              finishedAt: Date.now(),
            })
          : state.turn,
        hydration: { status: "unloaded", buffered: state.hydration.buffered },
      };
    }
    case "live_event": {
      if (
        action.envelope.event.type === "history_reset" &&
        historyResetAlreadyCovered(state, action.envelope.event)
      ) return state;
      const next = applyLiveEnvelope(state, action);
      if (action.envelope.event.type !== "history_reset") return next;
      // A compaction (the chat look): what the chat shows now stays drawn
      // above the compaction line once the snapshot of the new epoch replaces
      // these rows. A rewind cuts only after that line, so rows kept before
      // stay. A clear is the person's fresh start: nothing is kept.
      const reason = action.envelope.event.reason;
      if (action.keepEarlier === true && compactionNoticeText(reason) !== null) {
        return { ...next, retiring: retiringRows(state) };
      }
      if (action.keepEarlier === true && reason === "rewind" && (next.earlier !== undefined || next.retiring !== undefined)) {
        return { ...next, carryEarlier: true };
      }
      if (next.retiring === undefined && next.carryEarlier === undefined) return next;
      const { retiring: _cut, carryEarlier: _carry, ...withoutPending } = next;
      return withoutPending;
    }
    case "turn_result":
      return applyTurnResult(state, action);
    case "turn_error":
      return applyTurnError(state, action);
    case "permission_requested":
      return updateBlocker(state, "permission", action.pendingId, true, action);
    case "permission_resolved":
      return updateBlocker(state, "permission", action.pendingId, false, action);
    case "elicitation_requested":
      return updateBlocker(state, "elicitation", action.pendingId, true, action);
    case "elicitation_resolved":
      return updateBlocker(state, "elicitation", action.pendingId, false, action);
    case "append_local": {
      // A loaded chat that holds nothing yet but its own start-anchored
      // local items (a new chat, a Goal's chat) has no cursor to order them
      // after. Anchor them at the start: a durable event that arrives later,
      // such as the events that come with attaching the chat, must not move
      // them after items written later (a Goal's message fell below its
      // closing line). A chat with any other row keeps the usual placement,
      // so legacy unsequenced turns stay above what is written after them.
      const empty = state.canonical.length === 0 &&
        state.overlay.every((entry) => entry.orderAfterSequence === 0);
      const anchor = empty && state.hydration.status === "ready" &&
        state.appliedCursor === undefined && state.snapshotCursor === undefined
        ? { orderAfterSequence: 0 }
        : {};
      let next = state;
      for (const item of action.items) {
        next = appendOverlay(next, { layer: "ephemeral", item, ...anchor });
      }
      return next;
    }
  }
}

function applyLiveEnvelope(
  state: SessionProjection,
  action: Extract<SessionProjectionAction, { type: "live_event" }>,
): SessionProjection {
  const needsReplay =
    action.envelope.event.type === "history_reset" ||
    liveHistoryConflicts(state, action.envelope.event);
  // A history reset retires what came before it, whether or not it names a
  // new run or epoch. An answer still looking for its call was part of
  // that, and the call it was waiting for is not coming back.
  const withBuffer =
    state.hydration.status === "loading" || needsReplay
      ? {
          ...state,
          hydration: {
            ...state.hydration,
            buffered: [
              ...state.hydration.buffered,
              {
                envelope: action.envelope,
                receivedAt: action.receivedAt,
                needsReplay,
                ...(state.hydration.status === "loading" &&
                state.hydration.requestId !== undefined
                  ? { observedDuringRequestId: state.hydration.requestId }
                  : {}),
              },
            ],
          },
        }
      : state;
  return applyLiveEvent(withBuffer, action.envelope, action.receivedAt);
}

function submitRequested(
  state: SessionProjection,
  action: Extract<SessionProjectionAction, { type: "submit_requested" }>,
): SessionProjection {
  if (isTurnBusy(state.turn)) return state;

  const nextVersion = state.overlayVersion + 1;
  const optimistic: ProjectedItem = {
    layer: "optimistic",
    item: {
      kind: "user",
      id: action.itemId,
      text: action.content,
      ...(action.imageAttachments?.length ? { imageAttachments: action.imageAttachments } : {}),
      ...(action.textAttachments?.length ? { textAttachments: action.textAttachments } : {}),
      delivery: "submitting",
      operationId: action.operationId,
      clientMessageId: action.clientMessageId,
    },
    operationId: action.operationId,
    clientMessageId: action.clientMessageId,
    ...((state.appliedCursor ?? state.snapshotCursor) !== undefined
      ? { orderAfterSequence: state.appliedCursor ?? state.snapshotCursor }
      : {}),
    overlayVersion: nextVersion,
  };

  const overlay =
    action.retryItemId === undefined
      ? [...state.overlay, optimistic]
      : state.overlay.some((entry) => entry.item.id === action.retryItemId)
        ? state.overlay.map((entry) =>
            entry.item.id === action.retryItemId ? optimistic : entry,
          )
        : [...state.overlay, optimistic];

  // A new prompt starts a new turn; last turn's failure no longer describes
  // anything on screen.
  const { streamFailure: _clearedFailure, ...carried } = state;

  return {
    ...carried,
    overlay,
    overlayVersion: nextVersion,
    legacyTurnText: "",
    turn: {
      phase: "submitting",
      operationId: action.operationId,
      clientMessageId: action.clientMessageId,
      startedAt: action.submittedAt,
      permissionRequestIds: [],
      elicitationRequestIds: [],
      ...(state.turn.lastOutcome !== undefined
        ? { lastOutcome: state.turn.lastOutcome }
        : {}),
    },
  };
}

function admissionReceived(
  state: SessionProjection,
  admission: PromptAdmission,
  receivedAt: number,
): SessionProjection {
  if (state.turn.operationId !== admission.operationId) return state;
  if (!admission.accepted) {
    return rejectSubmission(
      state,
      admission.operationId,
      admission.message,
      receivedAt,
    );
  }
  return state;
}

function rejectSubmission(
  state: SessionProjection,
  operationId: string,
  message: string,
  failedAt: number,
): SessionProjection {
  if (state.turn.operationId !== operationId) return state;
  return {
    ...state,
    overlay: state.overlay.map((entry) => {
      if (entry.layer !== "optimistic" || entry.item.kind !== "user") return entry;
      if (entry.item.operationId !== operationId) return entry;
      return {
        ...entry,
        item: {
          ...entry.item,
          delivery: "failed",
          failure: message,
        },
      };
    }),
    turn: terminalTurn(state.turn, {
      operationId,
      outcome: "failed",
      message,
      finishedAt: failedAt,
    }),
  };
}

function applyActiveTurn(
  state: SessionProjection,
  activeTurn: ActiveTurnInfo | null,
): SessionProjection {
  if (activeTurn === null) {
    return isTurnBusy(state.turn)
      ? { ...state, turn: terminalTurn(state.turn, state.turn.lastOutcome) }
      : state;
  }
  // A recovered daemon can start the same logical turn again after its
  // shutdown abort. Its operation is new even though its turn id is not.
  const resumedTurnId = activeTurn.operationId.startsWith("daemon-turn:")
    ? activeTurn.turnId
    : undefined;
  const resumedOnThisConnection = resumedTurnId !== undefined &&
    state.resumableTurn?.turnId === resumedTurnId &&
    state.resumableTurn.generation === state.connectionGeneration;
  const unresolvedInterruption = resumedTurnId === undefined ? undefined :
    [...state.canonical, ...state.overlay].reverse().find(entry =>
      entry.turnId === resumedTurnId && entry.item.kind === "error" && isTurnInterruption(entry.item) &&
      entry.item.continued !== true);
  const resumedInterruption = unresolvedInterruption !== undefined;
  if (
    !isTurnBusy(state.turn) &&
    state.turn.lastOutcome !== undefined &&
    !resumedOnThisConnection && !resumedInterruption &&
    (state.turn.lastOutcome.operationId === activeTurn.operationId ||
      (activeTurn.turnId !== undefined &&
        state.turn.lastOutcome.turnId === activeTurn.turnId))
  ) {
    return state;
  }
  // A late state notification for an older operation must not replace a
  // newer local submission.
  if (
    isTurnBusy(state.turn) &&
    state.turn.operationId !== undefined &&
    state.turn.operationId !== activeTurn.operationId
  ) {
    return state;
  }
  return {
    ...state,
    resumableTurn: undefined,
    ...(resumedInterruption ? {
      canonical: state.canonical.map(entry =>
        entry === unresolvedInterruption && entry.item.kind === "error"
          ? { ...entry, item: { ...entry.item, continued: true } }
          : entry),
      overlay: state.overlay.map(entry =>
        entry === unresolvedInterruption && entry.item.kind === "error"
          ? { ...entry, item: { ...entry.item, continued: true } }
          : entry),
    } : {}),
    turn: {
      phase: activeTurn.phase,
      operationId: activeTurn.operationId,
      clientMessageId: activeTurn.clientMessageId,
      ...(activeTurn.turnId !== undefined ? { turnId: activeTurn.turnId } : {}),
      startedAt: Date.parse(activeTurn.startedAt),
      permissionRequestIds: activeTurn.permissionRequestIds,
      elicitationRequestIds: activeTurn.elicitationRequestIds,
      ...(state.turn.lastOutcome !== undefined
        ? { lastOutcome: state.turn.lastOutcome }
        : {}),
    },
  };
}

/** Rebuild only the work Core omitted, using the same reducers that settled the live calls. */
function restoreWorkRows(
  works: readonly KeptTurnWork[], snapshot: TranscriptSnapshot, canonical: ProjectedItem[], overlay: ProjectedItem[],
): TurnMark[] {
  if (works.length === 0) return [];
  const markers: TurnMark[] = [];
  const liveCalls = new Map(overlay.flatMap((row, index) => row.item.kind === "tool"
    ? [[JSON.stringify([row.turnId, row.item.requestId]), index] as const] : []));
  const display = new Map(canonical.flatMap((row, index) => row.item.kind === "tool" && row.eventId ? [[row.eventId, index] as const] : []));
  const denialRows = new Map<string, number[]>();
  for (const denial of snapshot.approvalDenials ?? []) {
    const index = display.get(denial.eventId);
    if (index === undefined || !denial.turnId) continue;
    const key = JSON.stringify([denial.turnId, denial.callId ?? denial.toolName]);
    const rows = denialRows.get(key) ?? [];
    rows.push(index);
    denialRows.set(key, rows);
  }
  const pictures = new Set<string>();
  const statuses = new Set<string>();
  for (const { turnId, item, eventId } of [...canonical, ...overlay]) {
    if (item.kind === "media") {
      for (const path of item.paths) pictures.add(JSON.stringify([turnId, item.origin ?? "made", path]));
    } else if (item.kind === "status") statuses.add(JSON.stringify([turnId, eventId ?? item.text]));
  }
  for (const work of works) {
    const { turnId } = work;
    const messages = snapshot.entries.filter(entry => entry.turnId === turnId);
    const start = messages[0]?.sequence;
    const messageRows = new Map(canonical.flatMap((row, index) =>
      row.turnId === turnId && row.item.kind === "assistant" && row.messageId ? [[row.messageId, index] as const] : []));
    const seenCalls = new Set<string>();
    let replay = createSessionProjection({ appliedCursor: start });
    for (const { at, event } of work.events) {
      // Core can resume the same turn in a new journal. Old sequences have no position there.
      const { runId, historyEpoch, sequence, eventId, ...payload } = event;
      const sameJournal = (!runId || runId === snapshot.runId) && (!historyEpoch || historyEpoch === snapshot.historyEpoch);
      const placed = sameJournal && sequence !== undefined && sequence >= (start ?? 0) && sequence <= (snapshot.asOfSequence ?? Infinity);
      if (payload.type === "message_start") {
        const index = messageRows.get(payload.messageId);
        if (placed && index !== undefined) {
          const row = canonical[index]!;
          if (sequence < (row.messageStartSequence ?? row.sequence ?? 0)) canonical[index] = { ...row, messageStartSequence: sequence };
        }
        continue;
      }
      if (payload.type !== "tool_call" && payload.type !== "tool_result" && payload.type !== "media" &&
        payload.type !== "agent_status" && payload.type !== "status") continue;
      if (payload.type === "tool_call") {
        if (seenCalls.has(payload.requestId)) continue;
        seenCalls.add(payload.requestId);
      }
      if (payload.type === "status" && payload.text) {
        const probe = normalizeEcho(payload.text).slice(0, 80);
        if (messages.some(message => message.role === "assistant" && normalizeEcho(message.text).includes(probe))) continue;
      }
      const id = !sameJournal && eventId ? JSON.stringify([runId, historyEpoch, eventId]) : eventId;
      replay = applyLiveEvent(replay, { turnId, event: { ...payload, eventId: id, ...(placed ? { sequence } : {}) } }, at);
    }
    const active = snapshot.activeTurn?.turnId === turnId;
    const restoredCalls = new Set<string>();
    for (const row of (active ? replay : markOverlayToolsDone(replay)).overlay) {
      const item = row.item;
      if (item.kind === "tool") {
        if (restoredCalls.has(item.requestId)) continue;
        restoredCalls.add(item.requestId);
        const key = JSON.stringify([turnId, item.requestId]);
        const liveIndex = liveCalls.get(key);
        if (liveIndex !== undefined) {
          // Either half can arrive first while the renderer is reopening.
          const live = overlay[liveIndex]!;
          if (live.item.kind === "tool" && item.settled && !live.item.settled) {
            overlay[liveIndex] = { ...live, completionSequence: row.completionSequence,
              item: { ...live.item, ...item, id: live.item.id } };
          } else if (live.item.kind === "tool" && live.item.input === undefined && item.input !== undefined) {
            overlay[liveIndex] = { ...live, item: { ...item, ...live.item, input: item.input, toolName: item.toolName } };
          }
          continue;
        }
        const index = (item.completionEventId ? display.get(item.completionEventId) : undefined)
          ?? (item.approvalDenied ? denialRows.get(key)?.shift() ?? denialRows.get(JSON.stringify([turnId, item.toolName]))?.shift() : undefined);
        const durable = index === undefined ? undefined : canonical[index];
        if (index !== undefined && durable?.item.kind === "tool") {
          canonical[index] = { ...durable, turnId, item: { ...item, ...durable.item, turnId } };
        } else if (active) {
          liveCalls.set(key, overlay.length);
          overlay.push({ ...row, resumedCall: true, item: { ...item, id: `kept-${turnId}-${item.requestId}` } });
        } else {
          canonical.push({ ...row, layer: "canonical", item: { ...item, id: `kept-${turnId}-${item.requestId}` } });
        }
      } else if (item.kind === "media") {
        const paths = item.paths.filter(path => {
          const key = JSON.stringify([turnId, item.origin ?? "made", path]);
          if (pictures.has(key)) return false;
          pictures.add(key);
          return true;
        });
        if (paths.length) canonical.push({ ...row, layer: "canonical", item: { ...item, paths, id: `kept-${turnId}-${item.id}` } });
      } else if (item.kind === "status" && !statuses.has(JSON.stringify([turnId, row.eventId ?? item.text]))) {
        canonical.push({ ...row, layer: "canonical", item: { ...item, id: `kept-${turnId}-${item.id}` } });
      }
    }
    const sequence = messages.at(-1)?.sequence ?? replay.appliedCursor;
    if (sequence !== undefined) markers.push({ turnId, ok: work.stopReason === "completed", stopReason: work.stopReason,
      sequence, durationMs: Math.max(0, work.endedAt - work.startedAt) });
  }
  return markers;
}

/**
 * The calls of a turn whose calls Core's schema 3 row supplies, as this app
 * saw them, by call id: settled by the same reducers that settled them live,
 * with their whole input, what came back and a sub-agent's state. They make
 * no row of their own; Core's steps take what they hold (turnExtras.ts).
 */
export function keptCalls(work: KeptTurnWork): ReadonlyMap<string, ToolItem> {
  const seen = new Set<string>();
  let replay = createSessionProjection();
  for (const { at, event } of work.events) {
    if (event.type !== "tool_call" && event.type !== "tool_result" && event.type !== "agent_status") continue;
    if (event.type === "tool_call") {
      if (seen.has(event.requestId)) continue;
      seen.add(event.requestId);
    }
    // No position is needed, only an identity unique across the journals a resumed turn spans.
    const { runId, historyEpoch, sequence: _sequence, eventId, ...payload } = event;
    const id = eventId === undefined ? undefined : JSON.stringify([runId, historyEpoch, eventId]);
    replay = applyLiveEvent(replay, { turnId: work.turnId, event: { ...payload, ...(id !== undefined ? { eventId: id } : {}) } }, at);
  }
  const calls = new Map<string, ToolItem>();
  for (const { item } of markOverlayToolsDone(replay).overlay) {
    if (item.kind === "tool" && !calls.has(item.requestId)) calls.set(item.requestId, item);
  }
  return calls;
}

function hydrateSucceeded(
  state: SessionProjection,
  requestId: string,
  snapshot: TranscriptSnapshot,
  marks: readonly TurnMark[],
  compactions: readonly CompactionMark[] = [],
): SessionProjection {
  if (
    state.hydration.status !== "loading" ||
    state.hydration.requestId !== requestId
  ) {
    return state;
  }

  const identityReset =
    (state.historyEpoch !== undefined &&
      snapshot.historyEpoch !== undefined &&
      state.historyEpoch !== snapshot.historyEpoch) ||
    (state.runId !== undefined &&
      snapshot.runId !== undefined &&
      state.runId !== snapshot.runId);
  const previousMessagesById = new Map<string, Set<ProjectedItem>>();
  if (!identityReset) {
    for (const previous of [...state.canonical, ...state.overlay]) {
      const keys = [
        ...(previous.messageId === undefined ? [] : [`message:${previous.messageId}`]),
        ...(previous.eventId === undefined ? [] : [`event:${previous.eventId}`]),
        ...(previous.item.kind !== "user" || previous.clientMessageId === undefined
          ? [] : [`client:${previous.clientMessageId}`]),
      ];
      for (const key of keys) {
        const entries = previousMessagesById.get(key) ?? new Set<ProjectedItem>();
        entries.add(previous);
        previousMessagesById.set(key, entries);
      }
    }
  }
  const canonical: ProjectedItem[] = [];
  const ids = new Map<string, string>();
  let snapshotConflict: string | undefined;
  for (const entry of snapshot.entries) {
    const fingerprint = JSON.stringify([
      entry.role,
      entry.text,
      entry.commitEventId ?? entry.eventId ?? null,
    ]);
    const previous = ids.get(entry.id);
    if (previous !== undefined) {
      if (previous !== fingerprint) snapshotConflict = `Transcript id ${entry.id} changed payload.`;
      continue;
    }
    ids.set(entry.id, fingerprint);
    const projected: ProjectedItem = {
      layer: "canonical",
      item:
        entry.role === "user"
          ? {
              kind: "user",
              id: `message-${entry.id}`,
              text: entry.text,
              delivery: "committed",
              ...(entry.clientMessageId !== undefined
                ? { clientMessageId: entry.clientMessageId }
                : {}),
            }
          : {
              kind: "assistant",
              id: `message-${entry.id}`,
              text: entry.text,
              messageId: entry.id,
              ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
            },
      messageId: entry.id,
      ...(entry.textPreview === true ? { textPreview: true } : {}),
      ...((entry.commitEventId ?? entry.eventId) !== undefined
        ? { eventId: entry.commitEventId ?? entry.eventId }
        : {}),
      ...(entry.sequence !== undefined ? { sequence: entry.sequence } : {}),
      ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
      ...(entry.clientMessageId !== undefined
        ? { clientMessageId: entry.clientMessageId }
        : {}),
    };
    // A failed artifact read can arrive after the full text was seen. Keep the
    // snapshot's durable placement, but use that complete text. Only a row
    // with this exact message identity may supply it.
    const role = projected.item.kind === "user" ? "user" : "assistant";
    const sameMessage = [
      ...(previousMessagesById.get(`message:${entry.id}`) ?? []),
      ...(projected.eventId === undefined
        ? []
        : previousMessagesById.get(`event:${projected.eventId}`) ?? []),
      ...(role !== "user" || projected.clientMessageId === undefined
        ? []
        : previousMessagesById.get(`client:${projected.clientMessageId}`) ?? []),
    ].filter(previous => sameMessageIdentity(previous, projected, role));
    const completeTexts = new Set(sameMessage.flatMap(previous =>
      (previous.item.kind === "user" || previous.item.kind === "assistant") &&
      previous.textPreview !== true && previous.layer !== "ephemeral"
        ? [previous.item.text]
        : []));
    const completeText = entry.textPreview !== true
      ? undefined
      : completeTexts.size === 1
        ? completeTexts.values().next().value
        : completeTexts.size === 0
          ? terminalFallbackText(state.overlay, snapshot, entry)
          : undefined;
    let complete = projected;
    if (completeText !== undefined && (projected.item.kind === "user" || projected.item.kind === "assistant")) {
      const { textPreview: _textPreview, ...rest } = projected;
      complete = { ...rest, item: { ...projected.item, text: completeText } };
    }
    // Hydration replaces streamed rows with their committed identity. Keep
    // the same message's visual beginning, including on later refreshes,
    // but never carry placement across a reset or an ambiguous identity. A
    // streamed row still carries its last delta's event and sequence, not
    // the commit's, so placement looks the message up by key alone.
    const previousMatches = projected.item.kind !== "assistant"
      ? new Set<ProjectedItem>()
      : new Set([
          ...(previousMessagesById.get(`message:${entry.id}`) ?? []),
          ...(projected.eventId === undefined
            ? []
            : previousMessagesById.get(`event:${projected.eventId}`) ?? []),
        ]);
    const previousMessage = previousMatches.size === 1
      ? previousMatches.values().next().value
      : undefined;
    canonical.push(
      previousMessage !== undefined &&
      (projectedMessagePayloadMatches(complete, previousMessage) ||
        // A preview row and its complete text are one message.
        (previousMessage.textPreview === true &&
          sameMessageIdentity(previousMessage, complete, "assistant")))
        ? retainAssistantStart(complete, previousMessage)
        : complete,
    );
  }

  // Core's snapshot events name no turn, so these rows carry none.
  for (const call of snapshot.displayCalls ?? []) {
    canonical.push({
      layer: "canonical",
      item: {
        kind: "tool", id: `display-${call.eventId}`, requestId: call.callId,
        toolName: call.toolName, state: "done", settled: true,
        completionEventId: call.eventId,
        displayAttachments: call.displayAttachments,
      },
      eventId: call.eventId,
      sequence: call.committedSequence,
    });
  }

  for (const record of snapshot.generatedMedia ?? []) {
    if (!record.turnId || record.paths.length === 0) continue;
    const messages = snapshot.entries.filter(entry => entry.role === "assistant" && entry.turnId === record.turnId);
    const anchor = messages.at(-1)?.sequence ?? (record.origin
      ? snapshot.entries.find(entry => entry.turnId === record.turnId)?.sequence : undefined);
    if (anchor === undefined) continue;
    canonical.push({
      layer: "canonical",
      item: { kind: "media", id: `generated-media-${record.turnId}${record.origin ? `-${record.origin}` : ""}`, paths: record.paths,
        ...(record.origin ? { origin: record.origin } : {}) },
      orderAfterSequence: anchor,
      turnId: record.turnId,
    });
  }

  const failureEvents = new Map<string, string>();
  // The snapshot can predate a resumed daemon turn. Keep the live decision
  // across this hydrate and later refreshes of the same interruption.
  const turnStateSinceHydration =
    state.turnStateVersion > (state.hydration.startedTurnStateVersion ?? 0);
  const liveTurn = isTurnBusy(state.turn)
    ? state.turn
    : state.turn.lastOutcome?.outcome === "stopped"
      ? undefined
      : state.turn.lastOutcome;
  const resumedTurnId = turnStateSinceHydration && liveTurn?.operationId?.startsWith("daemon-turn:")
    ? liveTurn.turnId
    : undefined;
  const continuedFailures = identityReset ? [] : state.canonical.filter(
    (entry) => entry.item.kind === "error" && entry.item.abortReason !== undefined &&
      entry.item.continued === true,
  );
  // An event-identified notice claims its exact abort. Transport-only notices
  // claim the first unclaimed abort of their turn after the newest abort of
  // that turn the transcript held when the notice arrived. The live cursor is
  // no bound: a later event of the session can arrive before the notice.
  const liveInterruptionMatches = new Map<ProjectedItem, string>();
  const knownFailures = new Map((identityReset ? [] : state.canonical)
    .filter(entry => entry.item.kind === "error" && entry.item.abortReason !== undefined && entry.eventId !== undefined)
    .map(entry => [entry.eventId!, entry]));
  const claimedFailures = new Set([...knownFailures]
    .filter(([, entry]) => entry.interruptionClaimed === true)
    .map(([eventId]) => eventId));
  const availableFailures = [...(snapshot.turnFailures ?? [])]
    .filter(failure => failure.abortReason !== undefined)
    .sort((a, b) => a.committedSequence - b.committedSequence);
  const liveNotices = state.overlay.filter(entry =>
    entry.item.kind === "error" && isTurnInterruption(entry.item) && entry.turnId !== undefined);
  for (const entry of liveNotices.filter(entry => entry.eventId !== undefined)) {
    const index = availableFailures.findIndex(failure =>
      failure.eventId === entry.eventId && failure.turnId === entry.turnId);
    if (index < 0) continue;
    liveInterruptionMatches.set(entry, availableFailures[index]!.eventId);
    claimedFailures.add(availableFailures[index]!.eventId);
    availableFailures.splice(index, 1);
  }
  for (const entry of liveNotices.filter(entry => entry.eventId === undefined)) {
    const index = availableFailures.findIndex(failure =>
      failure.turnId === entry.turnId && !claimedFailures.has(failure.eventId) &&
      entry.item.kind === "error" &&
      (entry.item.transportInterrupted === true || failure.abortReason === entry.item.abortReason) &&
      (entry.interruptionAfterSequence === undefined ||
        failure.committedSequence > entry.interruptionAfterSequence));
    if (index < 0) continue;
    liveInterruptionMatches.set(entry, availableFailures[index]!.eventId);
    claimedFailures.add(availableFailures[index]!.eventId);
    availableFailures.splice(index, 1);
  }
  const continuedLiveEvents = new Set([...liveInterruptionMatches].filter(([entry]) =>
    entry.item.kind === "error" && entry.item.continued === true).map(([, eventId]) => eventId));
  for (const failure of snapshot.turnFailures ?? []) {
    const fingerprint = JSON.stringify([failure.turnId, failure.committedSequence, failure.reason, failure.abortReason]);
    const previous = failureEvents.get(failure.eventId);
    if (previous !== undefined) {
      if (previous !== fingerprint) snapshotConflict = `Failure event ${failure.eventId} changed payload.`;
      continue;
    }
    failureEvents.set(failure.eventId, fingerprint);
    const continued = failure.continued === true || resumedTurnId === failure.turnId ||
      continuedLiveEvents.has(failure.eventId) ||
      continuedFailures.some((entry) => entry.eventId === failure.eventId);
    canonical.push({
      layer: "canonical",
      item: failure.abortReason !== undefined
        ? { kind: "error", id: `turn-failure-${failure.eventId}`, text: DAEMON_STOPPED_TURN_NOTICE,
            abortReason: failure.abortReason, continued }
        : { kind: "error", id: `turn-failure-${failure.eventId}`, text: failure.reason,
            ...(failure.code !== undefined ? { failureCode: failure.code } : {}) },
      eventId: failure.eventId,
      ...(failure.abortReason !== undefined ? { interruptionKey: `event:${failure.eventId}` } : {}),
      ...(claimedFailures.has(failure.eventId) ? { interruptionClaimed: true } : {}),
      sequence: failure.committedSequence,
      turnId: failure.turnId,
    });
  }

  // A denied call keeps its "You denied" row across reopening. The durable
  // row replaces the live one for the same call below.
  const deniedCalls = new Set<string>();
  // The pinned Core's denial names only its turn and tool, never the call:
  // each such denial stands for one live denied row of that tool in that turn.
  const denialsWithoutCall = new Map<string, number>();
  for (const denial of snapshot.approvalDenials ?? []) {
    const requestId = denial.callId ?? denial.eventId;
    deniedCalls.add(requestId);
    if (denial.callId === undefined && denial.turnId !== undefined) {
      const key = `${denial.turnId}\u0000${denial.toolName}`;
      denialsWithoutCall.set(key, (denialsWithoutCall.get(key) ?? 0) + 1);
    }
    canonical.push({
      layer: "canonical",
      item: {
        kind: "tool",
        id: `approval-denied-${denial.eventId}`,
        requestId,
        toolName: denial.toolName,
        ...(denial.input !== undefined ? { input: denial.input } : {}),
        state: "done",
        settled: true,
        isError: true,
        approvalDenied: true,
        ...(denial.stage === "sandbox_escalation"
          ? { approvalDeniedStage: denial.stage }
          : {}),
        ...(denial.turnId !== undefined ? { turnId: denial.turnId } : {}),
      },
      eventId: denial.eventId,
      sequence: denial.committedSequence,
      ...(denial.turnId !== undefined ? { turnId: denial.turnId } : {}),
    });
  }

  const startedOverlayVersion = state.hydration.startedOverlayVersion ?? 0;
  const buffered = state.hydration.buffered;
  const absorbedTerminalFallbacks = new Map<ProjectedItem, ProjectedItem>();
  const absorbedTerminalAnchors = new Map<string, number>();
  for (const entry of state.overlay) {
    if (entry.terminalFallback !== true) continue;
    const match = canonicalTerminalFallbackMatch(canonical, entry);
    if (match === undefined) continue;
    absorbedTerminalFallbacks.set(entry, match);
    if (entry.turnId === undefined || match.sequence === undefined) continue;
    absorbedTerminalAnchors.set(
      entry.turnId,
      Math.max(
        match.sequence,
        absorbedTerminalAnchors.get(entry.turnId) ?? Number.NEGATIVE_INFINITY,
      ),
    );
  }
  const kept = keptWorkFor(snapshot);
  const overlay = state.overlay.filter((entry) => {
    const item = entry.item;
    if (entry.resumedCall && !kept.some(work => work.turnId === entry.turnId)) return false;
    // The snapshot's row replaces a live completion it holds. Without an event
    // id, the completion's own durable sequence names the same event.
    if (item.kind === "tool" && item.settled && item.displayAttachments?.length &&
        snapshot.displayCalls?.some(call => item.completionEventId !== undefined
          ? call.eventId === item.completionEventId
          : entry.completionSequence !== undefined &&
            call.committedSequence === entry.completionSequence &&
            call.callId === item.requestId &&
            JSON.stringify(call.displayAttachments.map(value => value.id)) === JSON.stringify(item.displayAttachments?.map(value => value.id)))) {
      return false;
    }
    if (entry.item.kind === "media" && canonical.some(candidate =>
      candidate.item.kind === "media" && entry.item.kind === "media" &&
      candidate.turnId === entry.turnId &&
      entry.item.paths.every(path => candidate.item.kind === "media" && candidate.item.paths.includes(path)),
    )) return false;
    if (entry.item.id === HISTORY_UNAVAILABLE_ID) return false;
    const errorText = entry.item.kind === "error" ? entry.item.text : undefined;
    if (entry.interruptionKey !== undefined && isTurnInterruption(entry.item)) {
      if (liveInterruptionMatches.has(entry)) return false;
    } else if (errorText !== undefined && entry.turnId !== undefined && canonical.some(
      (candidate) => candidate.item.kind === "error" &&
        candidate.turnId === entry.turnId && candidate.item.text === errorText,
    )) return false;
    if (errorText !== undefined && entry.turnId !== undefined &&
      /\bSend the message again\.?$/iu.test(errorText) && canonical.some(candidate =>
        candidate.item.kind === "error" && candidate.turnId === entry.turnId &&
        candidate.item.abortReason !== undefined,
      )) return false;
    if (entry.item.kind === "tool" && entry.item.approvalDenied === true) {
      if (deniedCalls.has(entry.item.requestId)) return false;
      const key = entry.turnId === undefined ? undefined : `${entry.turnId}\u0000${entry.item.toolName}`;
      const unmatched = key === undefined ? 0 : denialsWithoutCall.get(key) ?? 0;
      if (unmatched > 0) {
        denialsWithoutCall.set(key!, unmatched - 1);
        return false;
      }
    }
    // An automatic compaction's line belongs to the history it was seen in:
    // a clear, or a reset this app did not see, leaves it behind.
    if (isAutoCompactionLine(entry.item)) return !identityReset;
    // Local, and the only record that the agent's memory changed here.
    if (isCompactionNotice(entry.item)) return true;
    if (absorbedTerminalFallbacks.has(entry)) return false;
    if (identityReset) {
      // Durable projections from the prior run/epoch are in a retired
      // identity namespace. Only local outbox intent crosses the boundary.
      if (
        entry.terminalFallback === true &&
        eventMatchesSnapshotHistory(
          {
            type: "message_committed",
            text: entry.item.kind === "assistant" ? entry.item.text : "",
            ...(entry.runId !== undefined ? { runId: entry.runId } : {}),
            ...(entry.historyEpoch !== undefined
              ? { historyEpoch: entry.historyEpoch }
              : {}),
          },
          snapshot,
        ) &&
        (entry.runId !== undefined || entry.historyEpoch !== undefined)
      ) return true;
      if (entry.layer !== "optimistic" || entry.item.kind !== "user") {
        return false;
      }
      const committedUsers = canonical.filter(
        (candidate) =>
          candidate.item.kind === "user" &&
          entry.clientMessageId !== undefined &&
          candidate.clientMessageId === entry.clientMessageId,
      );
      if (committedUsers.length === 0) return true;
      if (
        committedUsers.length === 1 &&
        projectedMessagePayloadMatches(committedUsers[0], entry)
      ) return false;
      snapshotConflict ??= "A snapshot identity changed its message role or text.";
      return true;
    }
    const identityMatches = canonical.filter((candidate) =>
      projectedMessageIdentityMatches(candidate, entry),
    );
    if (identityMatches.length > 0) {
      if (
        identityMatches.length === 1 &&
        projectedMessagePayloadMatches(identityMatches[0], entry)
      ) return false;
      snapshotConflict ??= "A snapshot identity changed its message role or text.";
      return true;
    }
    // A transcript cursor covers journal events, not necessarily an active
    // partial message/tool/media projection. Only stable message/event/client
    // identity above proves that this display row exists in the snapshot.
    // A v1 snapshot has no cursor. Preserve every overlay entry created
    // after hydration began rather than guessing by role/text.
    if (
      snapshot.schemaVersion === 1 &&
      entry.overlayVersion !== undefined &&
      entry.overlayVersion > startedOverlayVersion
    ) {
      return true;
    }
    return true;
  }).map((entry) => {
    if (entry.item.kind !== "turn-result" || entry.turnId === undefined) {
      return entry;
    }
    const absorbedSequence = absorbedTerminalAnchors.get(entry.turnId);
    if (
      absorbedSequence === undefined ||
      (entry.orderAfterSequence !== undefined &&
        entry.orderAfterSequence >= absorbedSequence)
    ) {
      return entry;
    }
    // A completed local row is unsequenced. If its provisional assistant was
    // absorbed by this snapshot, move the terminal marker behind the exact
    // canonical segment that replaced it, without disturbing other turns.
    return { ...entry, orderAfterSequence: absorbedSequence };
  });

  // A later reset still ahead of this snapshot: the earlier rows wait for its epoch.
  const resetAhead = buffered.some((entry) => entry.needsReplay &&
    entry.envelope.event.type === "history_reset" && !historyResetCoveredBySnapshot(entry, snapshot, requestId));
  const earlier = earlierAfterSnapshot(state, snapshot, overlay, identityReset && !resetAhead);
  // The ledger below remembers every turn this app ran, compacted or not. The
  // earlier rows already end those turns above the line.
  const earlierTurns = new Set([...(earlier.earlier?.items ?? []), ...(earlier.retiring ?? [])]
    .flatMap((item) => "turnId" in item && typeof item.turnId === "string" ? [item.turnId] : []));

  /*
   * History carries no timing, so a reopened session showed every turn
   * without one. Replay what the local ledger remembers, skipping any turn
   * whose live marker survived this hydrate — the overlay one is the same
   * row and would double it.
   */
  const liveTurns = new Set(
    overlay
      .filter((entry) => entry.item.kind === "turn-result")
      .map((entry) => entry.turnId)
      .filter((turnId): turnId is string => turnId !== undefined),
  );
  /*
   * The daemon's own reconstruction wins; the localStorage ledger only
   * fills turns from daemons that predate turnResults — its entries also
   * strand when a session's live id is later listed under the thread id,
   * which the snapshot rows are immune to.
   */
  const metrics = new Map(marks.filter(mark => mark.timeline).map(mark => [mark.turnId, mark.timeline!]));
  const snapshotMarks: TurnMark[] = (snapshot.turnResults ?? []).map(
    (result) => ({
      turnId: result.turnId,
      sequence: result.committedSequence,
      ...(metrics.has(result.turnId) ? { timeline: metrics.get(result.turnId)! } : {}),
      ok: result.outcome !== "errored",
      stopReason:
        result.outcome === "completed"
          ? ("completed" as const)
          : result.outcome === "aborted"
            ? ("stopped" as const)
            : ("errored" as const),
      ...(result.durationMs !== undefined
        ? { durationMs: result.durationMs }
        : {}),
      ...(result.outputTokens !== undefined || result.totalTokens !== undefined
        ? {
            usage: {
              inputTokens: result.inputTokens ?? 0,
              outputTokens: result.outputTokens ?? 0,
              totalTokens: result.totalTokens ?? 0,
              costUsd: 0,
            },
          }
        : {}),
    }),
  );
  const snapshotTurns = new Set(snapshotMarks.map((mark) => mark.turnId));
  // A turn the daemon's shutdown aborted and the restarted daemon resumed has
  // two results, aborted then completed. It ended once: its last result is
  // the marker, and the error row already says it was interrupted.
  const lastMarks = new Map<string, TurnMark>();
  for (const mark of [...snapshotMarks, ...marks.filter((mark) => !snapshotTurns.has(mark.turnId))]) {
    const kept = lastMarks.get(mark.turnId);
    if (kept === undefined || mark.sequence >= kept.sequence) lastMarks.set(mark.turnId, mark);
  }
  for (const mark of restoreWorkRows(kept, snapshot, canonical, overlay)) {
    if (!lastMarks.has(mark.turnId)) lastMarks.set(mark.turnId, mark);
  }
  // An earlier interruption of this same turn must not close its resumed work.
  if (snapshot.activeTurn && kept.some(work => work.turnId === snapshot.activeTurn!.turnId)) {
    lastMarks.delete(snapshot.activeTurn.turnId);
  }
  const replayMarks = [...lastMarks.values()];
  for (const mark of replayMarks) {
    if (liveTurns.has(mark.turnId) || earlierTurns.has(mark.turnId)) continue;
    const stopReason =
      mark.stopReason ?? (mark.ok ? "completed" : "errored");
    canonical.push({
      layer: "canonical",
      item: {
        kind: "turn-result",
        id: `turn-result-${mark.turnId}`,
        ok: mark.ok,
        ...(mark.turnId !== undefined ? { turnId: mark.turnId } : {}),
        text:
          stopReason === "completed"
            ? "turn complete"
            : stopReason === "stopped"
              ? "turn interrupted"
              : "turn errored",
        stopReason,
        ...(mark.timeline ? { timeline: mark.timeline } : {}),
        ...(mark.usage !== undefined ? { usage: mark.usage } : {}),
        ...(mark.durationMs !== undefined
          ? { durationMs: mark.durationMs }
          : {}),
      },
      // Anchored like the live marker: after the durable row at that
      // sequence, in the later band.
      orderAfterSequence: mark.sequence,
      turnId: mark.turnId,
    });
  }

  // The chat look: automatic compactions this app saw in this history, where
  // Core reported them. A line still shown from live is not drawn twice. A
  // truncated snapshot lost its oldest rows: a line with no kept row before it
  // would stand at the top of the chat, away from where it happened.
  const lines = new Set(compactions.length > 0 ? [...canonical, ...overlay].map((entry) => entry.item.id) : []);
  const firstKept = snapshot.truncated === true
    ? Math.min(...snapshot.entries.flatMap((entry) => entry.sequence !== undefined ? [entry.sequence] : []))
    : undefined;
  for (const mark of compactions) {
    if (snapshot.historyEpoch === undefined || mark.historyEpoch !== snapshot.historyEpoch) continue;
    if (snapshot.asOfSequence !== undefined && mark.sequence > snapshot.asOfSequence) continue;
    if (firstKept !== undefined && !(firstKept <= (mark.after ?? mark.sequence))) continue;
    const id = autoCompactionId(mark.eventId, mark.sequence, 0);
    if (lines.has(id)) continue;
    lines.add(id);
    canonical.push({
      layer: "canonical",
      item: { kind: "status", id, text: AUTO_COMPACTION_TEXT },
      ...(mark.after !== undefined ? { orderAfterSequence: mark.after } : { sequence: mark.sequence }),
      ...(mark.eventId !== undefined ? { eventId: mark.eventId } : {}),
    });
  }

  const identityBase = identityReset
    ? omitHistoryIdentity(state)
    : state;
  const runIdentityReset =
    state.runId !== undefined &&
    snapshot.runId !== undefined &&
    state.runId !== snapshot.runId;
  let projectionBase = identityBase;
  if (runIdentityReset) {
    const { planModeSequence: _planModeSequence, ...withoutPlanSequence } =
      projectionBase;
    projectionBase = { ...withoutPlanSequence, planModeActive: false };
  }
  const hydratePlanMode =
    snapshot.planModeActive !== undefined &&
    snapshot.planModeSequence !== undefined &&
    (projectionBase.planModeSequence === undefined ||
      snapshot.planModeSequence >= projectionBase.planModeSequence);
  const { earlier: _earlier, retiring: _retiring, carryEarlier: _carry, closedByCore: _closed, ...withoutEarlier } = projectionBase;
  let next: SessionProjection = {
    ...withoutEarlier,
    ...(earlier.earlier !== undefined ? { earlier: earlier.earlier } : {}),
    ...(earlier.retiring !== undefined ? { retiring: earlier.retiring } : {}),
    ...(earlier.carryEarlier === true ? { carryEarlier: true as const } : {}),
    ...(hydratePlanMode
      ? {
          planModeActive: snapshot.planModeActive,
          planModeSequence: snapshot.planModeSequence,
        }
      : {}),
    canonical,
    overlay: earlier.overlay,
    hydration: { status: "ready", buffered: [] },
    transcriptSchemaVersion: snapshot.schemaVersion,
    snapshotTruncated: snapshot.truncated === true,
    notContinuable: snapshot.notContinuable === true,
    ...(snapshot.runId !== undefined ? { runId: snapshot.runId } : {}),
    ...(snapshot.historyEpoch !== undefined
      ? { historyEpoch: snapshot.historyEpoch }
      : {}),
    ...(snapshot.asOfSequence !== undefined
      ? { snapshotCursor: snapshot.asOfSequence }
      : {}),
    eventFingerprints: identityReset ? {} : state.eventFingerprints,
    sequenceEventIds: identityReset ? {} : state.sequenceEventIds,
    appliedCursor:
      snapshot.asOfSequence === undefined
        ? identityBase.appliedCursor
        : identityReset
          ? snapshot.asOfSequence
          : Math.max(snapshot.asOfSequence, state.appliedCursor ?? 0),
    needsResync:
      snapshotConflict === undefined
        ? undefined
        : { code: "snapshot_conflict", message: snapshotConflict },
  };
  // Install the snapshot identity/cursor first, then replay the buffered live
  // edge. Same-history events already shown are exact-ID no-ops; new-history
  // events that were held back by the old epoch now apply exactly once. A
  // stale snapshot must retain its unmatched edge so the caller performs one
  // more authoritative refresh instead of silently accepting old history.
  const unresolved: BufferedLiveEvent[] = [];
  let earnedFollowUp = false;
  for (const entry of buffered) {
    if (!entry.needsReplay) continue;
    if (entry.envelope.event.type === "history_reset") {
      if (!historyResetCoveredBySnapshot(entry, snapshot, requestId)) {
        earnedFollowUp ||= (entry.staleSnapshotCount ?? 0) === 0;
        unresolved.push({
          ...entry,
          staleSnapshotCount: (entry.staleSnapshotCount ?? 0) + 1,
        });
      }
      continue;
    }
    if (!eventMatchesSnapshotHistory(entry.envelope.event, snapshot)) {
      earnedFollowUp ||= (entry.staleSnapshotCount ?? 0) === 0;
      unresolved.push({
        ...entry,
        staleSnapshotCount: (entry.staleSnapshotCount ?? 0) + 1,
      });
      continue;
    }
    next = applyLiveEvent(next, entry.envelope, entry.receivedAt);
  }
  if (unresolved.length > 0) {
    const retainedReset = unresolved.find(
      (entry) => entry.envelope.event.type === "history_reset",
    );
    next = {
      ...next,
      resyncVersion: earnedFollowUp
        ? state.resyncVersion + 1
        : state.resyncVersion,
      hydration: { status: "ready", buffered: unresolved },
      needsResync:
        next.needsResync ??
        (retainedReset === undefined
          ? {
              code: "cursor_conflict",
              message: "A buffered live event is newer than the transcript snapshot.",
            }
          : {
              code: "history_reset",
              message: `Transcript history was reset (${retainedReset.envelope.event.type === "history_reset" ? retainedReset.envelope.event.reason : "unknown"}); refreshing again.`,
            }),
    };
  }
  if (snapshot.activeTurn === undefined) {
    if (snapshot.schemaVersion !== 2) return next;
    // Core names only a turn it took. A busy turn without a turn id is ended
    // by its own answer or by a lost connection, never by this snapshot.
    if (isTurnBusy(next.turn) && next.turn.turnId === undefined) return next;
    // A turn-state received after this request began is newer than an idle
    // snapshot. Preserve it so later text stays attached to a busy turn.
    return state.turnStateVersion > (state.hydration.startedTurnStateVersion ?? 0)
      ? next
      : applyActiveTurn(next, null);
  }
  const turnId = snapshot.activeTurn.turnId;
  const operationId = `daemon-turn:${turnId}`;
  return applyActiveTurn(next, {
    sessionId: snapshot.sessionId,
    operationId,
    clientMessageId: snapshot.activeTurn.clientMessageId ?? operationId,
    turnId,
    phase: "streaming",
    startedAt: new Date().toISOString(),
    permissionRequestIds: [],
    elicitationRequestIds: [],
  });
}

/**
 * The earlier rows once a snapshot arrives (the chat look). A compaction seen
 * live moves what the chat showed, and then its line, above the new epoch. A
 * rewind seen live carries them into its epoch. A snapshot of the epoch they
 * lead into keeps them. One of another epoch drops them: Core's history moved
 * on without them (a clear, or a reset this app did not see), and the chat
 * shows what Core holds. A chat opened again takes them from Desktop's own
 * store, for the same epoch only.
 */
function earlierAfterSnapshot(
  state: SessionProjection,
  snapshot: TranscriptSnapshot,
  overlay: readonly ProjectedItem[],
  /** The snapshot is of the epoch the seen resets lead into: a new identity, and no reset still ahead of it. */
  arrived: boolean,
): {
  readonly earlier?: EarlierRows;
  readonly retiring?: readonly TranscriptItem[];
  readonly carryEarlier?: true;
  readonly overlay: readonly ProjectedItem[];
} {
  const epoch = snapshot.historyEpoch;
  const pending = state.retiring !== undefined || state.carryEarlier === true;
  // A stale snapshot of the old epoch, or one between two resets: the last reset's epoch is still to come.
  if (pending && (!arrived || epoch === undefined)) {
    return {
      ...(state.earlier !== undefined ? { earlier: state.earlier } : {}),
      ...(state.retiring !== undefined ? { retiring: state.retiring } : {}),
      ...(state.carryEarlier === true ? { carryEarlier: true as const } : {}),
      overlay,
    };
  }
  if (state.retiring !== undefined && epoch !== undefined) {
    const retired = new Set(state.retiring.map((item) => item.id));
    const lines = overlay.filter((entry) => isCompactionNotice(entry.item) && !retired.has(entry.item.id));
    return {
      earlier: {
        epoch,
        items: [...(state.earlier?.items ?? []), ...state.retiring.map(earlierRow), ...lines.map((entry) => entry.item)],
        hideRestated: true,
      },
      overlay: overlay.filter((entry) => !isCompactionNotice(entry.item)),
    };
  }
  if (state.earlier !== undefined && epoch !== undefined) {
    if (state.carryEarlier === true) return { earlier: { epoch, items: state.earlier.items, hideRestated: false }, overlay };
    return epoch === state.earlier.epoch ? { earlier: state.earlier, overlay } : { overlay };
  }
  if (state.earlier !== undefined) return { overlay };
  const stored = snapshot.earlierTurns;
  if (stored === undefined || epoch === undefined || stored.epoch !== epoch) return { overlay };
  const items = earlierRowsFrom(stored.items);
  return items === null || items.length === 0
    ? { overlay }
    : { earlier: { epoch, items, hideRestated: stored.hideRestated !== false, stored: true }, overlay };
}

function projectedMessageIdentityMatches(
  canonical: ProjectedItem,
  previous: ProjectedItem,
): boolean {
  return (
    (previous.item.kind === "user" &&
      canonical.item.kind === "user" &&
      previous.clientMessageId !== undefined &&
      canonical.clientMessageId === previous.clientMessageId) ||
    (previous.messageId !== undefined &&
      canonical.messageId === previous.messageId) ||
    (previous.eventId !== undefined && canonical.eventId === previous.eventId)
  );
}

function sameMessageIdentity(
  candidate: ProjectedItem,
  message: Pick<ProjectedItem, "messageId" | "eventId" | "sequence" | "clientMessageId">,
  role: "assistant" | "user",
): boolean {
  const messageMatches = message.messageId !== undefined && candidate.messageId === message.messageId;
  const eventMatches = message.eventId !== undefined && candidate.eventId === message.eventId;
  const clientMatches = role === "user" && message.clientMessageId !== undefined &&
    candidate.clientMessageId === message.clientMessageId;
  return candidate.item.kind === role &&
    (messageMatches || eventMatches || clientMatches) &&
    (candidate.messageId === undefined || message.messageId === undefined || messageMatches) &&
    (candidate.eventId === undefined || message.eventId === undefined || eventMatches) &&
    (role !== "user" || candidate.clientMessageId === undefined ||
      message.clientMessageId === undefined || clientMatches) &&
    (candidate.sequence === undefined || message.sequence === undefined || candidate.sequence === message.sequence);
}

function projectedMessagePayloadMatches(
  canonical: ProjectedItem,
  overlay: ProjectedItem,
): boolean {
  if (canonical.item.kind === "user" && overlay.item.kind === "user") {
    return canonical.item.text === overlay.item.text;
  }
  if (
    canonical.item.kind === "assistant" &&
    overlay.item.kind === "assistant"
  ) {
    if (
      overlay.layer === "ephemeral" &&
      overlay.messageId !== undefined &&
      overlay.messageId === canonical.messageId
    ) return true;
    return canonical.item.text === overlay.item.text;
  }
  return false;
}

function retainAssistantStart(
  committed: ProjectedItem,
  previous: ProjectedItem,
): ProjectedItem {
  const start = previous.messageStartSequence;
  if (
    committed.item.kind !== "assistant" ||
    previous.item.kind !== "assistant" ||
    start === undefined ||
    (committed.sequence !== undefined && start > committed.sequence) ||
    (committed.turnId !== undefined &&
      previous.turnId !== undefined &&
      committed.turnId !== previous.turnId)
  ) return committed;
  return { ...committed, messageStartSequence: start };
}

function canonicalTerminalFallbackMatch(
  canonical: readonly ProjectedItem[],
  fallback: ProjectedItem,
): ProjectedItem | undefined {
  if (fallback.item.kind !== "assistant" || fallback.turnId === undefined) {
    return undefined;
  }
  // Only the latest canonical assistant segment for this exact daemon turn
  // can prove a terminal fallback. An earlier same-turn pre-tool message is
  // not equivalent merely because its role or text happens to match.
  for (let index = canonical.length - 1; index >= 0; index -= 1) {
    const candidate = canonical[index];
    if (
      candidate?.item.kind === "assistant" &&
      candidate.turnId === fallback.turnId
    ) {
      return candidate.item.text === fallback.item.text ? candidate : undefined;
    }
  }
  return undefined;
}

/**
 * The complete text a turn result already delivered for a message the
 * snapshot could only preview. A completed turn's final message is its last
 * assistant segment, so it can stand in only for the turn's last assistant
 * entry, only when one local final message of that turn is waiting, and only
 * when that text continues the preview.
 */
function terminalFallbackText(
  overlay: readonly ProjectedItem[],
  snapshot: TranscriptSnapshot,
  entry: TranscriptSnapshot["entries"][number],
): string | undefined {
  if (entry.role !== "assistant" || entry.turnId === undefined) return undefined;
  const last = snapshot.entries.filter(candidate =>
    candidate.role === "assistant" && candidate.turnId === entry.turnId).at(-1);
  if (last?.id !== entry.id) return undefined;
  const fallbacks = overlay.filter(candidate =>
    candidate.terminalFallback === true && candidate.layer === "live-committed" &&
    candidate.item.kind === "assistant" && candidate.turnId === entry.turnId &&
    (candidate.messageId === undefined || candidate.messageId === entry.id));
  const fallback = fallbacks.length === 1 ? fallbacks[0]?.item : undefined;
  return fallback?.kind === "assistant" && fallback.text.startsWith(textPreviewStart(entry.text))
    ? fallback.text
    : undefined;
}

function omitHistoryIdentity(state: SessionProjection): SessionProjection {
  const {
    runId: _runId,
    historyEpoch: _historyEpoch,
    snapshotCursor: _snapshotCursor,
    appliedCursor: _appliedCursor,
    eventFingerprints: _eventFingerprints,
    sequenceEventIds: _sequenceEventIds,
    ...rest
  } = state;
  return {
    ...rest,
    eventFingerprints: {},
    sequenceEventIds: {},
  };
}

function eventMatchesSnapshotHistory(
  event: UiTurnEvent,
  snapshot: TranscriptSnapshot,
): boolean {
  if (
    event.historyEpoch !== undefined &&
    event.historyEpoch !== snapshot.historyEpoch
  ) return false;
  return event.runId === undefined || event.runId === snapshot.runId;
}

function historyResetCoveredBySnapshot(
  entry: BufferedLiveEvent,
  snapshot: TranscriptSnapshot,
  requestId: string,
): boolean {
  const event = entry.envelope.event;
  if (event.type !== "history_reset") return false;
  const hasDurableHistoryIdentity =
    event.historyEpoch !== undefined ||
    event.runId !== undefined ||
    event.sequence !== undefined;
  if (!hasDurableHistoryIdentity) {
    // With no namespace/cursor proof, require a request that began after the
    // boundary. This bounds the conservative retry to one extra snapshot.
    return entry.observedDuringRequestId !== requestId;
  }
  if (!eventMatchesSnapshotHistory(event, snapshot)) return false;
  return (
    event.sequence === undefined ||
    (snapshot.asOfSequence !== undefined &&
      snapshot.asOfSequence >= event.sequence)
  );
}

function historyResetAlreadyCovered(
  state: SessionProjection,
  event: Extract<UiTurnEvent, { type: "history_reset" }>,
): boolean {
  if (
    event.sequence === undefined ||
    state.snapshotCursor === undefined ||
    event.sequence > state.snapshotCursor
  ) return false;
  const carriesHistoryIdentity =
    event.historyEpoch !== undefined || event.runId !== undefined;
  return carriesHistoryIdentity && !liveHistoryConflicts(state, event);
}

/**
 * `closed` (the chat look): Core closed the chat for good and `message` is its
 * own sentence (`closedByCore`). Any other failure clears that mark.
 */
function hydrateFailed(
  state: SessionProjection,
  requestId: string,
  message: string,
  closed = false,
): SessionProjection {
  if (
    state.hydration.status !== "loading" ||
    state.hydration.requestId !== requestId
  ) {
    return state;
  }
  const nextVersion = state.overlayVersion + 1;
  // Only this failure says whether Core closed the chat.
  const { closedByCore: _before, ...open } = state;
  return {
    ...open,
    overlayVersion: nextVersion,
    overlay: state.overlay.some(
      (entry) => entry.item.id === HISTORY_UNAVAILABLE_ID,
    )
      ? state.overlay.map((entry) =>
          entry.item.id === HISTORY_UNAVAILABLE_ID
            ? {
                ...entry,
                item: {
                  kind: "status" as const,
                  id: HISTORY_UNAVAILABLE_ID,
                  text: message,
                },
                overlayVersion: nextVersion,
              }
            : entry,
        )
      : [
          ...state.overlay,
          {
            layer: "ephemeral",
            item: {
              kind: "status",
              id: HISTORY_UNAVAILABLE_ID,
              text: message,
            },
            ...((state.appliedCursor ?? state.snapshotCursor) !== undefined
              ? {
                  orderAfterSequence:
                    state.appliedCursor ?? state.snapshotCursor,
                }
              : {}),
            overlayVersion: nextVersion,
          },
        ],
    hydration: { status: "failed", buffered: state.hydration.buffered },
    ...(closed ? { closedByCore: true as const } : {}),
  };
}

function applyLiveEvent(
  state: SessionProjection,
  envelope: LiveEventEnvelope,
  receivedAt: number,
): SessionProjection {
  if (envelope.event.type === "history_reset") {
    const notice = compactionNoticeText(envelope.event.reason);
    // A compaction changes what the agent remembers. The transcript said
    // nothing about it; the resync that follows replaces the canonical items
    // but keeps the overlay, so the notice stays where the reset happened.
    const withNotice =
      notice === null
        ? state
        : appendOverlay(state, {
            layer: "ephemeral",
            item: {
              kind: "status",
              id: `${COMPACTION_NOTICE_PREFIX}${envelope.event.eventId ?? envelope.event.sequence ?? state.overlayVersion + 1}`,
              text: notice,
            },
            ...(envelope.event.eventId !== undefined
              ? { eventId: envelope.event.eventId }
              : {}),
            ...(envelope.event.sequence !== undefined
              ? { sequence: envelope.event.sequence }
              : {}),
          });
    return {
      ...withNotice,
      needsResync: {
        code: "history_reset",
        message: `Transcript history was reset (${envelope.event.reason}); refreshing.`,
      },
    };
  }
  const identity = identityOf(envelope.event, envelope);
  if (liveHistoryConflicts(state, envelope.event)) {
    return {
      ...state,
      needsResync: {
        code: "cursor_conflict",
        message: "A live event belongs to a different transcript history.",
      },
    };
  }
  const checked = acceptEventIdentity(state, envelope.event, identity);
  if (!checked.accepted) return checked.state;
  state = checked.state;

  if (envelope.event.type === "gap") {
    return {
      ...state,
      needsResync: {
        code: "gap",
        message: "The daemon event history has a gap; refreshing the transcript.",
      },
    };
  }

  if (envelope.event.type === "plan_mode_changed") {
    if (
      state.planModeSequence !== undefined &&
      (envelope.event.sequence === undefined ||
        envelope.event.sequence < state.planModeSequence)
    ) {
      return state;
    }
    return {
      ...state,
      planModeActive: envelope.event.active,
      ...(envelope.event.sequence !== undefined
        ? { planModeSequence: envelope.event.sequence }
        : {}),
    };
  }

  let next = ensureRunningTurn(state, envelope, receivedAt);
  switch (envelope.event.type) {
    case "user_message_committed":
      next = commitUserMessage(next, envelope.event, envelope);
      break;
    case "text_delta":
      next = appendModernDelta(next, envelope.event, envelope);
      break;
    case "message_committed":
      next = commitAssistantMessage(next, envelope.event, envelope);
      break;
    case "text":
      next = appendLegacyText(next, envelope.event.delta, identity);
      break;
    case "tool_call": {
      const { requestId } = envelope.event;
      if (next.overlay.some(row => row.resumedCall && row.turnId === identity.turnId &&
          row.item.kind === "tool" && row.item.requestId === requestId)) break;
      next = appendOverlay(next, {
        layer: "ephemeral",
        item: {
          kind: "tool",
          id: identity.eventId ?? `tool-${envelope.event.requestId}-${state.overlayVersion + 1}`,
          requestId: envelope.event.requestId,
          toolName: envelope.event.toolName,
          ...(identity.turnId !== undefined ? { turnId: identity.turnId } : {}),
          ...(envelope.operationId !== undefined
            ? { operationId: envelope.operationId }
            : {}),
          ...(envelope.event.input !== undefined ? { input: envelope.event.input } : {}),
          state: "running",
        },
        ...identity,
        ...(envelope.operationId !== undefined ? { operationId: envelope.operationId } : {}),
      });
      break;
    }
    case "tool_result":
      next = completeOverlayTool(next, envelope.event, envelope);
      break;
    case "agent_status":
      next = mergeAgentStatus(next, envelope.event, receivedAt);
      break;
    case "media":
      next = appendMedia(next, envelope.event.paths, identity);
      break;
    case "status":
      next = appendStatus(next, envelope.event.text, identity);
      break;
    case "context_compacted":
      next = appendOverlay(next, {
        layer: "ephemeral",
        item: { kind: "status", id: autoCompactionId(identity.eventId, identity.sequence, next.overlayVersion + 1), text: AUTO_COMPACTION_TEXT },
        ...(identity.eventId !== undefined ? { eventId: identity.eventId } : {}),
        ...(identity.turnId !== undefined ? { turnId: identity.turnId } : {}),
        ...(identity.runId !== undefined ? { runId: identity.runId } : {}),
        ...(identity.historyEpoch !== undefined ? { historyEpoch: identity.historyEpoch } : {}),
        ...autoCompactionPlace(next, identity.turnId, identity.sequence),
      });
      break;
    case "stream_failed":
      next = { ...next, streamFailure: envelope.event.reason };
      break;
  }
  return next;
}

function liveHistoryConflicts(
  state: SessionProjection,
  event: UiTurnEvent,
): boolean {
  return (
    (state.historyEpoch !== undefined &&
      event.historyEpoch !== undefined &&
      state.historyEpoch !== event.historyEpoch) ||
    (state.runId !== undefined &&
      event.runId !== undefined &&
      state.runId !== event.runId)
  );
}

function commitUserMessage(
  state: SessionProjection,
  event: Extract<UiTurnEvent, { type: "user_message_committed" }>,
  envelope: LiveEventEnvelope,
): SessionProjection {
  const identity = identityOf(event, envelope);
  const clientMessageId = event.clientMessageId ?? envelope.clientMessageId;
  const messageId = event.messageId;
  const index = state.overlay.findIndex((entry) => {
    if (entry.item.kind !== "user") return false;
    if (clientMessageId !== undefined) {
      return entry.clientMessageId === clientMessageId;
    }
    return messageId !== undefined && entry.messageId === messageId;
  });
  if (index >= 0) {
    const current = state.overlay[index];
    if (current?.item.kind !== "user") return state;
    if (current.item.text !== event.text) {
      return {
        ...state,
        needsResync: {
          code: "event_conflict",
          message: "The committed user message differs from its optimistic outbox row.",
        },
      };
    }
    const { failure: _failure, ...committedItem } = current.item;
    const overlay = [...state.overlay];
    overlay[index] = {
      ...current,
      ...identity,
      layer: "live-committed",
      item: { ...committedItem, delivery: "committed" },
    };
    return { ...state, overlay };
  }

  const existing = state.overlay.find(
    (entry) =>
      entry.layer === "live-committed" &&
      ((messageId !== undefined && entry.messageId === messageId) ||
        (clientMessageId !== undefined && entry.clientMessageId === clientMessageId)),
  );
  if (existing !== undefined) {
    return existing.item.kind === "user" && existing.item.text === event.text
      ? state
      : {
          ...state,
          needsResync: {
            code: "event_conflict",
            message: "A committed user message identity was reused with different data.",
          },
        };
  }
  const stableId = messageId ?? clientMessageId ?? event.eventId ?? `user-${state.overlayVersion + 1}`;
  return appendOverlay(state, {
    layer: "live-committed",
    item: {
      kind: "user",
      id: `message-${stableId}`,
      text: event.text,
      delivery: "committed",
      ...(clientMessageId !== undefined ? { clientMessageId } : {}),
    },
    ...identity,
  });
}

function identityOf(
  event: UiTurnEvent,
  envelope: LiveEventEnvelope,
): {
  readonly eventId?: string;
  readonly sequence?: number;
  readonly messageId?: string;
  readonly streamId?: string;
  readonly turnId?: string;
  readonly clientMessageId?: string;
  readonly runId?: string;
  readonly historyEpoch?: string;
} {
  return {
    ...(event.eventId !== undefined ? { eventId: event.eventId } : {}),
    ...(event.sequence !== undefined ? { sequence: event.sequence } : {}),
    ...(event.messageId !== undefined ? { messageId: event.messageId } : {}),
    ...(event.streamId !== undefined ? { streamId: event.streamId } : {}),
    ...((event.turnId ?? envelope.turnId) !== undefined
      ? { turnId: event.turnId ?? envelope.turnId }
      : {}),
    ...((event.clientMessageId ?? envelope.clientMessageId) !== undefined
      ? { clientMessageId: event.clientMessageId ?? envelope.clientMessageId }
      : {}),
    ...(event.runId !== undefined ? { runId: event.runId } : {}),
    ...(event.historyEpoch !== undefined
      ? { historyEpoch: event.historyEpoch }
      : {}),
  };
}

function acceptEventIdentity(
  state: SessionProjection,
  event: UiTurnEvent,
  identity: ReturnType<typeof identityOf>,
): { readonly accepted: boolean; readonly state: SessionProjection } {
  const fingerprint = eventFingerprint(event);
  if (identity.eventId !== undefined) {
    const prior = state.eventFingerprints[identity.eventId];
    if (prior !== undefined) {
      return prior === fingerprint
        ? { accepted: false, state }
        : {
            accepted: false,
            state: {
              ...state,
              needsResync: {
                code: "event_conflict",
                message: `Event ${identity.eventId} was reused with different data.`,
              },
            },
          };
    }
  }
  const canonicalCoverage = eventCoverageInCanonical(state.canonical, event, identity);
  if (canonicalCoverage === "covered") return { accepted: false, state };
  if (canonicalCoverage === "conflict") {
    return {
      accepted: false,
      state: {
        ...state,
        needsResync: {
          code: "event_conflict",
          message: "A live message differs from its canonical transcript entry.",
        },
      },
    };
  }
  if (identity.sequence !== undefined) {
    const atSequence = state.sequenceEventIds[identity.sequence];
    if (
      atSequence !== undefined &&
      identity.eventId !== undefined &&
      atSequence !== identity.eventId
    ) {
      return {
        accepted: false,
        state: {
          ...state,
          needsResync: {
            code: "cursor_conflict",
            message: `Sequence ${identity.sequence} referred to two events.`,
          },
        },
      };
    }
  }
  const nextState: SessionProjection = {
    ...state,
    eventFingerprints:
      identity.eventId === undefined
        ? state.eventFingerprints
        : { ...state.eventFingerprints, [identity.eventId]: fingerprint },
    sequenceEventIds:
      identity.sequence === undefined || identity.eventId === undefined
        ? state.sequenceEventIds
        : { ...state.sequenceEventIds, [identity.sequence]: identity.eventId },
    appliedCursor:
      identity.sequence === undefined
        ? state.appliedCursor
        : Math.max(state.appliedCursor ?? 0, identity.sequence),
    ...(state.runId === undefined && identity.runId !== undefined
      ? { runId: identity.runId }
      : {}),
    ...(state.historyEpoch === undefined && identity.historyEpoch !== undefined
      ? { historyEpoch: identity.historyEpoch }
      : {}),
  };
  if (canonicalCoverage === "preview" &&
      (event.type === "message_committed" || event.type === "user_message_committed")) {
    const role = event.type === "message_committed" ? "assistant" : "user";
    const canonical = nextState.canonical.map((entry) => {
      if (entry.textPreview !== true || !sameMessageIdentity(entry, identity, role) ||
          entry.item.kind !== role) return entry;
      const { textPreview: _textPreview, ...complete } = entry;
      return { ...complete, item: { ...entry.item, text: event.text } };
    });
    return {
      accepted: false,
      state: {
        ...nextState,
        canonical,
        overlay: nextState.overlay.filter((entry) => {
          if (entry.terminalFallback === true &&
              canonicalTerminalFallbackMatch(canonical, entry) !== undefined) return false;
          return !canonical.some(candidate =>
            sameMessageIdentity(entry, candidate, role) &&
            projectedMessagePayloadMatches(candidate, entry));
        }),
      },
    };
  }
  return {
    accepted: true,
    state: nextState,
  };
}

type CanonicalCoverage = "absent" | "covered" | "conflict" | "preview";

function eventCoverageInCanonical(
  canonical: readonly ProjectedItem[],
  event: UiTurnEvent,
  identity: ReturnType<typeof identityOf>,
): CanonicalCoverage {
  if (event.type === "user_message_committed") {
    const candidate = canonical.find(
      (entry) =>
        entry.item.kind === "user" &&
        ((identity.clientMessageId !== undefined &&
          entry.clientMessageId === identity.clientMessageId) ||
          (identity.messageId !== undefined &&
            entry.messageId === identity.messageId) ||
          (identity.eventId !== undefined && entry.eventId === identity.eventId)),
    );
    if (candidate?.item.kind !== "user") return "absent";
    if (candidate.textPreview === true && sameMessageIdentity(candidate, identity, "user")) return "preview";
    return candidate.item.text === event.text ? "covered" : "conflict";
  }
  if (event.type === "message_committed") {
    const candidate = canonical.find(
      (entry) =>
        entry.item.kind === "assistant" &&
        ((identity.messageId !== undefined &&
          entry.messageId === identity.messageId) ||
          (identity.eventId !== undefined && entry.eventId === identity.eventId)),
    );
    if (candidate?.item.kind !== "assistant") return "absent";
    if (candidate.textPreview === true && sameMessageIdentity(candidate, identity, "assistant")) return "preview";
    return candidate.item.text === event.text ? "covered" : "conflict";
  }
  if (event.type === "text_delta" && identity.messageId !== undefined) {
    const candidate = canonical.find(
      (entry) =>
        entry.item.kind === "assistant" &&
        entry.messageId === identity.messageId,
    );
    if (candidate === undefined) return "absent";
    return identity.sequence === undefined ||
      candidate.sequence === undefined ||
      identity.sequence <= candidate.sequence
      ? "covered"
      : "conflict";
  }
  return "absent";
}

/**
 * What an event id is known to have said. Inline chart and table data can
 * reach megabytes per completion; an attachment's id is the digest of its
 * bytes, so its id and metadata stand for the data here.
 */
function eventFingerprint(event: UiTurnEvent): string {
  return stableFingerprint(event.type === "tool_result" && event.displayAttachments !== undefined
    ? { ...event, displayAttachments: event.displayAttachments.map(({ data: _data, ...metadata }) => metadata) }
    : event);
}

function stableFingerprint(value: unknown): string {
  return JSON.stringify(stableJsonValue(value));
}

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJsonValue);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(record).sort()) {
    sorted[key] = stableJsonValue(record[key]);
  }
  return sorted;
}

function ensureRunningTurn(
  state: SessionProjection,
  envelope: LiveEventEnvelope,
  receivedAt: number,
): SessionProjection {
  const correlated =
    (envelope.operationId !== undefined &&
      (state.turn.operationId === undefined ||
        envelope.operationId === state.turn.operationId)) ||
    (envelope.clientMessageId !== undefined &&
      state.turn.clientMessageId !== undefined &&
      envelope.clientMessageId === state.turn.clientMessageId) ||
    (envelope.turnId !== undefined &&
      state.turn.turnId !== undefined &&
      envelope.turnId === state.turn.turnId);
  // Canonical co-driver events still belong in the transcript, but this FSM
  // represents only a turn admitted by this desktop main process. Unowned
  // events have no local terminal notification and must never make it busy.
  if (!correlated) return state;
  if (
    !isTurnBusy(state.turn) &&
    state.turn.lastOutcome !== undefined &&
    ((envelope.operationId !== undefined &&
      state.turn.lastOutcome.operationId === envelope.operationId) ||
      (envelope.turnId !== undefined &&
        state.turn.lastOutcome.turnId === envelope.turnId))
  ) {
    return state;
  }
  if (state.turn.phase === "stopping" || state.turn.phase === "awaiting_user") {
    return state;
  }
  if (
    envelope.operationId !== undefined &&
    state.turn.operationId !== undefined &&
    envelope.operationId !== state.turn.operationId
  ) {
    // Preserve the newer local submission; its correlated state event will
    // decide whether this is an external turn or a stale notification.
    return state;
  }
  return {
    ...state,
    turn: {
      ...state.turn,
      phase: "streaming",
      ...(envelope.operationId !== undefined
        ? { operationId: envelope.operationId }
        : {}),
      ...(envelope.clientMessageId !== undefined
        ? { clientMessageId: envelope.clientMessageId }
        : {}),
      ...(envelope.turnId !== undefined ? { turnId: envelope.turnId } : {}),
      startedAt: state.turn.startedAt ?? receivedAt,
    },
  };
}

function appendModernDelta(
  state: SessionProjection,
  event: Extract<UiTurnEvent, { type: "text_delta" }>,
  envelope: LiveEventEnvelope,
): SessionProjection {
  if (event.delta.length === 0) return state;
  const key = assistantKey(event, envelope);
  const index = findAssistantOverlay(state.overlay, event, envelope);
  if (index >= 0) {
    const current = state.overlay[index];
    if (current?.item.kind !== "assistant" || current.layer === "live-committed") {
      return state;
    }
    const overlay = [...state.overlay];
    overlay[index] = {
      ...current,
      item: { ...current.item, text: current.item.text + event.delta },
      messageStartSequence:
        current.messageStartSequence ?? current.sequence ?? event.sequence,
      ...(event.eventId !== undefined ? { eventId: event.eventId } : {}),
      ...(event.sequence !== undefined ? { sequence: event.sequence } : {}),
    };
    return { ...state, overlay };
  }
  return appendOverlay(state, {
    layer: "ephemeral",
    item: {
      kind: "assistant",
      id: `assistant-${key}`,
      text: event.delta,
      ...(event.messageId !== undefined ? { messageId: event.messageId } : {}),
      ...((event.turnId ?? envelope.turnId) !== undefined
        ? { turnId: event.turnId ?? envelope.turnId }
        : {}),
    },
    ...identityOf(event, envelope),
    messageStartSequence: event.sequence,
  });
}

function commitAssistantMessage(
  state: SessionProjection,
  event: Extract<UiTurnEvent, { type: "message_committed" }>,
  envelope: LiveEventEnvelope,
): SessionProjection {
  const key = assistantKey(event, envelope);
  const turnId = event.turnId ?? envelope.turnId;
  const exactCommittedIndex = state.overlay.findIndex(
    (entry) =>
      entry.layer === "live-committed" &&
      ((event.messageId !== undefined && entry.messageId === event.messageId) ||
        (event.streamId !== undefined && entry.streamId === event.streamId)),
  );
  if (exactCommittedIndex >= 0) {
    const exactCommitted = state.overlay[exactCommittedIndex]!;
    if (exactCommitted.item.kind === "assistant" && exactCommitted.item.text === event.text) {
      // A terminal result can complete a delta before its message commit is
      // delivered. It is already a live-committed row, but its event/sequence
      // still identify the delta. Keep its visual start while adopting the
      // commit identity so a later snapshot can recognize the same message.
      const { eventId: _deltaEventId, sequence: _deltaSequence, ...previous } = exactCommitted;
      const overlay = [...state.overlay];
      overlay[exactCommittedIndex] = {
        ...previous,
        ...identityOf(event, envelope),
        item: {
          ...exactCommitted.item,
          ...(event.messageId !== undefined ? { messageId: event.messageId } : {}),
          ...(turnId !== undefined ? { turnId } : {}),
        },
      };
      return { ...state, overlay };
    }
    return {
      ...state,
      needsResync: {
        code: "event_conflict",
        message: `Message ${event.messageId ?? key} was committed twice with different text.`,
      },
    };
  }
  const index = findAssistantOverlay(state.overlay, event, envelope);
  const committedItem = {
    kind: "assistant" as const,
    id: `assistant-${event.messageId ?? key}`,
    text: event.text,
    ...(event.messageId !== undefined ? { messageId: event.messageId } : {}),
    ...(turnId !== undefined ? { turnId } : {}),
  };
  const committed: ProjectedItem = {
    layer: "live-committed",
    item: committedItem,
    ...identityOf(event, envelope),
  };
  if (index < 0) {
    // A 1.0/1.1 daemon streams text with no message identity and then
    // commits the same message with one. The streamed copy cannot be
    // matched by identity, so drop it here or the reply renders twice.
    const legacyIndex = findLegacyStreamIndex(state.overlay, event.text);
    if (legacyIndex >= 0) {
      const overlay = [...state.overlay];
      overlay[legacyIndex] = retainAssistantStart(
        { ...committed, overlayVersion: overlay[legacyIndex]?.overlayVersion },
        overlay[legacyIndex]!,
      );
      // Keep the accumulator on the committed text: these daemons re-emit
      // the same message afterwards, and clearing it would let that
      // re-emission open a second bubble.
      return { ...state, overlay, legacyTurnText: event.text };
    }
    return appendOverlay({ ...state, legacyTurnText: event.text }, committed);
  }
  const overlay = [...state.overlay];
  overlay[index] = retainAssistantStart(
    { ...committed, overlayVersion: overlay[index]?.overlayVersion },
    overlay[index]!,
  );
  return { ...state, overlay };
}

/** The still-streaming legacy bubble this committed text supersedes. */
function findLegacyStreamIndex(
  overlay: readonly ProjectedItem[],
  committedText: string,
): number {
  const target = normalizeEcho(committedText);
  if (target.length === 0) return -1;
  for (let index = overlay.length - 1; index >= 0; index -= 1) {
    const entry = overlay[index];
    if (entry?.item.kind === "user") break;
    // Streamed text lives in the ephemeral layer (its "legacy-active"
    // marker is overwritten by the event identity, so match on layer).
    if (entry?.item.kind !== "assistant" || entry.layer !== "ephemeral") {
      continue;
    }
    const streamed = normalizeEcho(entry.item.text);
    if (streamed.length > 0 && (target.startsWith(streamed) || streamed.startsWith(target))) {
      return index;
    }
  }
  return -1;
}

function assistantKey(
  event: UiTurnEvent,
  envelope: LiveEventEnvelope,
): string {
  return (
    event.messageId ??
    event.streamId ??
    event.turnId ??
    envelope.turnId ??
    envelope.operationId ??
    // Never fall through to event.eventId: deltas carry a UNIQUE eventId
    // per chunk, so keying on it splits one streamed message into one
    // overlay item per token. Identity-less streams must share the legacy
    // accumulator key and let the final commit swap the item in place.
    "legacy-active"
  );
}

function findAssistantOverlay(
  overlay: readonly ProjectedItem[],
  event: UiTurnEvent,
  envelope: LiveEventEnvelope,
): number {
  const messageId = event.messageId;
  const streamId = event.streamId;
  const hasStableMessageIdentity =
    messageId !== undefined || streamId !== undefined;
  const key = assistantKey(event, envelope);
  const turnId = event.turnId ?? envelope.turnId;
  for (let index = overlay.length - 1; index >= 0; index -= 1) {
    const entry = overlay[index];
    if (entry?.item.kind === "user") break;
    if (entry?.item.kind !== "assistant") continue;
    if (
      (messageId !== undefined && entry.messageId === messageId) ||
      (streamId !== undefined && entry.streamId === streamId)
    ) {
      return index;
    }
    // A stable logical-message identity is exclusive. turnId identifies the
    // whole daemon turn and cannot merge assistant segments around tools.
    if (hasStableMessageIdentity) continue;
    if (
      entry.item.id === `assistant-${key}` ||
      (turnId !== undefined && entry.turnId === turnId)
    ) {
      return index;
    }
  }
  return -1;
}

function appendLegacyText(
  state: SessionProjection,
  emitted: string,
  identity: ReturnType<typeof identityOf>,
): SessionProjection {
  let delta = emitted;
  const turnText = state.legacyTurnText;
  // Compatibility only: old SDKs collapsed deltas and full committed
  // messages into one text event. Modern event types never use guesses.
  if (turnText.length > 0 && delta.length > turnText.length && delta.startsWith(turnText)) {
    delta = delta.slice(turnText.length);
  } else if (delta.length >= 16 && turnText.endsWith(delta)) {
    delta = "";
  } else if (delta.length >= 16 && turnText.length > 0) {
    const max = Math.min(turnText.length, delta.length, 400);
    for (let overlap = max; overlap >= 16; overlap -= 1) {
      if (turnText.endsWith(delta.slice(0, overlap))) {
        delta = delta.slice(overlap);
        break;
      }
    }
  }
  if (delta.length === 0) return state;
  const nextText = turnText + delta;
  let index: number | undefined;
  for (let candidate = state.overlay.length - 1; candidate >= 0; candidate -= 1) {
    const entry = state.overlay[candidate];
    if (entry?.item.kind === "user") break;
    if (entry?.item.kind === "assistant" && entry.messageId === "legacy-active") {
      index = candidate;
      break;
    }
  }
  if (index !== undefined) {
    const current = state.overlay[index];
    if (current?.item.kind !== "assistant") return state;
    const overlay = [...state.overlay];
    overlay[index] = {
      ...current,
      item: { ...current.item, text: current.item.text + delta },
      ...identity,
      messageStartSequence:
        current.messageStartSequence ?? current.sequence ?? identity.sequence,
    };
    return sweepStatusEchoes({ ...state, overlay, legacyTurnText: nextText });
  }
  return sweepStatusEchoes(
    appendOverlay(
      { ...state, legacyTurnText: nextText },
      {
        layer: "ephemeral",
        item: { kind: "assistant", id: `legacy-assistant-${state.overlayVersion + 1}`, text: delta },
        messageId: "legacy-active",
        ...identity,
        messageStartSequence: identity.sequence,
      },
    ),
  );
}

function appendMedia(
  state: SessionProjection,
  paths: readonly string[],
  identity: ReturnType<typeof identityOf>,
): SessionProjection {
  const last = state.overlay[state.overlay.length - 1];
  if (last?.item.kind === "media" &&
    ((identity.turnId !== undefined && last.turnId === identity.turnId) ||
      (identity.turnId === undefined && identity.clientMessageId !== undefined &&
        last.clientMessageId === identity.clientMessageId))) {
    const overlay = [...state.overlay];
    overlay[overlay.length - 1] = {
      ...last,
      item: { ...last.item, paths: [...new Set([...last.item.paths, ...paths])] },
      ...identity,
    };
    return { ...state, overlay };
  }
  return appendOverlay(state, {
    layer: "ephemeral",
    item: {
      kind: "media",
      id: identity.eventId ?? `media-${state.overlayVersion + 1}`,
      paths,
    },
    ...identity,
  });
}

function appendStatus(
  state: SessionProjection,
  text: string | null,
  identity: ReturnType<typeof identityOf>,
): SessionProjection {
  if (text === null || text.length === 0) return state;
  const trimmed = text.trim();
  // A user-initiated stop already updates the turn state below. The daemon
  // also emits this lifecycle token as a status event; projecting it would
  // expose internal cancellation bookkeeping as a chat message.
  if (/^interrupted$/i.test(trimmed)) return state;
  if (/^(running|idle|thinking|working|done)\.{0,3}$/i.test(trimmed)) return state;
  if (/(\*\*|^#|^[-*] |`)/.test(trimmed)) return state;
  // Core's agent_status can carry the turn's final answer as its message.
  // That answer stays in the overlay until the next resync makes it
  // canonical, so compare with the newest answer of each list: searching the
  // combined list found the previous turn's canonical answer first, and the
  // live answer was shown twice.
  const probe = normalizeEcho(trimmed).slice(0, 80);
  if (probe.length > 0) {
    for (const entries of [state.overlay, state.canonical]) {
      const assistant = [...entries].reverse().find((entry) => entry.item.kind === "assistant");
      if (assistant?.item.kind === "assistant" &&
        normalizeEcho(assistant.item.text).includes(probe)) return state;
    }
  }
  if (trimmed.length > 200) return state;
  return appendOverlay(state, {
    layer: "ephemeral",
    item: {
      kind: "status",
      id: identity.eventId ?? `status-${state.overlayVersion + 1}`,
      text,
    },
    ...identity,
  });
}

/** Only the daemon-initiated resets get a transcript notice; a rewind or a clear is the user's own action. */
export function compactionNoticeText(reason: string): string | null {
  switch (reason) {
    case "partial_compact":
      return "Context compacted. The daemon summarized older messages to make room; the agent continues from that summary.";
    case "compaction_rollback":
      return "Compaction rolled back. The full history is back.";
    default:
      return null;
  }
}

function appendOverlay(
  state: SessionProjection,
  entry: Omit<ProjectedItem, "overlayVersion">,
): SessionProjection {
  const nextVersion = state.overlayVersion + 1;
  const orderAfterSequence = state.appliedCursor ?? state.snapshotCursor;
  // Item ids are React keys. A row that arrives twice under one id (a turn
  // marker re-reported after a re-adopted turn closed) replaces its earlier
  // self; two live rows with one key made the transcript grow a stale DOM
  // node on every render until a session showed hundreds of them.
  const kept = state.overlay.some((existing) => existing.item.id === entry.item.id)
    ? state.overlay.filter((existing) => existing.item.id !== entry.item.id)
    : state.overlay;
  return {
    ...state,
    overlayVersion: nextVersion,
    overlay: [
      ...kept,
      {
        ...entry,
        ...(entry.sequence === undefined &&
        entry.orderAfterSequence === undefined &&
        orderAfterSequence !== undefined
          ? { orderAfterSequence }
          : {}),
        overlayVersion: nextVersion,
      },
    ],
  };
}

function sweepStatusEchoes(state: SessionProjection): SessionProjection {
  const message = normalizeEcho(state.legacyTurnText);
  const overlay = [...state.overlay];
  for (let index = overlay.length - 2; index >= 0; index -= 1) {
    const entry = overlay[index];
    if (entry?.item.kind !== "status") break;
    if (message.includes(normalizeEcho(entry.item.text))) overlay.splice(index, 1);
  }
  return overlay.length === state.overlay.length ? state : { ...state, overlay };
}

function applyTurnResult(
  state: SessionProjection,
  action: Extract<SessionProjectionAction, { type: "turn_result" }>,
): SessionProjection {
  if (!terminalMatches(state.turn, action.operationId, action.turnId)) return state;
  let next = state;
  if (action.result.stopReason === "completed" && action.result.finalMessage.length > 0) {
    next = applyFinalFallback(next, action.result.finalMessage, action.turnId);
  }
  next = markOverlayToolsDone(next);
  const startedAt = next.turn.startedAt;
  // The terminal marker is a structural turn boundary for narration/media
  // grouping and cold-restart recovery. A stopped marker stays internal and
  // is hidden by Transcript; real failures and completed timing still render.
  next = appendOverlay(next, {
    layer: "ephemeral",
    item: {
      kind: "turn-result",
      id: `turn-result-${action.operationId ?? action.turnId ?? next.overlayVersion + 1}`,
      ok: action.result.stopReason === "completed",
      // Which work ended: a transcript interleaves turns, so this marker can
      // sit after rows belonging to a turn that is still running.
      ...(action.turnId !== undefined ? { turnId: action.turnId } : {}),
      ...(action.operationId !== undefined
        ? { operationId: action.operationId }
        : {}),
      text:
        action.result.stopReason === "completed"
          ? "turn complete"
          : action.result.stopReason === "stopped"
            ? "turn interrupted"
            : "turn errored",
      stopReason: action.result.stopReason,
      ...(action.result.usage !== undefined ? { usage: action.result.usage } : {}),
      ...(startedAt !== undefined
        ? { durationMs: action.receivedAt - startedAt }
        : {}),
    },
    ...(action.turnId !== undefined ? { turnId: action.turnId } : {}),
    ...(next.appliedCursor !== undefined
      ? { orderAfterSequence: next.appliedCursor }
      : {}),
  });
  const outcome =
    action.result.stopReason === "completed"
      ? "completed"
      : action.result.stopReason === "stopped"
        ? "stopped"
        : "failed";
  return {
    ...next,
    legacyTurnText: "",
    turn: terminalTurn(next.turn, {
      ...(action.operationId !== undefined ? { operationId: action.operationId } : {}),
      ...(action.turnId !== undefined ? { turnId: action.turnId } : {}),
      outcome,
      finishedAt: action.receivedAt,
    }),
  };
}

function applyTurnError(
  state: SessionProjection,
  action: Extract<SessionProjectionAction, { type: "turn_error" }>,
): SessionProjection {
  const interrupted = action.message === DAEMON_STOPPED_TURN_NOTICE;
  const followsTerminalResult = interrupted &&
    (state.turn.lastOutcome?.outcome === "failed" || state.turn.lastOutcome?.outcome === "stopped") &&
    ((action.operationId !== undefined && state.turn.lastOutcome.operationId === action.operationId) ||
      (action.turnId !== undefined && state.turn.lastOutcome.turnId === action.turnId));
  if (!terminalMatches(state.turn, action.operationId, action.turnId) && !followsTerminalResult) return state;
  const deadAgent = /no longer running|cannot accept new input/i.test(action.message);
  let next = markUncommittedUserFailed(
    state,
    action.operationId,
    action.clientMessageId,
    action.message,
  );
  next = markOverlayToolsDone(next);
  /*
   * One failure, one line. A send that fails and is retried reports the
   * same daemon string under a new operationId, which used to stack an
   * identical red row per attempt — three copies of the same sentence for
   * a single failed message, on top of the banner that already quotes it.
   */
  const message = deadAgent
    ? "This agent ended unexpectedly. Continuing the conversation in a new session…"
    : action.message;
  if (interrupted && action.turnId !== undefined) {
    const unidentifiedNotice = action.eventId === undefined ? undefined :
      [...next.overlay].reverse().find(entry => entry.turnId === action.turnId &&
        entry.item.kind === "error" && entry.item.transportInterrupted === true &&
        entry.item.continued !== true && entry.eventId === undefined);
    if (unidentifiedNotice !== undefined) {
      return {
        ...next,
        overlay: next.overlay.map(entry => entry === unidentifiedNotice
          ? { ...entry, eventId: action.eventId, interruptionKey: `event:${action.eventId}` }
          : entry),
      };
    }
    const canonicalAborts = next.canonical
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.turnId === action.turnId &&
        entry.item.kind === "error" && entry.item.abortReason !== undefined);
    const match = action.eventId !== undefined
      ? canonicalAborts.find(({ entry }) => entry.eventId === action.eventId)
      : canonicalAborts
          .filter(({ entry }) => entry.interruptionClaimed !== true &&
            entry.item.kind === "error" && entry.item.continued !== true)
          .sort((a, b) => (a.entry.sequence ?? 0) - (b.entry.sequence ?? 0))[0];
    if (match !== undefined) {
      if (match.entry.interruptionClaimed === true ||
        (match.entry.item.kind === "error" && match.entry.item.continued === true)) return state;
      return {
        ...next,
        canonical: next.canonical.map((entry, index) => index === match.index
          ? { ...entry, interruptionClaimed: true }
          : entry),
        legacyTurnText: "",
        turn: terminalTurn(next.turn, {
          ...(action.operationId !== undefined ? { operationId: action.operationId } : {}),
          turnId: action.turnId,
          outcome: "stopped",
          message: action.message,
          finishedAt: action.receivedAt,
        }),
      };
    }
    // A second delivery of a transport notice cannot claim the same durable
    // interruption again. A resumed one is eligible for a later restart.
    if (action.eventId === undefined && canonicalAborts.some(({ entry }) =>
      entry.interruptionClaimed === true && entry.item.kind === "error" &&
      entry.item.continued !== true)) return state;
  }
  // Compare against the last thing the transcript SAID, skipping the
  // optimistic user row the retry just pushed — that row already carries
  // its own failed-delivery marker. An interruption repeats only its own
  // turn's notice: another turn's unpaired notice cannot stand in for it.
  const lastSpoken = [...next.overlay]
    .reverse()
    .find(
      (entry) => entry.item.kind === "error" || entry.item.kind === "status",
    );
  if (
    lastSpoken !== undefined &&
    (lastSpoken.item.kind === "error" || lastSpoken.item.kind === "status") &&
    lastSpoken.item.text === message &&
    (!interrupted || (lastSpoken.item.kind === "error" && lastSpoken.item.continued !== true &&
      lastSpoken.turnId === action.turnId &&
      (action.eventId === undefined || lastSpoken.eventId === action.eventId)))
  ) {
    return {
      ...next,
      legacyTurnText: "",
      turn: terminalTurn(next.turn, {
        ...(action.operationId !== undefined
          ? { operationId: action.operationId }
          : {}),
        ...(action.turnId !== undefined ? { turnId: action.turnId } : {}),
        outcome: interrupted ? "stopped" : "failed",
        message: action.message,
        finishedAt: action.receivedAt,
      }),
    };
  }
  // Every abort of this turn the transcript holds now came before this
  // notice: hydration pairs it only with a newer one.
  const knownAborts = interrupted && action.eventId === undefined && action.turnId !== undefined
    ? next.canonical.flatMap(entry => entry.turnId === action.turnId && entry.item.kind === "error" &&
        entry.item.abortReason !== undefined && entry.sequence !== undefined ? [entry.sequence] : [])
    : [];
  next = appendOverlay(next, {
    layer: "ephemeral",
    ...(interrupted ? { interruptionKey: action.eventId === undefined
      ? `live:${action.turnId ?? action.operationId ?? "unknown"}:${next.connectionGeneration}:${next.overlayVersion + 1}`
      : `event:${action.eventId}` } : {}),
    ...(interrupted && action.eventId !== undefined ? { eventId: action.eventId } : {}),
    ...(knownAborts.length > 0 ? { interruptionAfterSequence: Math.max(...knownAborts) } : {}),
    item: deadAgent
      ? {
          kind: "status",
          id: `turn-error-${action.operationId ?? next.overlayVersion + 1}`,
          text: "This agent ended unexpectedly. Continuing the conversation in a new session…",
        }
      : {
          kind: "error",
          id: interrupted
            ? `turn-error-${action.turnId ?? action.operationId ?? "unknown"}-${next.connectionGeneration}-${next.overlayVersion + 1}`
            : `turn-error-${action.operationId ?? next.overlayVersion + 1}`,
          text: action.message,
          ...(interrupted ? { transportInterrupted: true as const } : {}),
          // Which work failed: a transcript interleaves turns, so a row saying
          // something ended is only evidence about the thing it names.
          ...(action.turnId !== undefined ? { turnId: action.turnId } : {}),
          ...(action.operationId !== undefined
            ? { operationId: action.operationId }
            : {}),
        },
    ...(action.turnId !== undefined ? { turnId: action.turnId } : {}),
    ...(next.appliedCursor !== undefined
      ? { orderAfterSequence: next.appliedCursor }
      : {}),
  });
  return {
    ...next,
    legacyTurnText: "",
    turn: terminalTurn(next.turn, {
      ...(action.operationId !== undefined ? { operationId: action.operationId } : {}),
      ...(action.turnId !== undefined ? { turnId: action.turnId } : {}),
      outcome: interrupted ? "stopped" : "failed",
      message: action.message,
      finishedAt: action.receivedAt,
    }),
  };
}

function markUncommittedUserFailed(
  state: SessionProjection,
  operationId: string | undefined,
  clientMessageId: string | undefined,
  message: string,
): SessionProjection {
  let changed = false;
  const overlay = state.overlay.map((entry) => {
    if (
      entry.layer !== "optimistic" ||
      entry.item.kind !== "user" ||
      entry.item.delivery !== "submitting"
    ) {
      return entry;
    }
    const matches =
      (operationId !== undefined && entry.item.operationId === operationId) ||
      (clientMessageId !== undefined && entry.item.clientMessageId === clientMessageId);
    if (!matches) return entry;
    changed = true;
    return {
      ...entry,
      item: { ...entry.item, delivery: "failed" as const, failure: message },
    };
  });
  return changed ? { ...state, overlay } : state;
}

function applyFinalFallback(
  state: SessionProjection,
  finalMessage: string,
  turnId: string | undefined,
): SessionProjection {
  let turnStart = 0;
  for (let index = state.overlay.length - 1; index >= 0; index -= 1) {
    if (state.overlay[index]?.item.kind === "user") {
      turnStart = index + 1;
      break;
    }
  }
  let segmentStart = turnStart;
  let segmentBoundary: ProjectedItem | undefined;
  for (let index = state.overlay.length - 1; index >= turnStart; index -= 1) {
    const entry = state.overlay[index];
    if (
      entry?.item.kind === "tool" &&
      (turnId === undefined || entry.turnId === undefined || entry.turnId === turnId)
    ) {
      segmentStart = index + 1;
      segmentBoundary = entry;
      break;
    }
  }

  const canonicalFinal = latestCanonicalAssistant(state.canonical, turnId);
  const canonicalIsCurrentSegment =
    canonicalFinal !== undefined &&
    (segmentBoundary === undefined ||
      (canonicalFinal.sequence !== undefined &&
        segmentBoundary.sequence !== undefined &&
        canonicalFinal.sequence >= segmentBoundary.sequence));
  if (
    canonicalFinal?.item.kind === "assistant" &&
    canonicalFinal.item.text === finalMessage &&
    canonicalIsCurrentSegment
  ) {
    return state;
  }

  for (let index = state.overlay.length - 1; index >= segmentStart; index -= 1) {
    const current = state.overlay[index];
    if (current?.item.kind !== "assistant") continue;
    if (
      turnId !== undefined &&
      current.turnId !== undefined &&
      current.turnId !== turnId
    ) continue;
    const streamed = current.item.text;
    if (streamed === finalMessage) return state;
    // A completed legacy result is authoritative for this one active,
    // provisional trailing segment. It never replaces a committed row or
    // any earlier assistant segment around tools.
    if (current.layer === "ephemeral") {
      const overlay = [...state.overlay];
      overlay[index] = {
        ...current,
        layer: "live-committed",
        terminalFallback: true,
        item: { ...current.item, text: finalMessage },
      };
      return { ...state, overlay };
    }
    return appendConflictingTerminalFallback(state, finalMessage, turnId);
  }
  const appended = appendTerminalFallback(state, finalMessage, turnId);
  return canonicalIsCurrentSegment
    ? {
        ...appended,
        needsResync: {
          code: "event_conflict",
          message: "The completed final message differs from the committed transcript.",
        },
      }
    : appended;
}

function appendConflictingTerminalFallback(
  state: SessionProjection,
  finalMessage: string,
  turnId: string | undefined,
): SessionProjection {
  const appended = appendTerminalFallback(state, finalMessage, turnId);
  return {
    ...appended,
    needsResync: {
      code: "event_conflict",
      message: "The completed final message differs from the committed transcript.",
    },
  };
}

function appendTerminalFallback(
  state: SessionProjection,
  finalMessage: string,
  turnId: string | undefined,
): SessionProjection {
  const bufferedIdentity = latestBufferedAssistantIdentity(state, turnId);
  return appendOverlay(state, {
    layer: "live-committed",
    terminalFallback: true,
    ...(state.appliedCursor !== undefined
      ? { orderAfterSequence: state.appliedCursor }
      : {}),
    item: {
      kind: "assistant",
      id: `terminal-assistant-${turnId ?? state.overlayVersion + 1}`,
      text: finalMessage,
      ...(bufferedIdentity?.messageId !== undefined
        ? { messageId: bufferedIdentity.messageId }
        : {}),
      ...(turnId !== undefined ? { turnId } : {}),
    },
    ...(bufferedIdentity ?? {}),
    ...(turnId !== undefined ? { turnId } : {}),
  });
}

function latestBufferedAssistantIdentity(
  state: SessionProjection,
  turnId: string | undefined,
): ReturnType<typeof identityOf> | undefined {
  for (let index = state.hydration.buffered.length - 1; index >= 0; index -= 1) {
    const buffered = state.hydration.buffered[index];
    if (buffered === undefined) continue;
    const event = buffered.envelope.event;
    if (event.type !== "text_delta" && event.type !== "message_committed") {
      continue;
    }
    const eventTurnId = event.turnId ?? buffered.envelope.turnId;
    if (turnId !== undefined && eventTurnId !== turnId) continue;
    return identityOf(event, buffered.envelope);
  }
  return undefined;
}

function latestCanonicalAssistant(
  canonical: readonly ProjectedItem[],
  turnId: string | undefined,
): ProjectedItem | undefined {
  for (let index = canonical.length - 1; index >= 0; index -= 1) {
    const entry = canonical[index];
    if (entry?.item.kind === "user") break;
    if (entry?.item.kind !== "assistant") continue;
    if (turnId === undefined || entry.turnId === turnId) return entry;
  }
  return undefined;
}

/** A completion belongs to one open invocation, never every row with its call id. */
function completeOverlayTool(
  state: SessionProjection,
  event: Extract<UiTurnEvent, { type: "tool_result" }>,
  envelope: LiveEventEnvelope,
): SessionProjection {
  const identity = identityOf(event, envelope);
  // A snapshot can hold this completion already. It still answers the call's
  // open row below, but its attachments stay on the row that holds them.
  const shown = identity.eventId !== undefined && [...state.canonical, ...state.overlay].some(entry =>
    entry.item.kind === "tool" && entry.item.completionEventId === identity.eventId);
  const attachments = shown ? undefined : event.displayAttachments;
  const matchesWork = (entry: ProjectedItem): boolean => {
    if (entry.item.kind !== "tool") return false;
    const turnId = entry.turnId ?? entry.item.turnId;
    const operationId = entry.operationId ?? entry.item.operationId;
    return (identity.turnId === undefined || turnId === undefined || turnId === identity.turnId) &&
      (envelope.operationId === undefined || operationId === undefined || operationId === envelope.operationId) &&
      (identity.sequence === undefined || entry.sequence === undefined || entry.sequence <= identity.sequence);
  };
  let matchIndex = -1;
  for (let index = state.overlay.length - 1; index >= 0; index -= 1) {
    const entry = state.overlay[index];
    if (entry.item.kind === "tool" && entry.item.requestId === event.requestId &&
        entry.item.settled !== true && matchesWork(entry)) {
      matchIndex = index;
      break;
    }
  }
  if (matchIndex >= 0) {
    const overlay = [...state.overlay];
    const entry = overlay[matchIndex];
    if (entry.item.kind !== "tool") return state;
    // A result can supply the turn identity missing from its start event.
    const { approvalDenied: _priorDenial, approvalDeniedStage: _priorStage, ...item } = entry.item;
    overlay[matchIndex] = {
      ...entry,
      ...(entry.turnId === undefined && identity.turnId !== undefined ? { turnId: identity.turnId } : {}),
      ...(entry.operationId === undefined && envelope.operationId !== undefined
        ? { operationId: envelope.operationId } : {}),
      ...(identity.sequence !== undefined ? { completionSequence: identity.sequence } : {}),
      item: {
        ...item,
        // The snapshot names this row display-<completion event>. Taking that
        // id now keeps its attachments mounted when hydration replaces it.
        ...(attachments !== undefined && attachments.length > 0 && identity.eventId !== undefined
          ? { id: `display-${identity.eventId}` }
          : {}),
        state: "done" as const,
        settled: true,
        // The call's own event does not always carry these; the answer to it
        // does. Anything that has to know whose work a call was needs that
        // identity on the row, and this is the last chance to record it.
        ...(item.turnId === undefined && identity.turnId !== undefined
          ? { turnId: identity.turnId }
          : {}),
        ...(item.operationId === undefined && envelope.operationId !== undefined
          ? { operationId: envelope.operationId }
          : {}),
        ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
        ...(event.output !== undefined ? { output: event.output } : {}),
        ...(event.pictures?.length ? { pictures: event.pictures } : {}),
        ...(attachments !== undefined ? { displayAttachments: attachments } : {}),
        ...(event.eventId !== undefined ? { completionEventId: event.eventId } : {}),
        isError: event.isError === true,
        ...(event.isError === true ? {} : { acceptedAnswer: true }),
        ...(event.approvalDenied === true ? { approvalDenied: true } : {}),
        ...(event.approvalDenied === true && event.approvalDeniedStage !== undefined
          ? { approvalDeniedStage: event.approvalDeniedStage }
          : {}),
      },
    };
    return { ...state, overlay };
  }
  if (shown) return state;
  // A session can be opened while the tool is running. Its snapshot has no
  // start row, so the completion is the first visible evidence of the call.
  return appendOverlay(state, {
    layer: "live-committed",
    item: {
      kind: "tool",
      id: `display-${identity.eventId ?? `${event.requestId}-${state.overlayVersion + 1}`}`,
      requestId: event.requestId,
      toolName: event.toolName ?? "Tool",
      state: "done",
      settled: true,
      ...(identity.turnId !== undefined ? { turnId: identity.turnId } : {}),
      ...(envelope.operationId !== undefined ? { operationId: envelope.operationId } : {}),
      ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
      ...(event.output !== undefined ? { output: event.output } : {}),
      ...(event.pictures?.length ? { pictures: event.pictures } : {}),
      ...(event.displayAttachments !== undefined ? { displayAttachments: event.displayAttachments } : {}),
      ...(identity.eventId !== undefined ? { completionEventId: identity.eventId } : {}),
      isError: event.isError === true,
      ...(event.isError === true ? {} : { acceptedAnswer: true }),
      ...(event.approvalDenied === true ? { approvalDenied: true } : {}),
      ...(event.approvalDeniedStage !== undefined ? { approvalDeniedStage: event.approvalDeniedStage } : {}),
    },
    ...identity,
    ...(identity.sequence !== undefined ? { completionSequence: identity.sequence } : {}),
    ...(envelope.operationId !== undefined ? { operationId: envelope.operationId } : {}),
  });
}


/** Spawned-agent telemetry lands on the spawn call's own tool item. */
/** Statuses after which a spawned agent does no further work. */
const TERMINAL_AGENT_STATUS =
  /^(completed|errored|cancelled|failed|closed|idle|killed|stopped|done)$/i;

function mergeAgentStatus(
  state: SessionProjection,
  event: Extract<UiTurnEvent, { type: "agent_status" }>,
  receivedAt: number,
): SessionProjection {
  let changed = false;
  const overlay = state.overlay.map((entry) => {
    if (
      entry.item.kind !== "tool" ||
      entry.item.requestId !== event.requestId
    ) {
      return entry;
    }
    changed = true;
    const prior = entry.item.agent;
    const terminal =
      event.status !== undefined && TERMINAL_AGENT_STATUS.test(event.status);
    return {
      ...entry,
      item: {
        ...entry.item,
        agent: {
          ...prior,
          ...(event.threadId !== undefined ? { threadId: event.threadId } : {}),
          ...(event.status !== undefined ? { status: event.status } : {}),
          ...(event.toolUses !== undefined ? { toolUses: event.toolUses } : {}),
          ...(event.tokens !== undefined ? { tokens: event.tokens } : {}),
          ...(event.nickname !== undefined ? { nickname: event.nickname } : {}),
          ...(event.roleName !== undefined ? { roleName: event.roleName } : {}),
          ...(event.prompt !== undefined ? { prompt: event.prompt } : {}),
          ...(event.provider !== undefined ? { provider: event.provider } : {}),
          ...(event.model !== undefined ? { model: event.model } : {}),
          ...(event.terminalReason !== undefined ? { terminalReason: event.terminalReason } : {}),
          ...(event.result !== undefined ? { result: event.result } : {}),
          ...(event.consentOutcome !== undefined ? { consentOutcome: event.consentOutcome } : {}),
          startedAt: prior?.startedAt ?? receivedAt,
          ...(terminal && prior?.finishedAt === undefined
            ? { finishedAt: receivedAt }
            : {}),
        },
      },
    };
  });
  return changed ? { ...state, overlay } : state;
}

function markOverlayToolsDone(state: SessionProjection): SessionProjection {
  const overlay = state.overlay.map((entry) =>
    entry.item.kind === "tool" && entry.item.state === "running"
      ? { ...entry, item: { ...entry.item, state: "done" as const } }
      : entry,
  );
  return { ...state, overlay };
}

function terminalMatches(
  turn: SessionTurnState,
  operationId: string | undefined,
  turnId: string | undefined,
): boolean {
  if (
    !isTurnBusy(turn) &&
    turn.lastOutcome !== undefined &&
    ((operationId !== undefined && turn.lastOutcome.operationId === operationId) ||
      (turnId !== undefined && turn.lastOutcome.turnId === turnId))
  ) {
    return false;
  }
  if (operationId !== undefined && turn.operationId !== undefined) {
    return operationId === turn.operationId;
  }
  if (turnId !== undefined && turn.turnId !== undefined) return turnId === turn.turnId;
  return true;
}

function terminalTurn(
  current: SessionTurnState,
  outcome: TurnOutcome | undefined,
): SessionTurnState {
  const lastOutcome = outcome ?? current.lastOutcome;
  return {
    phase: lastOutcome?.outcome === "completed" ? "completed" : "idle",
    permissionRequestIds: [],
    elicitationRequestIds: [],
    ...(lastOutcome !== undefined ? { lastOutcome } : {}),
  };
}

function updateBlocker(
  state: SessionProjection,
  kind: "permission" | "elicitation",
  pendingId: string,
  add: boolean,
  identity: TurnIdentity,
): SessionProjection {
  if (add && !turnIdentityMatches(state.turn, identity)) return state;
  const key = kind === "permission" ? "permissionRequestIds" : "elicitationRequestIds";
  const current = state.turn[key];
  if ((!add && !current.includes(pendingId)) || (add && current.includes(pendingId))) {
    return state;
  }
  const nextIds = add
    ? [...current, pendingId]
    : current.filter((id) => id !== pendingId);
  const nextTurn = { ...state.turn, [key]: nextIds };
  return {
    ...state,
    turn: {
      ...nextTurn,
      phase:
        state.turn.phase === "idle" || state.turn.phase === "stopping"
          ? state.turn.phase
          : hasBlockers(nextTurn)
            ? "awaiting_user"
            : "streaming",
    },
  };
}

/** Correlate an event to the locally-owned turn, preferring strongest IDs. */
export function turnIdentityMatches(
  turn: SessionTurnState,
  identity: TurnIdentity,
): boolean {
  if (identity.operationId !== undefined) {
    return turn.operationId === identity.operationId;
  }
  if (identity.clientMessageId !== undefined) {
    return turn.clientMessageId === identity.clientMessageId;
  }
  if (identity.turnId !== undefined) return turn.turnId === identity.turnId;
  return isTurnBusy(turn);
}

function hasBlockers(turn: SessionTurnState): boolean {
  return turn.permissionRequestIds.length > 0 || turn.elicitationRequestIds.length > 0;
}

/** Collapse markdown syntax and whitespace for legacy echo comparison. */
function normalizeEcho(text: string): string {
  return text
    .replace(/[*`_#>\-\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
