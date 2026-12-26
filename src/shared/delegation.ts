/**
 * Work a chat hands to another agent, as a Market job (behind
 * AGENC_DESKTOP_TIMELINE=1). The job is Desktop's own record: the wallet has
 * no job whose provider is the person's own agent, so the record is kept
 * here, worded and budgeted the way Market words and budgets a hire.
 *
 * Jobs form a tree: a job a person's chat started has no parent job; a job
 * its child chat started has that job as its parent. Every node knows the
 * chat and turn that asked for it, so the turn model can draw it there.
 *
 * Pure data and pure functions: shared by the main process and the renderer.
 */

import { agentLabel, isOutsideAgentId, type OutsideAgentId } from "./outsideAgents.js";

/** Who does the work: a Core chat, or one of the person's own outside agents. */
export type DelegateAgent = "agenc" | OutsideAgentId;

export function isDelegateAgent(value: unknown): value is DelegateAgent {
  return value === "agenc" || isOutsideAgentId(value);
}

export function delegateAgentLabel(agent: DelegateAgent): string {
  return agent === "agenc" ? "AgenC" : agentLabel(agent);
}

/**
 * Where a job is.
 * needs_approval -> declined | starting -> working -> delivered | failed | cancelled | over_cap
 */
export type DelegationState =
  | "needs_approval"
  | "declined"
  | "starting"
  | "working"
  | "delivered"
  | "failed"
  | "cancelled"
  | "over_cap";

export const ENDED_STATES: ReadonlySet<DelegationState> = new Set(["declined", "delivered", "failed", "cancelled", "over_cap"]);

export function isEnded(state: DelegationState): boolean {
  return ENDED_STATES.has(state);
}

/** What the child's runs cost, as its agent said. "missing": nobody said; never shown as 0. */
export interface DelegationSpend {
  readonly usd: number;
  readonly mark: "reported" | "estimated" | "missing";
}

export interface DelegationChangedFile {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly op: "add" | "update" | "delete";
}

/** What came back: the child's last answer and its worktree's changes. */
export interface DelegationResult {
  readonly text: string;
  readonly files: readonly DelegationChangedFile[];
  /** Unified diff of the worktree against where it started, bounded. */
  readonly diff?: string;
  readonly diffCut?: boolean;
}

/** What the person did with the changes. Nothing is brought in by itself. */
export type DelegationChangesState = "none" | "waiting" | "brought_in" | "discarded";

export interface DelegationJobView {
  readonly id: string;
  /** The job whose chat asked for this one; null when a person's chat did. */
  readonly parentJobId: string | null;
  /** The chat and turn that asked, and the tool call (Core's tool use id) when known. */
  readonly parentSessionId: string;
  readonly parentTurnId: string | null;
  readonly parentCallId: string | null;
  /** The child's own chat, once it exists. */
  readonly childSessionId: string | null;
  readonly agent: DelegateAgent;
  readonly text: string;
  /** The price cap, in US cents. */
  readonly capCents: number;
  /** The Market agent that pays, and its name. */
  readonly payerAgentId: string;
  readonly payerName: string;
  readonly state: DelegationState;
  /** One plain sentence about the state. */
  readonly stateText: string;
  readonly spend: DelegationSpend;
  readonly worktree: string | null;
  readonly branch: string | null;
  readonly result: DelegationResult | null;
  readonly changes: DelegationChangesState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly endedAt: number | null;
}

// ---------------------------------------------------------------------------
// The tree

/** The jobs directly under `jobId`. */
export function childrenOf(jobs: readonly DelegationJobView[], jobId: string): DelegationJobView[] {
  return jobs.filter(job => job.parentJobId === jobId);
}

/** Every job under `jobId`, deepest first (the order to stop them in). */
export function descendantsOf(jobs: readonly DelegationJobView[], jobId: string): DelegationJobView[] {
  const out: DelegationJobView[] = [];
  const seen = new Set<string>([jobId]);
  const walk = (id: string): void => {
    for (const child of childrenOf(jobs, id)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      walk(child.id);
      out.push(child);
    }
  };
  walk(jobId);
  return out;
}

/** The job a child chat belongs to, if it is one. */
export function jobOfChild(jobs: readonly DelegationJobView[], sessionId: string): DelegationJobView | undefined {
  return jobs.find(job => job.childSessionId === sessionId);
}

/** The person's chat at the top of a job's tree, and the turn there that started it. */
export function rootOf(jobs: readonly DelegationJobView[], job: DelegationJobView): DelegationJobView {
  const byId = new Map(jobs.map(item => [item.id, item]));
  let current = job;
  const seen = new Set<string>();
  while (current.parentJobId !== null && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = byId.get(current.parentJobId);
    if (parent === undefined) break;
    current = parent;
  }
  return current;
}

/** A job's own spend plus everything under it. The mark is the weakest one in the tree. */
export function treeSpend(jobs: readonly DelegationJobView[], jobId: string): DelegationSpend {
  const own = jobs.find(job => job.id === jobId);
  const all = [...(own !== undefined ? [own] : []), ...descendantsOf(jobs, jobId)];
  const usd = all.reduce((sum, job) => sum + job.spend.usd, 0);
  const marks = all.map(job => job.spend.mark);
  const mark = marks.includes("missing") ? "missing" : marks.includes("estimated") ? "estimated" : "reported";
  return { usd, mark: all.length === 0 ? "missing" : mark };
}

/** How deep a job sits (0: a person's chat asked for it). */
export function depthOf(jobs: readonly DelegationJobView[], job: DelegationJobView): number {
  const byId = new Map(jobs.map(item => [item.id, item]));
  let depth = 0;
  let current: DelegationJobView | undefined = job;
  while (current?.parentJobId != null && depth < 64) {
    current = byId.get(current.parentJobId);
    depth += 1;
  }
  return depth;
}

// ---------------------------------------------------------------------------
// The paying agent's budget

/** Highest price cap a delegation may have. */
export const MAX_CAP_CENTS = 2_000;
/** How deep a tree may grow (a child's child's child). */
export const MAX_DEPTH = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface PayerBudget {
  readonly agentId: string;
  readonly name: string;
  /** What the agent may spend on its own each day (US cents). Zero: it asks every time. */
  readonly budgetCents: number;
  /** Practice money or a stub: delegation works. Real money: refused for now. */
  readonly practice: boolean;
}

export type BudgetDecision =
  | { readonly kind: "run"; readonly committedCents: number }
  | { readonly kind: "ask"; readonly committedCents: number; readonly reason: string }
  | { readonly kind: "refuse"; readonly message: string };

/**
 * What a job holds against the budget: its cap while it may still spend, then its spend. An ended job whose cost nobody
 * reported keeps its cap: it may have spent all of it. One whose chat never began has spent nothing.
 */
export function committedCents(job: DelegationJobView): number {
  if (job.state === "declined") return 0;
  if (!isEnded(job.state)) return job.capCents;
  const cents = Math.ceil(job.spend.usd * 100);
  if (job.spend.mark !== "missing" && Number.isFinite(cents)) return cents;
  return job.childSessionId === null ? 0 : job.capCents;
}

/**
 * Whether a new job may start on its own, must ask the person, or cannot be
 * made. The paying agent's rule is Market's: up to its daily budget it acts on
 * its own; past it, or with a budget of zero, it asks.
 */
export function decideBudget(
  jobs: readonly DelegationJobView[],
  payer: PayerBudget,
  capCents: number,
  now: number,
): BudgetDecision {
  if (!payer.practice) {
    return { kind: "refuse", message: "Handing work to another agent works with practice money only for now. Switch Market to practice money to try it." };
  }
  if (!Number.isFinite(capCents) || capCents < 1) return { kind: "refuse", message: "Give the job a price cap of at least $0.01." };
  if (capCents > MAX_CAP_CENTS) return { kind: "refuse", message: `A job's price cap can be at most ${usd(MAX_CAP_CENTS)}.` };
  const committed = jobs
    .filter(job => job.payerAgentId === payer.agentId && now - job.createdAt < DAY_MS)
    .reduce((sum, job) => sum + committedCents(job), 0);
  if (payer.budgetCents <= 0) {
    return { kind: "ask", committedCents: committed, reason: `${payer.name} asks you every time.` };
  }
  if (committed + capCents > payer.budgetCents) {
    return { kind: "ask", committedCents: committed,
      reason: `Above what ${payer.name} may spend on its own today (${usd(Math.max(0, payer.budgetCents - committed))} left of ${usd(payer.budgetCents)}).` };
  }
  return { kind: "run", committedCents: committed };
}

/** Cents as dollars, the panel's way: $0.50, $12, $1,250. */
export function usd(cents: number): string {
  const whole = cents % 100 === 0;
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** A spend as the card shows it. */
export function spendText(spend: DelegationSpend): string {
  if (spend.mark === "missing") return "Cost not reported";
  const amount = spend.usd < 0.01 && spend.usd > 0 ? "under $0.01" : `$${spend.usd.toFixed(2)}`;
  return spend.mark === "estimated" ? `${amount} estimated` : amount;
}

/** One plain sentence per state, in Market's words. */
export function stateText(state: DelegationState, agent: DelegateAgent): string {
  const name = delegateAgentLabel(agent);
  switch (state) {
    case "needs_approval": return "Waiting for your OK.";
    case "declined": return "You said no. Nothing was started.";
    case "starting": return `Getting ${name} ready.`;
    case "working": return `${name} is working on it.`;
    case "delivered": return `${name} delivered.`;
    case "failed": return `${name} could not finish.`;
    case "cancelled": return "Cancelled.";
    case "over_cap": return "Stopped at its price cap.";
  }
}

/** The chip on the card: lowercase, short. */
export function stateChip(state: DelegationState): string {
  switch (state) {
    case "needs_approval": return "waiting for you";
    case "declined": return "declined";
    case "starting": return "starting";
    case "working": return "working";
    case "delivered": return "delivered";
    case "failed": return "failed";
    case "cancelled": return "cancelled";
    case "over_cap": return "over cap";
  }
}

/** Pending permission ids of Desktop's own delegation asks. */
export const DELEGATION_ASK_PREFIX = "dlg-ask-";

/** What a delegation ask carries, for the card. */
export interface DelegationAskDetail {
  readonly jobId: string;
  readonly payerName: string;
  readonly agent: DelegateAgent;
  readonly text: string;
  readonly capCents: number;
  readonly reason: string;
}
