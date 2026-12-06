/**
 * Per-turn timing, kept so a reopened session still shows how long each turn
 * took and how fast it ran.
 *
 * The marker the transcript draws is an ephemeral overlay row: it exists
 * while the session is open and is gone the moment it rehydrates from
 * history. The daemon's transcript snapshot carries role, text and ids and
 * nothing about the turn itself, and its `run_terminal_results` table records
 * runs rather than every completed turn, so there is nothing on that side to
 * read back yet. Until the snapshot carries it, the app remembers its own.
 *
 * Anchored on the daemon's sequence rather than a message id: sequences are
 * assigned by the daemon and survive a reload, so a recalled mark lands in
 * exactly the position the live one held.
 */

import type { TurnResultInfo, UsageInfo } from "../../shared/types.js";

export interface TurnMetrics {
  readonly recovery?: { readonly kind: "refused" | "paused"; readonly model?: string };
  readonly usage: import("../../shared/chatTurn.js").TurnUsage;
  readonly durationMs?: number;
  readonly context?: import("./sessionUsage.js").LiveContextMeasurement;
}

export interface TurnMark {
  readonly timeline?: TurnMetrics;
  readonly turnId: string;
  /** Durable sequence this marker sorted after when the turn closed. */
  readonly sequence: number;
  readonly ok: boolean;
  /** Optional for backward compatibility with marks written before outcomes. */
  readonly stopReason?: TurnResultInfo["stopReason"];
  readonly durationMs?: number;
  readonly usage?: UsageInfo;
}

const PREFIX = "agenc-desktop:turn-marks:";

/**
 * Long enough for any conversation someone scrolls back through, small
 * enough that a session's marks stay well inside a localStorage entry.
 */
const MAX_MARKS_PER_SESSION = 500;

function key(sessionId: string): string {
  return `${PREFIX}${sessionId}`;
}

export function readTurnMarks(sessionId: string): readonly TurnMark[] {
  try {
    const raw = window.localStorage.getItem(key(sessionId));
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isTurnMark).map(mark => {
      if (!mark.timeline || validMetrics(mark.timeline)) return mark;
      const { timeline: _invalid, ...legacy } = mark;
      return legacy;
    });
  } catch {
    // Unreadable storage costs the timing line, nothing else.
    return [];
  }
}

export function recordTurnMark(sessionId: string, mark: TurnMark): void {
  if (!isTurnMark(mark)) return;
  try {
    // One mark per turn: a turn that reports twice replaces its own row
    // rather than stacking a second line under the same message.
    const kept = readTurnMarks(sessionId).filter(
      (entry) => entry.turnId !== mark.turnId,
    );
    kept.push(mark);
    const trimmed =
      kept.length > MAX_MARKS_PER_SESSION
        ? kept.slice(kept.length - MAX_MARKS_PER_SESSION)
        : kept;
    window.localStorage.setItem(key(sessionId), JSON.stringify(trimmed));
  } catch {
    // Storage full or unavailable: the live marker still shows.
  }
}

export function forgetTurnMarks(sessionId: string): void {
  try {
    window.localStorage.removeItem(key(sessionId));
  } catch {
    // Nothing to do; the entry outlives the session at worst.
  }
}

function isTurnMark(value: unknown): value is TurnMark {
  if (typeof value !== "object" || value === null) return false;
  const mark = value as Record<string, unknown>;
  return (
    typeof mark.turnId === "string" &&
    mark.turnId.length > 0 &&
    typeof mark.sequence === "number" &&
    Number.isFinite(mark.sequence) &&
    typeof mark.ok === "boolean" &&
    (mark.stopReason === undefined ||
      mark.stopReason === "completed" ||
      mark.stopReason === "errored" ||
      mark.stopReason === "stopped")
  );
}

/** A turn's metrics read back from storage: every number finite and not negative, every mark known. */
export function validMetrics(metrics: TurnMetrics): boolean {
  const usage = metrics.usage;
  const number = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const context = metrics.context;
  const recovery = metrics.recovery;
  return (recovery === undefined || (recovery !== null && ["refused", "paused"].includes(recovery.kind)
      && (recovery.model === undefined || typeof recovery.model === "string")))
    && !!usage && ["reported", "estimated", "missing"].includes(usage.mark)
    && [usage.input, usage.output, usage.cached, usage.reasoning, usage.total, usage.costUsd, metrics.durationMs].every(n => n === undefined || number(n))
    && (context === undefined || (context !== null && number(context.promptTokens) && number(context.totalTokens)
      && [context.cachedInputTokens, context.cacheCreationInputTokens].every(n => n === undefined || number(n))));
}
