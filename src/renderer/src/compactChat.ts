import type { CompactSessionResult } from "../../shared/types.js";
import type { SessionNotice } from "./sessionNotice.js";
import { formatCount, type TranscriptItem } from "./store.js";
import { isCompactionLine } from "./sessionProjection.js";
import { EMPTY_EXTRAS, type SessionExtras } from "./turnExtras.js";
import { buildChatTurns, type ChatTurn } from "./turnModel.js";

/**
 * Compact can help only when Core's conversation holds an earlier finished
 * turn to shrink: one that ended with words or steps of the agent's (done,
 * stopped or interrupted alike). On a chat's first turn, or the first after a
 * compaction line, there is nothing earlier: the request is too large by
 * itself (one huge message), and Core answers "Nothing to compact yet".
 * Retry and Change model stay on that line. Without `turn` it asks about the
 * chat as it stands (the composer's "/" compact): any finished turn since the
 * last compaction line counts.
 */
export function compactCanHelp(items: readonly TranscriptItem[], turns: readonly ChatTurn[], turn?: ChatTurn): boolean {
  const at = new Map(items.map((item, index) => [item.id, index]));
  const start = (candidate: ChatTurn): number => at.get(candidate.user?.id ?? candidate.span[0]?.id ?? candidate.lastItemId) ?? -1;
  let line = -1;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (isCompactionLine(items[index]!)) { line = index; break; }
  }
  const failed = turn === undefined ? Number.POSITIVE_INFINITY : start(turn);
  const leftWork = (earlier: ChatTurn): boolean => earlier.span.some((item) =>
    (item.kind === "assistant" && item.text.trim().length > 0) || item.kind === "tool");
  return turns.some((earlier) => earlier !== turn && earlier.end !== undefined && leftWork(earlier) &&
    start(earlier) > line && start(earlier) < failed);
}

const commandHelps = new WeakMap<readonly TranscriptItem[], { readonly extras: SessionExtras; readonly helps: boolean }>();

/**
 * The composer's "/" compact follows the failed line's rule (the chat look):
 * it is offered only once a turn since the last compaction line finished, so a
 * chat's first turn never offers what Core can only refuse. The answer is kept
 * per transcript: the store hands out one array per chat state, so the turns
 * are built again only when the chat changed.
 */
export function compactCommandCanHelp(items: readonly TranscriptItem[], extras: SessionExtras = EMPTY_EXTRAS): boolean {
  const kept = commandHelps.get(items);
  if (kept?.extras === extras) return kept.helps;
  const helps = compactCanHelp(items, buildChatTurns(items, false, extras, { title: (tool) => tool.toolName }));
  commandHelps.set(items, { extras, helps });
  return helps;
}

/**
 * Compact on a failed line: compact the chat, then Retry the message only once
 * Core compacted it. A turn with no message of the person's (one Core went on
 * with by itself) has nothing to retry: it only compacts. A refusal is handed
 * back for the line to say.
 */
export function compactThenRetry(
  compact: () => Promise<CompactSessionResult>,
  retry?: () => void,
): () => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  return async () => {
    const result = await compact();
    if (!result.ok) return { ok: false, message: result.message };
    retry?.();
    return { ok: true };
  };
}

/** The chat's notice while the composer's "/" compact runs. */
export function compactingNotice(sessionId: string): SessionNotice {
  return { tone: "pending", text: "Compacting the conversation…", sessionId };
}

/** The chat's notice after the composer's "/" compact: there is no failed line to speak on. */
export function compactNotice(sessionId: string, result: CompactSessionResult): SessionNotice {
  if (!result.ok) return { tone: "error", text: result.message, sessionId };
  return {
    tone: "info",
    text: result.tokensBefore !== undefined && result.tokensAfter !== undefined
      ? `Compacted from ${formatCount(result.tokensBefore)} to ${formatCount(result.tokensAfter)} tokens.`
      : "Compacted.",
    sessionId,
  };
}
