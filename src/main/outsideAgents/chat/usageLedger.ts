/**
 * What an outside agent's CLI reported for a chat, turn by turn, summed by
 * the chat host for Session context. Nothing here is estimated: a count the
 * CLI did not give stays out of the sums and marks them as lower bounds.
 *
 * Each turn is split by model. Claude Code and Pi split a turn themselves
 * (`models` on their usage); Codex reports each model call, which goes to
 * the model the chat ran on at that moment; an ACP agent reports the turn,
 * which goes to the session's model. Prompt tokens are counted as Core
 * counts them: with what the provider's cache served and stored.
 */

import type { TranscriptTurnResult } from "../../../shared/types.js";
import type { OutsideChatUsage, ReportedModelUsage, ReportedTokens } from "../../../shared/chatUsage.js";
import type { WireChatTurn } from "../../../shared/chatTurn.js";
import type { OutsideAgentUsage } from "./engine.js";

/** One model's counts within a turn, as reported. */
export interface Tally {
  input?: number;
  output?: number;
  cached?: number;
  cost?: number;
}

/** A turn's counts by model id ("" when the CLI named none). */
export interface TurnCalls {
  readonly byModel: Map<string, Tally>;
  /** The CLI split the turn by model itself: its split is the turn's whole count. */
  split: boolean;
}

interface ModelLedger {
  turns: number;
  input: number;
  output: number;
  cost: number;
  /** Counts that came with a cost, and counts that did not. */
  costed: number;
  costGaps: number;
}

/**
 * The chat's sums. `cacheRows`/`cacheGaps` and `costed`/`costGaps` count
 * the model counts that came with and without a cache count or a cost; only
 * whether they are zero matters.
 */
export interface UsageLedger {
  turns: number;
  counted: number;
  input: number;
  output: number;
  /** A count came with input tokens, with output tokens (a sum nobody reported is never shown as 0). */
  inputSeen: boolean;
  outputSeen: boolean;
  cached: number;
  cacheInput: number;
  cacheRows: number;
  cacheGaps: number;
  cost: number;
  costed: number;
  costGaps: number;
  costSource?: string;
  models: Record<string, ModelLedger>;
  /** The last turn that ended, by model. */
  last?: Array<{ model: string } & Tally>;
  /** The conversation went on where the chat could not count it (the CLI's own screen). */
  uncounted?: boolean;
}

export function emptyLedger(): UsageLedger {
  return { turns: 0, counted: 0, input: 0, output: 0, inputSeen: false, outputSeen: false,
    cached: 0, cacheInput: 0, cacheRows: 0, cacheGaps: 0, cost: 0, costed: 0, costGaps: 0, models: {} };
}

export function newTurnCalls(): TurnCalls {
  return { byModel: new Map(), split: false };
}

const add = (a?: number, b?: number): number | undefined => a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);

function addTally(previous: Tally | undefined, next: Tally): Tally {
  if (previous === undefined) return { ...next };
  const sum: Tally = {};
  for (const key of ["input", "output", "cached", "cost"] as const) {
    const value = add(previous[key], next[key]);
    if (value !== undefined) sum[key] = value;
  }
  return sum;
}

function tally(input?: number, output?: number, cached?: number, cost?: number): Tally {
  return { ...(input !== undefined ? { input } : {}), ...(output !== undefined ? { output } : {}),
    ...(cached !== undefined ? { cached } : {}), ...(cost !== undefined ? { cost } : {}) };
}

const counts = (row: Tally): boolean => row.input !== undefined || row.output !== undefined;
/** A count of nothing spent: it neither needs a cost nor says anything about the cache. */
const empty = (row: Tally): boolean => (row.input ?? 0) === 0 && (row.output ?? 0) === 0;

/**
 * One usage report of a running turn. `model` is what the chat runs on now,
 * for a CLI that does not name the model in its report.
 */
export function countUsage(calls: TurnCalls, usage: OutsideAgentUsage, model: string | null): void {
  if (usage.models !== undefined) {
    // The CLI's own split replaces what was counted per call before it.
    if (!calls.split) { calls.byModel.clear(); calls.split = true; }
    for (const row of usage.models) {
      const next = tally(row.inputTokens, row.outputTokens, row.cachedInputTokens, row.costUsd);
      if (counts(next)) calls.byModel.set(row.model, addTally(calls.byModel.get(row.model), next));
    }
    return;
  }
  if (calls.split) return;
  const next = tally(usage.inputTokens, usage.outputTokens, usage.cachedInputTokens, usage.costUsd);
  if (!counts(next)) return;
  const key = usage.model ?? model ?? "";
  calls.byModel.set(key, addTally(calls.byModel.get(key), next));
}

function rowsOf(calls: TurnCalls | null): Array<{ model: string } & Tally> {
  return calls === null ? [] : [...calls.byModel].filter(([, row]) => counts(row)).map(([model, row]) => ({ model, ...row }));
}

/** A turn ended: its counts join the chat's sums and become the last turn. */
export function recordTurn(ledger: UsageLedger, calls: TurnCalls | null, costSource?: string): void {
  const rows = rowsOf(calls);
  ledger.turns += 1;
  ledger.last = rows;
  if (rows.length === 0) return;
  ledger.counted += 1;
  for (const row of rows) {
    ledger.input += row.input ?? 0;
    ledger.output += row.output ?? 0;
    if (row.input !== undefined) ledger.inputSeen = true;
    if (row.output !== undefined) ledger.outputSeen = true;
    const model = ledger.models[row.model] ??= { turns: 0, input: 0, output: 0, cost: 0, costed: 0, costGaps: 0 };
    model.turns += 1;
    model.input += row.input ?? 0;
    model.output += row.output ?? 0;
    if (row.cached !== undefined) {
      ledger.cached += row.cached;
      ledger.cacheInput += row.input ?? 0;
      ledger.cacheRows += 1;
    } else if (!empty(row)) ledger.cacheGaps += 1;
    if (row.cost !== undefined) {
      ledger.cost += row.cost;
      ledger.costed += 1;
      model.cost += row.cost;
      model.costed += 1;
    } else if (!empty(row)) {
      ledger.costGaps += 1;
      model.costGaps += 1;
    }
  }
  if (rows.some(row => row.cost !== undefined) && costSource !== undefined) ledger.costSource = costSource;
}

/**
 * The sums of a chat saved before the chat host kept them: its token and
 * cost totals (`stored.usage`, which every counted turn added to), its
 * turns and their models (`turnResults`). The cache was not kept then.
 */
export function seedLedger(usage: { inputTokens: number; outputTokens: number; costUsd: number; costTurns: number; turns: number; costSource?: string },
  results: readonly TranscriptTurnResult[], turns: readonly WireChatTurn[] | undefined): UsageLedger {
  const ledger = emptyLedger();
  ledger.turns = Math.max(results.length, usage.turns);
  ledger.counted = usage.turns;
  ledger.input = usage.inputTokens;
  ledger.output = usage.outputTokens;
  ledger.inputSeen = usage.turns > 0;
  ledger.outputSeen = usage.turns > 0;
  ledger.cacheGaps = usage.turns;
  ledger.cost = usage.costUsd;
  ledger.costed = usage.costTurns;
  ledger.costGaps = Math.max(0, usage.turns - usage.costTurns);
  if (usage.costSource !== undefined) ledger.costSource = usage.costSource;
  for (const row of results) {
    if (row.inputTokens === undefined && row.outputTokens === undefined) continue;
    const model = ledger.models[row.model ?? ""] ??= { turns: 0, input: 0, output: 0, cost: 0, costed: 0, costGaps: 0 };
    model.turns += 1;
    model.input += row.inputTokens ?? 0;
    model.output += row.outputTokens ?? 0;
    model.costGaps += 1;
  }
  const last = results.at(-1);
  if (last !== undefined) {
    const kept = turns?.find(turn => turn.id === last.turnId)?.usage;
    const row = tally(last.inputTokens, last.outputTokens, undefined, kept?.costUsd);
    ledger.last = counts(row) ? [{ model: last.model ?? "", ...row }] : [];
  }
  return ledger;
}

function tokensOf(rows: readonly Tally[]): ReportedTokens {
  const sum = (key: keyof Tally, from: readonly Tally[] = rows) => from.reduce((total, row) => total + (row[key] ?? 0), 0);
  const spent = rows.filter(row => !empty(row));
  const costed = spent.length > 0 && spent.every(row => row.cost !== undefined);
  return {
    ...(rows.some(row => row.input !== undefined) ? { input: sum("input") } : {}),
    ...(rows.some(row => row.output !== undefined) ? { output: sum("output") } : {}),
    ...(rows.some(row => row.cached !== undefined) ? { cached: sum("cached") } : {}),
    ...(costed ? { costUsd: sum("cost", spent) } : {}),
  };
}

const size = (row: ReportedTokens): number => (row.input ?? 0) + (row.output ?? 0);

/** The chat's sums as the renderer shows them; `live` is the running turn's counts so far. */
export function chatUsage(ledger: UsageLedger, live: TurnCalls | null): OutsideChatUsage {
  const total: ReportedTokens = ledger.counted === 0 ? {} : {
    ...(ledger.inputSeen ? { input: ledger.input } : {}),
    ...(ledger.outputSeen ? { output: ledger.output } : {}),
    ...(ledger.cacheRows > 0 ? { cached: ledger.cached } : {}),
    ...(ledger.costed > 0 ? { costUsd: ledger.cost } : {}),
  };
  const models: ReportedModelUsage[] = Object.entries(ledger.models).map(([model, row]) => ({
    ...(model.length > 0 ? { model } : {}), turns: row.turns, input: row.input, output: row.output,
    ...(row.costed > 0 && row.costGaps === 0 ? { costUsd: row.cost } : {}),
  }));
  // Tokens no model was named for (turns rolled back before these sums were kept) stay in a row of their own.
  const named = { input: models.reduce((sum, row) => sum + (row.input ?? 0), 0), output: models.reduce((sum, row) => sum + (row.output ?? 0), 0) };
  const rest = { input: Math.max(0, ledger.input - named.input), output: Math.max(0, ledger.output - named.output) };
  if (rest.input + rest.output > 0) {
    const unnamed = models.findIndex(row => row.model === undefined);
    const turns = Math.max(0, ledger.counted - Object.values(ledger.models).reduce((sum, row) => sum + row.turns, 0));
    if (unnamed >= 0) {
      const row = models[unnamed]!;
      models[unnamed] = { turns: row.turns + turns, input: (row.input ?? 0) + rest.input, output: (row.output ?? 0) + rest.output };
    } else models.push({ turns, input: rest.input, output: rest.output });
  }
  models.sort((a, b) => size(b) - size(a));
  const running = rowsOf(live);
  return {
    turns: ledger.turns, counted: ledger.counted, total,
    ...(ledger.cacheRows > 0 ? { cacheInput: ledger.cacheInput } : {}),
    ...(ledger.cacheRows > 0 && ledger.cacheGaps > 0 ? { cachePartial: true as const } : {}),
    ...(ledger.costed > 0 && ledger.costGaps > 0 ? { costPartial: true as const } : {}),
    ...(ledger.costSource !== undefined && ledger.costed > 0 ? { costSource: ledger.costSource } : {}),
    models,
    ...(ledger.last !== undefined ? { last: {
      total: tokensOf(ledger.last),
      models: ledger.last.map(row => ({ ...(row.model.length > 0 ? { model: row.model } : {}), turns: 1, ...tokensOf([row]) })),
    } } : {}),
    ...(running.length > 0 ? { live: tokensOf(running) } : {}),
    ...(ledger.uncounted === true ? { uncounted: true as const } : {}),
  };
}

/** A saved ledger, checked field by field (an older or damaged store loads as none). */
export function validLedger(value: unknown): value is UsageLedger {
  if (value === null || typeof value !== "object") return false;
  const ledger = value as Partial<UsageLedger>;
  const numbers = [ledger.turns, ledger.counted, ledger.input, ledger.output, ledger.cached, ledger.cacheInput,
    ledger.cacheRows, ledger.cacheGaps, ledger.cost, ledger.costed, ledger.costGaps];
  return numbers.every(number => typeof number === "number" && Number.isFinite(number) && number >= 0)
    && typeof ledger.inputSeen === "boolean" && typeof ledger.outputSeen === "boolean"
    && typeof ledger.models === "object" && ledger.models !== null;
}
