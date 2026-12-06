/**
 * Timeline-only history of a chat's asks. It lives in memory; an answered
 * permission ask of a Core turn also goes into that turn's kept record in the
 * main process (`coreTurnHistory.ts`), as its request's target and the
 * decision only, and comes back on a reopen (`restoreAnsweredAsks`). No
 * question's answer, plan, patch or typed reason is written to storage.
 */
import { useSyncExternalStore } from "react";
import type { ElicitationResponsePayload, IpcEvent, PendingElicitation, PendingPermission, PermissionDecisionPayload } from "../../../../shared/types.js";
import type { ChatTurn } from "../../turnModel.js";
import { coreSessionAnswer, coreSessionGrant } from "../../coreSessionGrant.js";
import { isOutsideChatId } from "../../../../shared/outsideAgents.js";
import { askEndedWithoutAnswer, SKIPPED_IN_DESKTOP } from "../../../../shared/askOutcome.js";
import type { KeptAsk } from "../../../../shared/coreTurnWork.js";

export interface TimelineAsk {
  readonly id: string;
  readonly request: PendingPermission | PendingElicitation;
  readonly type: "permission" | "question";
  readonly anchor?: string;
  readonly state: "pending" | "answered" | "expired";
  readonly answer?: string;
  readonly reason?: string;
  readonly sending?: boolean;
  readonly error?: string;
}
export type AskHistory = readonly TimelineAsk[];
export interface AskActions {
  readonly permission: (id: string, decision: PermissionDecisionPayload) => void;
  readonly question: (id: string, response: ElicitationResponsePayload) => void;
}
export const EMPTY_ASKS: AskHistory = [];
export function isQuestionAsk(ask: TimelineAsk): boolean {
  return ask.type === "question" || (ask.request as PendingPermission).toolName === "AskUserQuestion";
}
export function permissionAnswer(decision: PermissionDecisionPayload): string {
  if (decision.behavior === "deny") return decision.reason === SKIPPED_IN_DESKTOP ? "Skipped" : "Denied";
  if (decision.exitPlan) return decision.exitPlan.action === "approve" ? "Approved plan" : "Keep planning";
  if (decision.askUserQuestionInput) {
    const answers = (decision.askUserQuestionInput as { answers?: Record<string, unknown> }).answers;
    return answers ? Object.entries(answers).map(([q, a]) => `${q} ${String(a)}`).join("; ") : "Answered";
  }
  return decision.scope === "session" ? "Allowed for this session" : decision.scope === "agent" ? "Allowed for this agent" : "Allowed once";
}
export function questionAnswer(request: PendingElicitation, response: ElicitationResponsePayload): string {
  if (response === null) return "No answer";
  if (response.kind === "mcp") return response.action === "accept" ? "Answered" : "Dismissed";
  return (request.questions ?? []).map(q => {
    const value = Object.hasOwn(response.answers, q.id) ? response.answers[q.id] : "";
    return `${q.question} ${value ? q.isSecret ? "Hidden answer" : value : "Skipped"}`;
  }).join("; ");
}
/** A Core chat's session answer says what Core's grant covered, as its button did. */
function answerFor(ask: TimelineAsk, decision: PermissionDecisionPayload): string {
  const request = ask.request as PendingPermission;
  const core = ask.type === "permission" && decision.behavior === "allow" && decision.scope === "session" &&
    request.goalRun === undefined && request.kind === undefined &&
    !isOutsideChatId(request.sessionId) && !isOutsideChatId(request.subAgent?.sessionId) &&
    decision.exitPlan === undefined && decision.askUserQuestionInput === undefined;
  return core ? coreSessionAnswer(coreSessionGrant(request)) : permissionAnswer(decision);
}
function sameTurn(ask: TimelineAsk, ids: { turnId?: string; operationId?: string; clientMessageId?: string }): boolean {
  const keys = ["turnId", "operationId", "clientMessageId"] as const;
  const shared = keys.filter(key => ids[key] !== undefined && ask.request[key] !== undefined);
  return shared.length === 0 || shared.every(key => ids[key] === ask.request[key]);
}
const STOPPING = "This turn is stopping.";
const ENDED = "This turn ended before you answered.";
/** The turn's end, which settles what "stopping" said while it was on its way. */
function endsTurn(event: IpcEvent, ask: TimelineAsk): boolean {
  if ((event.kind === "turn-result" || event.kind === "turn-error") && event.sessionId === ask.request.sessionId) return sameTurn(ask, event);
  return event.kind === "turn-event" && event.sessionId === ask.request.sessionId && event.event.type === "stream_failed" && sameTurn(ask, event);
}
export function reduceAskHistory(state: AskHistory, event: IpcEvent, anchor?: string): AskHistory {
  if (event.kind === "permission-request" || event.kind === "elicitation-request") {
    const request = event.kind === "permission-request" ? event.permission : event.elicitation;
    if (state.some(ask => ask.id === request.pendingId)) return state;
    return [...state, { id: request.pendingId, request, type: event.kind === "permission-request" ? "permission" : "question", state: "pending", ...(anchor ? { anchor } : {}) }];
  }
  let changed = false;
  const next = state.map((ask): TimelineAsk => {
    const update = (fields: Partial<TimelineAsk>): TimelineAsk => { changed = true; return { ...ask, ...fields }; };
    // Stopping is a moment, not an outcome: once the turn has ended, the card says so.
    if (ask.state === "expired" && ask.reason === STOPPING && endsTurn(event, ask)) return update({ reason: ENDED });
    if (ask.state !== "pending") return ask;
    if (event.kind === "permission-response-error" && event.pendingId === ask.id) return update({ sending: false, error: event.message });
    if (event.kind === "permission-resolved" && event.pendingId === ask.id) {
      const ended = askEndedWithoutAnswer(event.decision);
      const reason = /turn ended/i.test(event.decision.behavior === "deny" ? event.decision.reason ?? "" : "") ? ENDED : "This request is no longer active.";
      return update(ended ? { state: "expired", reason } : { state: "answered", answer: answerFor(ask, event.decision) });
    }
    if (event.kind === "elicitation-resolved" && event.pendingId === ask.id) {
      return update(ask.answer ? { state: "answered" } : { state: "expired", reason: "This question is no longer active." });
    }
    let reason: string | undefined;
    // An outside agent's chat runs in this app, not in Core: Core's connection does not end its asks.
    if (event.kind === "daemon-status" && event.status !== "connected" && !isOutsideChatId(ask.request.sessionId)) reason = "The connection ended.";
    if (event.kind === "session-observer-invalidated" && event.sessionId === ask.request.sessionId) reason = "The agent is no longer connected.";
    if (endsTurn(event, ask)) reason = ENDED;
    if (event.kind === "turn-state" && event.turn.sessionId === ask.request.sessionId && event.turn.phase === "stopping" && sameTurn(ask, event.turn)) reason = STOPPING;
    return reason ? update({ state: "expired", reason }) : ask;
  });
  return changed ? next : state;
}
export function asksForTurn(asks: AskHistory, turn: ChatTurn): AskHistory {
  const items = [...(turn.user ? [turn.user] : []), ...turn.span, ...(turn.result ? [turn.result] : [])];
  return asks.filter(ask => {
    const keys = ["turnId", "operationId", "clientMessageId"] as const;
    for (const key of keys) {
      if (ask.request[key] === undefined) continue;
      const known = items.filter(item => key in item && (item as unknown as Record<string, unknown>)[key] !== undefined);
      if (known.length) return known.some(item => (item as unknown as Record<string, unknown>)[key] === ask.request[key]);
    }
    return ask.anchor !== undefined && items.some(item => item.id === ask.anchor);
  });
}
let history: AskHistory = EMPTY_ASKS;
const listeners = new Set<() => void>();
function publish(next: AskHistory): void { if (next !== history) { history = next; listeners.forEach(fn => fn()); } }
// A request can race its terminal event over IPC. Remember terminal identities
// so a late packet cannot put live buttons back on a turn that already ended.
const terminalEvents = new Map<string, IpcEvent[]>();
export function observeAskEvent(event: IpcEvent, anchor?: string): void {
  if (event.kind === "turn-result" || event.kind === "turn-error") {
    const events = terminalEvents.get(event.sessionId) ?? [];
    terminalEvents.set(event.sessionId, [...events.slice(-63), event]);
  }
  let next = reduceAskHistory(history, event, anchor);
  const request = event.kind === "permission-request" ? event.permission : event.kind === "elicitation-request" ? event.elicitation : undefined;
  // A restored request is one Core holds now for a turn this app does not own.
  // Core can continue a turn after a restart under the turn id that ended
  // here when the daemon stopped, so that earlier end does not settle it.
  if (request && !(event.kind === "permission-request" && event.permission.restored === true)) {
    for (const terminal of terminalEvents.get(request.sessionId) ?? []) {
      if (terminal.kind !== "turn-result" && terminal.kind !== "turn-error") continue;
      const keys = ["turnId", "operationId", "clientMessageId"] as const;
      if (keys.some(key => request[key] !== undefined && request[key] === terminal[key])) next = reduceAskHistory(next, terminal);
    }
  }
  publish(next);
}
export function beginAskAnswer(id: string, response?: ElicitationResponsePayload): boolean {
  const ask = history.find(item => item.id === id);
  if (!ask) return true;
  if (ask.state !== "pending" || ask.sending) return false;
  publish(history.map(item => item !== ask ? item : { ...item, sending: true, ...(response !== undefined && item.type === "question" ? { answer: questionAnswer(item.request as PendingElicitation, response) } : {}) }));
  return true;
}
export function failAskAnswer(id: string, message: string): void {
  publish(history.map(item => item.id !== id || item.state !== "pending" ? item : { ...item, sending: false, answer: "", error: message }));
}
/**
 * A reopened chat's answered asks, from its turns' kept records: each goes
 * through the same steps as when it was answered, so its line reads as it did.
 * Asks already in the history stay as they are.
 */
export function withRestoredAsks(state: AskHistory, asks: readonly KeptAsk[]): AskHistory {
  let next = state;
  for (const { request, decision } of asks) {
    if (next.some(ask => ask.id === request.pendingId)) continue;
    const answered = reduceAskHistory(reduceAskHistory(EMPTY_ASKS, { kind: "permission-request", permission: request }),
      { kind: "permission-resolved", pendingId: request.pendingId, decision });
    if (answered[0]?.state === "answered") next = [...next, answered[0]];
  }
  return next;
}
export function restoreAnsweredAsks(asks: readonly KeptAsk[]): void {
  publish(withRestoredAsks(history, asks));
}
/** Rollback: the chat was taken back; its answered asks went with their turns. Pending ones stay. */
export function forgetAnsweredAsks(sessionId: string): void {
  publish(history.filter(ask => ask.request.sessionId !== sessionId || ask.state === "pending"));
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function useAskHistory(sessionId: string | undefined, enabled: boolean): AskHistory {
  const all = useSyncExternalStore(subscribe, () => history, () => EMPTY_ASKS);
  return enabled ? all.filter(ask => ask.request.sessionId === sessionId) : EMPTY_ASKS;
}
