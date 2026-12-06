/**
 * Session context for an outside agent's chat (timeline switch on): what its
 * CLI reported, as the chat host summed it, in the panel's rows. A field the
 * CLI never reported is said once ("Not reported"), never filled with a zero
 * or a price made up here. A sum some turns did not report reads "≥".
 */

import type { OutsideChatUsage, PlanWindow, ReportedModelUsage, ReportedTokens } from "../../shared/chatUsage.js";
import { outsideModelLabel } from "../../shared/outsideAgents.js";
import { formatCount } from "./store.js";

export interface UsageRow {
  readonly label: string;
  readonly value: string;
  readonly title?: string;
}

export interface UsageModelRow {
  readonly key: string;
  readonly label: string;
  readonly detail: string;
  readonly value: string;
  readonly title: string;
}

export interface OutsideUsageView {
  /** No turn has ended yet: nothing is known about what the CLI reports. */
  readonly empty: boolean;
  readonly last: { readonly caption: string; readonly title: string; readonly rows: readonly UsageRow[] } | null;
  readonly session: { readonly caption: string; readonly rows: readonly UsageRow[] } | null;
  readonly models: readonly UsageModelRow[];
  /** "Usage by model"'s count: the models the CLI named. */
  readonly modelSummary: string;
  /** Said once for the whole chat: the cache hit rate, and what the CLI never reported. */
  readonly facts: readonly UsageRow[];
  readonly live: string | null;
}

export const NOT_REPORTED = "Not reported";

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;
/** Four places, as Core's costs; an amount below them is not shown as a zero. */
const money = (value: number): string => value > 0 && value < 0.0001 ? "< $0.0001" : `$${value.toFixed(4)}`;

function modelLabel(row: ReportedModelUsage): string {
  return row.model === undefined ? "Model not reported" : outsideModelLabel(row.model);
}

/** One article's rows: only what was reported, and one "Not reported" when no tokens were. */
function tokenRows(tokens: ReportedTokens, options: {
  readonly showCost: boolean; readonly bound?: boolean; readonly cacheBound?: boolean; readonly costBound?: boolean; readonly costTitle?: string;
}): UsageRow[] {
  const at = (bound: boolean | undefined, value: string) => bound === true ? `≥ ${value}` : value;
  if (tokens.input === undefined && tokens.output === undefined) return [{ label: "Tokens", value: NOT_REPORTED }];
  const rows: UsageRow[] = [];
  if (tokens.input !== undefined) rows.push({ label: "Input", value: at(options.bound, formatCount(tokens.input)) });
  if (tokens.cached !== undefined) rows.push({ label: "Cached input", value: at(options.bound || options.cacheBound, formatCount(tokens.cached)) });
  if (tokens.output !== undefined) rows.push({ label: "Output", value: at(options.bound, formatCount(tokens.output)) });
  rows.push({ label: "Total tokens", value: at(options.bound, formatCount((tokens.input ?? 0) + (tokens.output ?? 0))) });
  if (options.showCost && tokens.costUsd !== undefined) {
    rows.push({ label: "Estimated cost", value: at(options.bound || options.costBound, money(tokens.costUsd)),
      ...(options.costTitle !== undefined ? { title: options.costTitle } : {}) });
  }
  return rows;
}

/** The account windows the picker's Usage row shows: the ones whose reset has not passed. */
export function currentPlanWindows(windows: readonly PlanWindow[] | undefined, now: number): readonly PlanWindow[] {
  return (windows ?? []).filter(row => row.resetsAt === undefined || row.resetsAt > now);
}

export function outsideUsageView(usage: OutsideChatUsage | null, options: {
  readonly running: boolean;
  readonly showCost: boolean;
  /** The account windows on show; none after a turn has ended reads "Not reported". */
  readonly windows: readonly PlanWindow[];
}): OutsideUsageView {
  const { running, showCost } = options;
  const live = !running ? null : usage?.live !== undefined && (usage.live.input !== undefined || usage.live.output !== undefined)
    ? `Turn in progress · this turn so far: ${formatCount(usage.live.input ?? 0)} input / ${formatCount(usage.live.output ?? 0)} output tokens`
    : "Turn in progress";
  if (usage === null || usage.turns === 0) {
    return { empty: true, last: null, session: null, models: [], modelSummary: "", facts: [], live };
  }
  const costTitle = usage.costSource;
  const reported = usage.counted > 0;
  const last = usage.last === undefined || !reported ? null : {
    caption: usage.last.models.length === 0 ? "Model not reported" : usage.last.models.map(modelLabel).join(" · "),
    title: usage.last.models.map(row => row.model ?? "Model not reported").join(" · "),
    rows: tokenRows(usage.last.total, { showCost, ...(costTitle !== undefined ? { costTitle } : {}) }),
  };
  const notes = [plural(usage.turns, "turn"), ...(usage.counted < usage.turns && reported ? [`${usage.counted} reported`] : []),
    ...(usage.uncounted === true ? ["lower bound"] : [])];
  const session = {
    caption: notes.join(" · "),
    rows: tokenRows(usage.total, { showCost, bound: usage.uncounted === true, cacheBound: usage.cachePartial === true,
      costBound: usage.costPartial === true, ...(costTitle !== undefined ? { costTitle } : {}) }),
  };
  const models = !reported ? [] : usage.models.map((row, index): UsageModelRow => ({
    key: row.model ?? `unnamed-${index}`,
    label: modelLabel(row),
    // Tokens kept from before the record split them by model have no turns to name.
    detail: row.turns > 0 ? plural(row.turns, "turn") : "",
    value: `${formatCount((row.input ?? 0) + (row.output ?? 0))} tokens${showCost && row.costUsd !== undefined ? ` · ${money(row.costUsd)}` : ""}`,
    title: row.model ?? modelLabel(row),
  }));
  const named = usage.models.filter(row => row.model !== undefined).length;
  const modelSummary = named === 0 ? NOT_REPORTED : plural(named, "model");
  const facts: UsageRow[] = [];
  if (reported) {
    const rate = usage.cacheInput !== undefined && usage.cacheInput > 0 && usage.total.cached !== undefined
      ? usage.total.cached / usage.cacheInput : null;
    facts.push({ label: "Cache hit rate", value: rate === null ? NOT_REPORTED : `${(rate * 100).toFixed(1)}%`,
      ...(rate !== null ? { title: `${formatCount(usage.total.cached ?? 0)} of ${formatCount(usage.cacheInput ?? 0)} input tokens from the cache` } : {}) });
    if (showCost && usage.total.costUsd === undefined) facts.push({ label: "Estimated cost", value: NOT_REPORTED });
    if (options.windows.length === 0) facts.push({ label: "Account usage", value: NOT_REPORTED });
  }
  return { empty: false, last, session, models, modelSummary, facts, live };
}
