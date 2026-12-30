import { modelRefused } from "../../shared/providerWait.js";
import { isToolDiscovery, RESULT_VERBS, unansweredResult } from "./activityWords.js";
import { asksForTurn, type AskHistory, type TimelineAsk } from "./components/timeline/askHistory.js";
/**
 * Timeline basics (behind AGENC_DESKTOP_TIMELINE=1): which transcript items
 * fold under a turn's "Worked for 1m 12s" line, and which run of tool calls
 * shows as one grouped line while a turn is still going.
 *
 * Pure: it reads the items the projection already made and decides layout
 * only. Nothing here changes what the store holds.
 */

import type { DelegationJobView } from "../../shared/delegation.js";
import { jobsForTurns } from "./delegationJobs.js";
import { isTurnInterruption, type ToolItem, type TranscriptItem } from "./sessionProjection.js";
import { workDuration, turnExtraFor, EMPTY_EXTRAS, type SessionExtras } from "./turnExtras.js";
import {
  buildChatTurns,
  type ChatTurn,
  type ChildPart,
  type ReasoningPart,
  type StepPart,
  type TurnModelCache,
} from "./turnModel.js";

/** One line inside an opened fold or group, in the order it happened. */
export type TimelineStep =
  | { readonly kind: "ask"; readonly id: string; readonly ask: TimelineAsk }
  | { readonly kind: "tool"; readonly id: string; readonly item: ToolItem; readonly part?: StepPart }
  /**
   * One of the agent's own sub-agents, in place of the call that started it
   * (`item`, when the stream had one): its task once, its state and Open.
   */
  | { readonly kind: "child"; readonly id: string; readonly part: ChildPart; readonly item?: ToolItem }
  | { readonly kind: "reasoning"; readonly id: string; readonly part: ReasoningPart }
  | { readonly kind: "note"; readonly id: string; readonly text: string }
  | { readonly kind: "status"; readonly id: string; readonly text: string };

/** The call that started this sub-agent: Core's spawn call, or an outside agent's step for it. */
function spawnedBy(step: TimelineStep, child: ChildPart): step is Extract<TimelineStep, { kind: "tool" }> {
  return step.kind === "tool" && (step.item.requestId === child.callId || step.item.requestId.endsWith(`:step:${child.callId}`));
}

/**
 * Each sub-agent takes the place of the call that started it, so its task is
 * said once. Those whose call is not among `steps` come back as `left`.
 */
export function placeChildren(
  steps: readonly TimelineStep[],
  children: readonly ChildPart[],
): { readonly steps: readonly TimelineStep[]; readonly left: readonly ChildPart[] } {
  if (children.length === 0) return { steps, left: children };
  const left: ChildPart[] = [];
  let placed = steps;
  for (const child of children) {
    const index = placed.findIndex((step) => spawnedBy(step, child));
    if (index < 0) {
      left.push(child);
      continue;
    }
    const spawn = placed[index] as Extract<TimelineStep, { kind: "tool" }>;
    placed = [...placed.slice(0, index), { kind: "child", id: child.id, part: child, item: spawn.item }, ...placed.slice(index + 1)];
  }
  return { steps: placed, left };
}

export interface TimelineFold {
  readonly kind: "fold";
  readonly id: string;
  readonly durationMs?: number;
  readonly steps: readonly TimelineStep[];
}

export interface TimelineGroup {
  readonly kind: "group";
  readonly id: string;
  /** The turn is still running and this is its latest group. */
  readonly live: boolean;
  readonly steps: readonly TimelineStep[];
}

export interface TimelinePlan {
  /** Rendered in place of the item with this id; the item itself folds. */
  readonly blockAt: ReadonlyMap<string, TimelineFold | TimelineGroup>;
  /** Items omitted from their own row, including those shown in a fold or on an end line. */
  readonly hidden: ReadonlySet<string>;
  /** Failed prompts whose delivery reason is already shown by the turn. */
  readonly hiddenSendFailures: ReadonlySet<string>;
  /** Thinking that no fold or group took, drawn just before this item. */
  readonly reasoningAt: ReadonlyMap<string, readonly ReasoningPart[]>;
  /** A turn's cards (plan, changes, pictures, usage, end), drawn before this item. */
  readonly cardsBefore: ReadonlyMap<string, ChatTurn>;
  /** The same, drawn after this item (a turn without an end row). */
  readonly cardsAfter: ReadonlyMap<string, ChatTurn>;
  readonly turns: readonly ChatTurn[];
  readonly asksAfter: ReadonlyMap<string, AskHistory>;
  /** Answered asks and sub-agents of a turn with no work line of its own, folded before its answer. */
  readonly askFoldsBefore: ReadonlyMap<string, TimelineFold>;
  /** The same for a running turn with no answer yet, after its newest item. */
  readonly foldsAfter: ReadonlyMap<string, TimelineFold>;
  readonly unplacedAsks: AskHistory;
  /**
   * Where each turn's Market cards go, by turn id: under the turn's work and above its answer, so the answer the
   * agent writes after the person's yes comes below the card (real test 12 B). `before`: drawn before that item
   * (the answer, or the end row of a turn with none); otherwise after it (a turn still at work).
   */
  readonly marketAt: ReadonlyMap<string, MarketCardPlace>;
}

/** Where a turn's Market cards are drawn: before or after one of its items. */
export interface MarketCardPlace {
  readonly id: string;
  readonly before: boolean;
}

export interface TimelinePlanOptions {
  readonly hasPictures?: (item: TranscriptItem) => boolean;
  readonly asks?: AskHistory;
  /**
   * The item renders something the person must keep seeing (a picture, a
   * display attachment, a denied call, a link card). It never folds.
   */
  readonly keep: (item: TranscriptItem) => boolean;
  /** The plain renderer would already hide this assistant note (activity narration). */
  readonly absorbed: ReadonlySet<string>;
  /** The turn extras of this session (thinking, plans, live output, usage). */
  readonly extras?: SessionExtras;
  readonly cache?: TurnModelCache;
  /** A step's title; ActivityGroup's stepLabel in the app. */
  readonly title?: (item: ToolItem) => string;
  readonly cwd?: string;
  /**
   * Turns already built (an outside agent's chat, outsideTurns.ts). Their
   * spans are these items; the turn model is not run again over them.
   */
  readonly turns?: readonly ChatTurn[];
  /** Delegation jobs and the chat they belong to: each is drawn on the turn that started it. */
  readonly jobs?: { readonly sessionId: string; readonly list: readonly DelegationJobView[] };
}

const EMPTY_PLAN: TimelinePlan = {
  blockAt: new Map(),
  hidden: new Set(),
  hiddenSendFailures: new Set(),
  reasoningAt: new Map(),
  cardsBefore: new Map(),
  cardsAfter: new Map(),
  turns: [],
  asksAfter: new Map(),
  askFoldsBefore: new Map(),
  foldsAfter: new Map(),
  unplacedAsks: [],
  marketAt: new Map(),
};

/** Whether the switch is on. Off unless the app was started with AGENC_DESKTOP_TIMELINE=1. */
export function timelineEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return (window as { agenc?: { timeline?: boolean } }).agenc?.timeline === true;
}

function isCleanEnd(item: Extract<TranscriptItem, { kind: "turn-result" }>): boolean {
  return item.ok && (item.stopReason === undefined || item.stopReason === "completed");
}

function hasText(item: TranscriptItem): boolean {
  return item.kind === "assistant" && item.text.trim().length > 0;
}

/**
 * Splits the transcript into turns and plans each one.
 *
 * A turn runs from a user message to its turn-result row. A cleanly ended
 * turn folds every tool call, interim note and status before its final
 * answer (the last agent message with text, whatever its length). A turn
 * that is running, failed or was stopped does not fold; its runs of tool
 * calls group into one line each instead. Errors, pending and expired asks,
 * kept items and the final answer always stay in the chat. Answered asks
 * from the separate in-memory history join the ended turn's work.
 */
export function timelinePlan(
  items: readonly TranscriptItem[],
  streaming: boolean,
  options: TimelinePlanOptions,
): TimelinePlan {
  if (items.length === 0) return options.asks?.length ? { ...EMPTY_PLAN, unplacedAsks: options.asks } : EMPTY_PLAN;
  const built = options.turns ?? buildChatTurns(items, streaming, options.extras ?? EMPTY_EXTRAS, {
    title: options.title ?? ((item) => item.toolName),
    ...(options.cache !== undefined ? { cache: options.cache } : {}),
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
  });
  const timed = built.map(turn => {
    if (!turn.result || turn.source === "outside") return turn;
    const extra = options.extras && turnExtraFor(options.extras, [turn.result.turnId, turn.id, turn.user?.operationId]);
    const durationMs = turn.result.timeline?.durationMs ?? workDuration(extra, turn.result.durationMs);
    if (durationMs === undefined) return turn;
    return durationMs === turn.result.durationMs ? turn : { ...turn, result: { ...turn.result, durationMs } };
  });
  const turns = options.jobs !== undefined && options.jobs.list.length > 0 ? withJobs(timed, options.jobs.sessionId, options.jobs.list) : timed;
  const blockAt = new Map<string, TimelineFold | TimelineGroup>();
  const hidden = new Set<string>();
  const hiddenSendFailures = new Set<string>();
  // A prompt still awaiting its commit can repeat its operation's error. Keep Continue
  // with an interruption and keep the prompt's Retry for a refusal without an end line.
  const failedPrompts = new Map<string, Extract<TranscriptItem, { kind: "user" }>>();
  for (const item of items) {
    if (item.kind === "user" && item.delivery === "failed" && item.operationId !== undefined) {
      failedPrompts.set(item.operationId, item);
    } else if (item.kind === "error" && failedPrompts.size > 0) {
      const extra = options.extras && turnExtraFor(options.extras, [item.operationId, item.turnId]);
      const operationId = item.operationId ?? extra?.operationId;
      const prompt = operationId === undefined ? undefined : failedPrompts.get(operationId);
      if (prompt === undefined || prompt.failure !== item.text) continue;
      if (isTurnInterruption(item)) hiddenSendFailures.add(prompt.id);
      else if (extra?.error?.code === "PROMPT_FAILED") hidden.add(item.id);
    }
  }
  const reasoningAt = new Map<string, ReasoningPart[]>();
  const cardsBefore = new Map<string, ChatTurn>();
  const cardsAfter = new Map<string, ChatTurn>();
  const asksAfter = new Map<string, AskHistory>();
  const askFoldsBefore = new Map<string, TimelineFold>();
  const foldsAfter = new Map<string, TimelineFold>();
  const placedAsks = new Set<string>();
  const marketAt = new Map<string, MarketCardPlace>();
  for (const turn of turns) {
    marketAt.set(turn.id, marketCardPlace(turn, options));
    const context = turnContext(turn);
    if (turn.source === "core" && turn.end?.state === "interrupted" && turn.end.noticeId !== undefined) hidden.add(turn.end.noticeId);
    const refusal = turn.source === "core" && turn.end?.state === "failed" && turn.end.code === "PROMPT_FAILED" &&
      !modelRefused(turn.end.message) ? turn.end : undefined;
    if (refusal && turn.user?.delivery === "failed" && turn.user.failure === refusal.message) hiddenSendFailures.add(turn.user.id);
    const span = turn.span.filter(item => {
      if (item.kind === "error" && refusal && item.text === refusal.message &&
          (item.operationId === undefined || turn.user?.operationId === undefined || item.operationId === turn.user.operationId)) {
        hidden.add(item.id);
        return false;
      }
      if (item.kind === "error" && turn.end?.state === "failed" && modelRefused(turn.end.message) && modelRefused(item.text)) {
        hidden.add(item.id);
        return false;
      }
      // A reopened turn's failure row (Core's turnFailures, with the code Core
      // recorded) says what its end line says: the line says it once.
      if (item.kind === "error" && item.failureCode !== undefined && turn.source === "core" && turn.result !== undefined &&
          turn.end?.state === "failed" && !isTurnInterruption(item) && item.text.trim() === turn.end.message.trim()) {
        hidden.add(item.id);
        return false;
      }
      if (item.kind !== "tool" || !isToolDiscovery(context.steps.get(item.id)?.tool ?? item.toolName) || options.keep(item)) return true;
      hidden.add(item.id);
      return false;
    });
    const result = turn.result;
    if (result === undefined) {
      // No turn-result: running, or an old snapshot left out the row. Only
      // a running turn groups.
      if (turn.running) planGroups(span, true, options, blockAt, hidden, context);
    } else if (isCleanEnd(result)) {
      planFold(turn, span, result, options, blockAt, hidden, context);
    } else {
      planGroups(span, false, options, blockAt, hidden, context);
    }
    const asks = asksForTurn(options.asks ?? [], turn).filter(ask => !placedAsks.has(ask.id));
    asks.forEach(ask => placedAsks.add(ask.id));
    // An answered ask is history: it goes into the turn's work, folded, while the turn still runs too (owner
    // 2026-11-18: three open "Allowed once" rows under a running turn broke the reply; an answered question too,
    // the same day, in place of the long line it was under the turn). A pending question keeps its card.
    const answered = asks.filter(ask => ask.state === "answered");
    const blocks = turn.span.map(item => item.id).filter(id => blockAt.has(id));
    const unmatched: TimelineStep[] = [];
    for (const ask of answered) {
      const step: TimelineStep = { kind: "ask", id: ask.id, ask };
      const request = ask.request;
      const ids = ["callId" in request ? request.callId : undefined, "requestId" in request ? request.requestId : undefined];
      let matched = false;
      for (const id of blocks) {
        const block = blockAt.get(id)!;
        const index = block.steps.findIndex(s => s.kind === "tool" && !!s.item.requestId && ids.includes(s.item.requestId));
        if (index < 0) continue;
        const placed = [...block.steps];
        placed.splice(index + 1, 0, step);
        blockAt.set(id, { ...block, steps: placed });
        matched = true;
        break;
      }
      if (!matched) unmatched.push(step);
    }
    // The agent's own sub-agents are its work too (product decision, 2026-11-18): each one is a row in place of the call
    // that started it, not a card under the turn.
    let children: readonly ChildPart[] = turn.parts.filter((part): part is ChildPart => part.type === "child");
    for (const id of blocks) {
      if (children.length === 0) break;
      const block = blockAt.get(id)!;
      const placed = placeChildren(block.steps, children);
      if (placed.steps !== block.steps) blockAt.set(id, { ...block, steps: placed.steps });
      children = placed.left;
    }
    unmatched.push(...children.map((part): TimelineStep => ({ kind: "child", id: part.id, part })));
    if (unmatched.length) {
      // A running turn has groups, not a fold: its latest group takes them.
      const id = blocks.find(id => blockAt.get(id)?.kind === "fold") ?? (turn.end === undefined ? blocks.at(-1) : undefined);
      if (id) {
        const fold = blockAt.get(id)!;
        blockAt.set(id, { ...fold, steps: [...fold.steps, ...unmatched] });
      } else {
        const fold: TimelineFold = { kind: "fold", id: `asks-${turn.id}`, steps: unmatched, ...(turn.result?.durationMs !== undefined ? { durationMs: turn.result.durationMs } : {}) };
        const answer = [...turn.span].reverse().find(item => item.kind === "assistant")?.id ?? turn.result?.id;
        // Before the answer, or the end row; a running turn with neither has it under its newest item.
        if (answer !== undefined) askFoldsBefore.set(answer, fold);
        else foldsAfter.set(turn.lastItemId, fold);
      }
    }
    const visible = asks.filter(ask => !answered.includes(ask));
    if (visible.length) asksAfter.set(turn.lastItemId, visible);
    // Thinking no step took is history too: it goes into the turn's work, folded, first (product decision, 2026-11-18:
    // "remove thinking from the top"). A turn with no work shows none; the ticker said "thinking" while it ran.
    const left = [...context.reasoningBefore.values()].flat().filter((part) => !context.placed.has(part.id));
    if (left.length > 0) {
      const blocks = turn.span.map((item) => item.id).filter((id) => blockAt.has(id));
      const target = blocks.find((id) => blockAt.get(id)?.kind === "fold") ?? blocks.at(-1);
      if (target !== undefined) {
        const block = blockAt.get(target)!;
        const thinking: TimelineStep[] = left.map((part) => ({ kind: "reasoning", id: part.id, part }));
        blockAt.set(target, { ...block, steps: [...thinking, ...block.steps] });
      }
    }
    if (hasCards(turn) || (options.hasPictures && turn.span.some(options.hasPictures))) {
      if (result !== undefined) cardsBefore.set(result.id, turn);
      else cardsAfter.set(turn.lastItemId, turn);
    }
  }
  return { blockAt, hidden, hiddenSendFailures, reasoningAt, cardsBefore, cardsAfter, turns, asksAfter, askFoldsBefore, foldsAfter, unplacedAsks: (options.asks ?? []).filter(ask => !placedAsks.has(ask.id)), marketAt };
}

/**
 * A turn's Market cards: before its answer (the last agent text with no more work after it, the answer `planFold`
 * keeps out of the fold), else before its end row, else after its newest item while it works.
 */
function marketCardPlace(turn: ChatTurn, options: TimelinePlanOptions): MarketCardPlace {
  const span = turn.span.filter(item => item.kind !== "user" && item.kind !== "turn-result");
  let final = -1;
  for (let index = span.length - 1; index >= 0; index -= 1) {
    if (hasText(span[index]!)) {
      final = index;
      break;
    }
  }
  if (final >= 0 && span.slice(final + 1).some((item) => item.kind === "tool" && !options.keep(item))) final = -1;
  // A running answer in several messages: the card stays over the first of them.
  while (final > 0 && span[final - 1]!.kind === "assistant") final -= 1;
  if (final >= 0) return { id: span[final]!.id, before: true };
  if (turn.result !== undefined) return { id: turn.result.id, before: true };
  return { id: turn.lastItemId, before: false };
}

/** Each turn with the jobs it started (a new object only where there are some). */
export function withJobs(turns: readonly ChatTurn[], sessionId: string, jobs: readonly DelegationJobView[]): readonly ChatTurn[] {
  const placed = jobsForTurns(jobs, sessionId, turns.map(turn => {
    const items = [...(turn.user ? [turn.user] : []), ...turn.span, ...(turn.result ? [turn.result] : [])];
    const ids: string[] = [];
    for (const item of items) {
      if ("turnId" in item && typeof item.turnId === "string") ids.push(item.turnId);
      if ("operationId" in item && typeof item.operationId === "string") ids.push(item.operationId);
    }
    return { key: turn.lastItemId, ids, callIds: turn.span.flatMap(item => item.kind === "tool" ? [item.requestId] : []) };
  }));
  if (placed.size === 0) return turns;
  return turns.map(turn => {
    const list = placed.get(turn.lastItemId);
    return list === undefined ? turn : { ...turn, jobs: list };
  });
}

/** What a turn shows below its answer. */
export function hasCards(turn: ChatTurn): boolean {
  if (turn.end !== undefined) return true;
  if ((turn.jobs?.length ?? 0) > 0) return true;
  return turn.parts.some((part) => part.type === "plan" || part.type === "changes" ||
    (part.type === "media" && part.origin !== "attached"));
}

interface TurnContext {
  /** Thinking parts, keyed by the item they come before ("end" after all). */
  readonly reasoningBefore: Map<string, ReasoningPart[]>;
  readonly steps: Map<string, StepPart>;
  /** Thinking parts a fold or group took. */
  readonly placed: Set<string>;
}

function turnContext(turn: ChatTurn): TurnContext {
  const reasoningBefore = new Map<string, ReasoningPart[]>();
  const steps = new Map<string, StepPart>();
  let pending: ReasoningPart[] = [];
  for (const part of turn.parts) {
    if (part.type === "reasoning") {
      pending.push(part);
      continue;
    }
    if (part.type === "step") steps.set(part.id, part);
    if ((part.type === "message" && part.role === "agent") || part.type === "step" || part.type === "notice") {
      if (pending.length > 0) reasoningBefore.set(part.id, pending);
      pending = [];
    }
  }
  if (pending.length > 0) {
    // Thinking after everything (a running turn's newest): before the end
    // row, or after the turn's last item.
    reasoningBefore.set(turn.result?.id ?? `after:${turn.lastItemId}`, pending);
  }
  return { reasoningBefore, steps, placed: new Set() };
}

function stepOf(item: TranscriptItem, context?: TurnContext): TimelineStep | null {
  if (item.kind === "tool") {
    const part = context?.steps.get(item.id);
    return { kind: "tool", id: item.id, item, ...(part !== undefined ? { part } : {}) };
  }
  if (item.kind === "assistant" && item.text.trim().length > 0) {
    return { kind: "note", id: item.id, text: item.text.trim() };
  }
  if (item.kind === "status") return { kind: "status", id: item.id, text: item.text };
  return null;
}

/** Items that may fold: everything that is work, not an outcome. */
function foldable(item: TranscriptItem, options: TimelinePlanOptions): boolean {
  if (options.keep(item)) return false;
  return item.kind === "tool" || item.kind === "assistant" || item.kind === "status";
}

function reasoningSteps(context: TurnContext, anchor: string): TimelineStep[] {
  return (context.reasoningBefore.get(anchor) ?? []).map((part) => ({ kind: "reasoning", id: part.id, part }));
}

// A closed turn is immutable. Links or pictures can still change which of
// its rows stay outside the fold. Asks and children are placed afterwards.
const closedFolds = new WeakMap<ChatTurn, { members: readonly TranscriptItem[]; fold: TimelineFold }>();

function foldFor(
  turn: ChatTurn,
  result: Extract<TranscriptItem, { kind: "turn-result" }>,
  members: readonly TranscriptItem[],
  context: TurnContext,
): TimelineFold {
  const prior = closedFolds.get(turn);
  if (prior?.members.length === members.length && members.every((item, i) => item === prior.members[i])) return prior.fold;
  const steps: TimelineStep[] = [];
  for (const item of members) {
    steps.push(...reasoningSteps(context, item.id));
    const step = stepOf(item, context);
    if (step !== null) steps.push(step);
  }
  // Thinking anchored outside the work (before the answer, a kept item or
  // the end) is the turn's last work: it all goes in the fold.
  const inFold = new Set(steps.map((step) => step.id));
  for (const parts of context.reasoningBefore.values()) {
    for (const part of parts) {
      if (!inFold.has(part.id)) steps.push({ kind: "reasoning", id: part.id, part });
    }
  }
  const fold: TimelineFold = {
    kind: "fold", id: `fold-${result.id}`, steps,
    ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
  };
  closedFolds.set(turn, { members, fold });
  return fold;
}

function planFold(
  turn: ChatTurn,
  span: readonly TranscriptItem[],
  result: Extract<TranscriptItem, { kind: "turn-result" }>,
  options: TimelinePlanOptions,
  blockAt: Map<string, TimelineFold | TimelineGroup>,
  hidden: Set<string>,
  context: TurnContext,
): void {
  let final = -1;
  for (let index = span.length - 1; index >= 0; index -= 1) {
    if (hasText(span[index]!)) {
      final = index;
      break;
    }
  }
  // Text followed by more tool calls was narration, not the answer.
  if (final >= 0 && span.slice(final + 1).some((item) => item.kind === "tool" && !options.keep(item))) {
    final = -1;
  }
  // With no answer at all, the whole turn is work.
  const work = final < 0 ? span : span.slice(0, final);
  const members = work.filter(item => foldable(item, options));
  if (!members.some(item => item.kind === "tool")) return;
  const fold = foldFor(turn, result, members, context);
  blockAt.set(members[0]!.id, fold);
  for (const item of members) hidden.add(item.id);
  for (const step of fold.steps) if (step.kind === "reasoning") context.placed.add(step.id);
}

function planGroups(
  span: readonly TranscriptItem[],
  running: boolean,
  options: TimelinePlanOptions,
  blockAt: Map<string, TimelineFold | TimelineGroup>,
  hidden: Set<string>,
  context: TurnContext,
): void {
  const groups: { members: TranscriptItem[]; steps: TimelineStep[] }[] = [];
  let current: { members: TranscriptItem[]; steps: TimelineStep[] } | null = null;
  // Notes the plain renderer shows break a group; absorbed narration joins it.
  let trailing: TranscriptItem[] = [];
  for (const item of span) {
    const isTool = item.kind === "tool" && !options.keep(item);
    const joins =
      current !== null &&
      ((item.kind === "assistant" && (options.absorbed.has(item.id) || !hasText(item))) ||
        (item.kind === "status" && !options.keep(item)));
    if (isTool) {
      if (current === null) {
        current = { members: [], steps: [] };
        groups.push(current);
      }
      for (const pending of trailing) {
        current.members.push(pending);
        current.steps.push(...reasoningSteps(context, pending.id));
        const step = stepOf(pending, context);
        if (step !== null) current.steps.push(step);
      }
      trailing = [];
      current.members.push(item);
      current.steps.push(...reasoningSteps(context, item.id));
      current.steps.push(stepOf(item, context)!);
      continue;
    }
    if (joins) {
      trailing.push(item);
      continue;
    }
    current = null;
    trailing = [];
  }
  groups.forEach((group, index) => {
    const first = group.members[0]!;
    blockAt.set(first.id, {
      kind: "group",
      id: `group-${first.id}`,
      live: running && index === groups.length - 1,
      steps: group.steps,
    });
    for (const member of group.members) hidden.add(member.id);
    for (const step of group.steps) if (step.kind === "reasoning") context.placed.add(step.id);
  });
}

/** The agent's own to-do and plan tools; the ticker skips them too. */
const PLAN_TOOLS = /^(TodoWrite|TaskUpdate|TaskCreate|update_plan|todo_write)$/i;

/** Counted actions, in the ticker's own words, turned past tense. */
const SUMMARY_WORDS: Readonly<Record<string, readonly [string, string, string]>> = {
  "running commands": ["ran", "command", "commands"],
  "reading context": ["read", "file", "files"],
  "editing files": ["edited", "file", "files"],
  "writing files": ["wrote", "file", "files"],
  searching: ["searched", "time", "times"],
  "fetching sources": ["fetched", "source", "sources"],
  browsing: ["browsed", "page", "pages"],
  "coordinating agents": ["ran", "agent", "agents"],
  "creating media": ["made", "media file", "media files"],
  "waiting for results": ["waited", "time", "times"],
  "transcribing audio": ["transcribed", "recording", "recordings"],
  "waiting for input": ["asked", "question", "questions"],
  working: ["used", "tool", "tools"],
};

/**
 * The answer to a call of a tool the chat does not have, bare or in the envelope AgenC's own agent keeps it in.
 * It never ran, whatever its name; "1 failed" says it.
 */
const NOT_OFFERED = /^\s*(?:\{"tool_use_id":"[^"]*","is_error":true,"content":")?(?:<tool_use_error>)?(?:Error: )?No such tool available\b/;

/**
 * "Ran 2 commands, read 3 files, edited 1 file". Plan updates read "updated
 * the plan" once, however often they ran. `verbOf` is the ticker's verb.
 * `agents` counts sub-agents that came without a call of their own. A write,
 * edit or read that failed is not counted: "1 failed" says it. Nor is one the
 * runtime never answered (the turn was cut short while it waited or ran): it
 * reads "did not finish writing 1 file", and one still running is not counted.
 */
export function stepSummary(
  tools: readonly ToolItem[],
  verbOf: (toolName: string) => string,
  agents = 0,
): string {
  const counts = new Map<string, number>();
  const unfinished = new Map<string, number>();
  if (agents > 0) counts.set("coordinating agents", agents);
  let planned = false;
  for (const tool of tools) {
    if (tool.isError === true && NOT_OFFERED.test(tool.output ?? "")) continue;
    const verb = PLAN_TOOLS.test(tool.toolName) ? "planning" : verbOf(tool.toolName);
    if (verb === "planning") {
      planned = true;
      continue;
    }
    const key = SUMMARY_WORDS[verb] !== undefined ? verb : "working";
    if (unansweredResult(tool, key)) {
      unfinished.set(key, (unfinished.get(key) ?? 0) + 1);
      continue;
    }
    if (RESULT_VERBS.has(key) && (tool.settled !== true || tool.isError === true || tool.approvalDenied === true)) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [verb, count] of counts) {
    const [past, one, many] = SUMMARY_WORDS[verb]!;
    parts.push(`${past} ${count} ${count === 1 ? one : many}`);
  }
  for (const [verb, count] of unfinished) {
    const [, one, many] = SUMMARY_WORDS[verb]!;
    parts.push(`did not finish ${verb.split(" ")[0]} ${count} ${count === 1 ? one : many}`);
  }
  if (planned) parts.push("updated the plan");
  if (parts.length === 0) return "";
  const text = parts.join(", ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** "Worked for 1m 12s", or "Worked" when the turn's time is unknown. */
export function workedLabel(durationMs: number | undefined, format: (ms: number) => string): string {
  return durationMs === undefined ? "Worked" : `Worked for ${format(durationMs)}`;
}
