import type { PendingPermission, PermissionDecisionPayload, TranscriptSnapshot, TurnResultInfo, UiTurnEvent, UiTurnEventIdentity } from "./types.js";

/** The work Desktop saw. The conversation's messages always come from Core. */
export type WorkEvent = Extract<UiTurnEvent, { type:
  "tool_call" | "tool_result" | "agent_status" | "media" | "status" | "reasoning" | "plan_update" |
  "tool_output" | "turn_changes" | "turn_usage" | "turn_advice" | "stream_failed" | "context_usage"
}> | (UiTurnEventIdentity & { readonly type: "message_start"; readonly messageId: string; readonly sequence: number });

export interface KeptTurnWork {
  readonly turnId: string;
  readonly startedAt: number;
  readonly endedAt: number;
  /** A single record can include the segments on both sides of an interruption. */
  readonly resumed?: true;
  readonly stopReason: TurnResultInfo["stopReason"];
  readonly error?: { readonly message: string; readonly code?: string; readonly retryable?: boolean };
  readonly events: readonly { readonly at: number; readonly event: WorkEvent }[];
  /** The chat look: permission asks the person answered during the turn, for their lines in its fold. */
  readonly asks?: readonly KeptAsk[];
}

/**
 * An answered permission ask as its fold line needs it: the request's ids,
 * tool and target fields (no patch, plan or file text), and the decision
 * without any words the person typed. Questions are never kept.
 */
export interface KeptAsk {
  readonly request: PendingPermission;
  readonly decision: PermissionDecisionPayload;
}

/** Turns Core still shows. Only their kept work can come back: a rewound turn's never does. */
export function shownWorkTurns(snapshot: TranscriptSnapshot): Set<string> {
  const ids = new Set<string>();
  for (const entry of snapshot.entries) if (entry.turnId) ids.add(entry.turnId);
  for (const result of snapshot.turnResults ?? []) ids.add(result.turnId);
  if (snapshot.activeTurn) ids.add(snapshot.activeTurn.turnId);
  return ids;
}

/** Shown turns without a schema 3 row. An explicit schema 3 row owns even its empty list of calls. */
export function missingWorkTurns(snapshot: TranscriptSnapshot): Set<string> {
  const ids = shownWorkTurns(snapshot);
  for (const turn of snapshot.timelineTurns ?? []) ids.delete(turn.turnId);
  return ids;
}

/** Kept work that supplies its turn's calls: Core's transcript has no schema 3 row for the turn. */
export function keptWorkFor(snapshot: TranscriptSnapshot): readonly KeptTurnWork[] {
  if (!snapshot.keptTurnWork?.length) return [];
  const missing = missingWorkTurns(snapshot);
  return snapshot.keptTurnWork.filter(work => missing.has(work.turnId));
}

/**
 * Kept work of a turn whose calls, plan and to-dos Core's schema 3 row supplies.
 * It still holds what schema 3 does not carry: the thinking, what each call
 * printed and returned, and the failure's advice.
 */
export function keptWorkBesideTimeline(snapshot: TranscriptSnapshot): readonly KeptTurnWork[] {
  if (!snapshot.keptTurnWork?.length || !snapshot.timelineTurns?.length) return [];
  const shown = shownWorkTurns(snapshot);
  const owned = new Set(snapshot.timelineTurns.map(turn => turn.turnId));
  return snapshot.keptTurnWork.filter(work => shown.has(work.turnId) && owned.has(work.turnId));
}
