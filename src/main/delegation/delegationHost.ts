import { chatWallet } from "../chatWallet.js";
/**
 * Work a chat hands to another agent, run as a Market job (behind
 * AGENC_DESKTOP_TIMELINE=1; see src/shared/delegation.ts for the record).
 *
 * A chat's agent calls `market_delegate` with the job's text, the agent to
 * hire and a price cap. The paying agent's budget decides whether it runs at
 * once or the person is asked inside the parent turn. The child then runs in
 * its own chat (a Core chat, or one of the person's outside agents) and its
 * own worktree. Its asks are shown on the person's chat at the top of the
 * tree. When its turn ends, its last answer and its worktree's changes come
 * back as the job's result; the changes reach the project only when the
 * person brings them in. Cancel stops the job and every job under it.
 *
 * No money moves: the child's model calls run on the person's own sign-ins,
 * and its spend is what its agent reports. The record counts against the
 * paying agent's daily budget as a hire would.
 */

import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IpcEvent, PendingPermission, PermissionDecisionPayload } from "../../shared/types.js";
import {
  DELEGATION_ASK_PREFIX, MAX_DEPTH, decideBudget, delegateAgentLabel, depthOf, descendantsOf, isEnded, jobOfChild,
  rootOf, stateText, usd, type DelegateAgent, type DelegationJobView, type DelegationSpend, type DelegationState,
  type PayerBudget,
} from "../../shared/delegation.js";
import type { JobChanges, JobWorktree } from "./jobWorktree.js";

/** Runs a child chat. One implementation for Core chats, one for outside agents. */
export interface ChildRunner {
  /** Null when this agent can run here, else why not, in words for the person. */
  unavailable(agent: DelegateAgent): Promise<string | null>;
  /** A new chat with this agent in this folder; its session id. */
  create(agent: DelegateAgent, cwd: string, model?: string): Promise<string>;
  /** Send the job. Resolves once the chat took it, with the turn's operation id. */
  prompt(sessionId: string, text: string): Promise<{ readonly operationId: string; readonly clientMessageId: string }>;
  /** Stop the running turn. */
  cancel(sessionId: string, operationId: string): Promise<void>;
  /** What the chat's runs cost so far, as its agent said. */
  spend(sessionId: string): Promise<DelegationSpend>;
}

export interface WorktreeMaker {
  create(sourceCwd: string, jobId: string): Promise<JobWorktree>;
  changes(worktree: JobWorktree): Promise<JobChanges>;
  bringIn(worktree: JobWorktree, targetCwd: string): Promise<void>;
  remove(worktree: JobWorktree): Promise<void>;
}

/** A chat's turn as the asks need it. */
export interface TurnIds {
  readonly turnId?: string;
  readonly operationId: string;
  readonly clientMessageId: string;
}

export interface DelegationHostOptions {
  readonly runner: ChildRunner;
  readonly worktrees: WorktreeMaker;
  /** The Market agent a chat in this folder pays as, with its budget. Read on the host side, never by a tool. */
  readonly payer: (cwd: string) => Promise<PayerBudget>;
  /** The running turn of a chat, if any. */
  readonly activeTurn: (sessionId: string) => TurnIds | null;
  /** Where a chat works (for a child that delegates further). */
  readonly cwdOf?: (sessionId: string) => string | null;
  readonly push: (event: IpcEvent) => void;
  /** Where the jobs are kept (0600). Null: in memory only. */
  readonly storePath: string | null;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  /** How long a child may run before it is stopped. */
  readonly deadlineMs?: number;
}

export interface DelegateRequest {
  readonly parentSessionId: string;
  readonly parentCwd: string;
  /** Core's tool use id of the call, when known. */
  readonly callId?: string;
  readonly agent: DelegateAgent;
  readonly text: string;
  readonly capCents: number;
  /** The child's model, when the caller wants a specific one. */
  readonly model?: string;
  /** Wait for the delivery (up to `waitMs`) instead of returning once it started. */
  readonly wait?: boolean;
  readonly waitMs?: number;
  readonly signal?: AbortSignal;
}

export type DelegateResult =
  | { readonly ok: true; readonly job: DelegationJobView }
  | { readonly ok: false; readonly message: string; readonly job?: DelegationJobView };

interface Job {
  view: DelegationJobView;
  worktree: JobWorktree | null;
  parentCwd: string;
  operationId: string | null;
  cancelRequested: boolean;
  readonly model?: string;
  deadline: NodeJS.Timeout | null;
  readonly waiters: Set<() => void>;
}

interface Ask {
  readonly pendingId: string;
  readonly jobId: string;
  readonly sessionId: string;
  readonly turn: TurnIds | null;
  readonly resolve: (approved: boolean, reason?: string) => void;
}

const MAX_JOBS = 300;
const DEFAULT_DEADLINE_MS = 30 * 60 * 1000;
const DEFAULT_WAIT_MS = 10 * 60 * 1000;
const MAX_TEXT = 8_000;

export class DelegationHost {
  readonly #options: DelegationHostOptions;
  readonly #jobs = new Map<string, Job>();
  readonly #asks = new Map<string, Ask>();
  #saveTimer: NodeJS.Timeout | null = null;

  constructor(options: DelegationHostOptions) {
    this.#options = options;
    const { jobs, extras } = this.#load();
    for (const view of jobs) {
      // A job that was running when Desktop closed has no child any more.
      const ended = isEnded(view.state) ? view : {
        ...view, state: "failed" as const, stateText: "Desktop closed while it ran.", endedAt: view.updatedAt,
      };
      const extra = extras[view.id];
      this.#jobs.set(view.id, { view: ended, worktree: extra?.worktree ?? null, parentCwd: extra?.parentCwd ?? "", operationId: null,
        cancelRequested: false, deadline: null, waiters: new Set() });
    }
  }

  #now(): number { return this.#options.now?.() ?? Date.now(); }

  list(): DelegationJobView[] {
    return [...this.#jobs.values()].map(job => job.view).sort((a, b) => a.createdAt - b.createdAt);
  }

  get(jobId: string): DelegationJobView | null { return this.#jobs.get(jobId)?.view ?? null; }

  /** Whether a pending permission id is one of this host's own asks. */
  ownsPending(pendingId: unknown): boolean {
    return typeof pendingId === "string" && this.#asks.has(pendingId);
  }

  /** Whether a session is a child chat of a job. */
  isChild(sessionId: string): boolean {
    return jobOfChild(this.list(), sessionId) !== undefined;
  }

  /** The jobs a chat's tools may see and stop: the ones it started and everything under them. */
  jobsOf(sessionId: string): DelegationJobView[] {
    const all = this.list();
    const own = all.filter(job => job.parentSessionId === sessionId);
    const ids = new Set(own.map(job => job.id));
    for (const job of own) for (const below of descendantsOf(all, job.id)) ids.add(below.id);
    return all.filter(job => ids.has(job.id));
  }

  async delegate(request: DelegateRequest): Promise<DelegateResult> {
    const text = request.text.trim();
    if (text.length === 0) return { ok: false, message: "Say what the job is." };
    if (text.length > MAX_TEXT) return { ok: false, message: `Keep the job under ${MAX_TEXT} characters.` };
    const all = this.list();
    const parentJob = jobOfChild(all, request.parentSessionId);
    if (parentJob !== undefined && depthOf(all, parentJob) + 1 >= MAX_DEPTH) {
      return { ok: false, message: "This job is already deep in a chain of jobs; it cannot hand work on again." };
    }
    if (parentJob !== undefined && (parentJob.state === "cancelled" || isEnded(parentJob.state))) {
      return { ok: false, message: "This chat's own job has ended." };
    }
    const unavailable = await this.#options.runner.unavailable(request.agent);
    if (unavailable !== null) return { ok: false, message: unavailable };
    let payer: PayerBudget;
    try { payer = await this.#options.payer(request.parentCwd); }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : "Market is not running." }; }
    const now = this.#now();
    const decision = decideBudget(all, payer, Math.round(request.capCents), now);
    if (decision.kind === "refuse") return { ok: false, message: decision.message };

    const turn = this.#options.activeTurn(request.parentSessionId);
    const id = `job_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const view: DelegationJobView = {
      id, parentJobId: parentJob?.id ?? null, parentSessionId: request.parentSessionId,
      parentTurnId: turn?.turnId ?? null, parentCallId: request.callId ?? null, childSessionId: null,
      agent: request.agent, text, capCents: Math.round(request.capCents), payerAgentId: payer.agentId, payerName: payer.name,
      state: decision.kind === "ask" ? "needs_approval" : "starting",
      stateText: stateText(decision.kind === "ask" ? "needs_approval" : "starting", request.agent),
      spend: { usd: 0, mark: "missing" }, worktree: null, branch: null, result: null, changes: "none",
      createdAt: now, updatedAt: now, endedAt: null,
    };
    const job: Job = { view, worktree: null, parentCwd: request.parentCwd, operationId: null, cancelRequested: false,
      ...(request.model !== undefined ? { model: request.model } : {}),
      deadline: null, waiters: new Set() };
    this.#jobs.set(id, job);
    this.#trim();
    this.#changed();

    if (decision.kind === "ask") {
      const approved = await this.#ask(job, payer, decision.reason, request.signal);
      if (job.cancelRequested) return { ok: false, message: "The job was cancelled.", job: job.view };
      if (!approved) {
        this.#update(job, { state: "declined" });
        return { ok: false, message: "The person said no. Nothing was started.", job: job.view };
      }
      this.#update(job, { state: "starting" });
    }
    try {
      await this.#start(job);
    } catch (error) {
      this.#update(job, { state: "failed", stateText: error instanceof Error ? error.message : "The job could not be started." });
      return { ok: false, message: job.view.stateText, job: job.view };
    }
    if (request.wait === true) await this.wait(id, request.waitMs ?? DEFAULT_WAIT_MS, request.signal);
    return { ok: true, job: job.view };
  }

  /** Resolves when the job has ended, or after `timeoutMs`. */
  wait(jobId: string, timeoutMs: number, signal?: AbortSignal): Promise<DelegationJobView | null> {
    const job = this.#jobs.get(jobId);
    if (job === undefined) return Promise.resolve(null);
    if (isEnded(job.view.state)) return Promise.resolve(job.view);
    return new Promise(resolve => {
      const done = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", done); job.waiters.delete(check); resolve(job.view); };
      const check = (): void => { if (isEnded(job.view.state)) done(); };
      const timer = setTimeout(done, Math.max(0, Math.min(timeoutMs, DEFAULT_WAIT_MS)));
      timer.unref?.();
      signal?.addEventListener("abort", done, { once: true });
      job.waiters.add(check);
    });
  }

  /** Stop a job and every job under it, deepest first. */
  async cancel(jobId: string): Promise<DelegationJobView | null> {
    const job = this.#jobs.get(jobId);
    if (job === undefined) return null;
    for (const below of descendantsOf(this.list(), jobId)) await this.#cancelOne(below.id);
    await this.#cancelOne(jobId);
    return job.view;
  }

  async #cancelOne(jobId: string): Promise<void> {
    const job = this.#jobs.get(jobId);
    if (job === undefined || isEnded(job.view.state)) return;
    job.cancelRequested = true;
    for (const ask of [...this.#asks.values()]) if (ask.jobId === jobId) this.#closeAsk(ask, false, "The job was cancelled.");
    const child = job.view.childSessionId;
    if (child !== null && job.operationId !== null) {
      try { await this.#options.runner.cancel(child, job.operationId); }
      catch (error) { this.#options.log?.(`delegation: could not stop ${child}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    this.#finish(job, "cancelled");
    // What it did before it was stopped stays for the person to bring in or discard.
    if (job.worktree !== null) {
      const changes = await this.#options.worktrees.changes(job.worktree).catch(() => null);
      if (changes === null || changes.refused !== undefined) {
        // Not read, so nobody knows it is empty: the worktree stays.
        if (changes?.refused !== undefined) this.#update(job, { stateText: changes.refused });
      } else if (changes.files.length > 0) {
        this.#update(job, { result: { text: "", files: changes.files, ...(changes.diff.length > 0 ? { diff: changes.diff } : {}),
          ...(changes.cut ? { diffCut: true } : {}) }, changes: "waiting" });
      } else {
        await this.#dropEmptyWorktree(job);
      }
    }
  }

  /** The person's answer on a delegation ask. */
  respondPermission(pendingId: string, decision: PermissionDecisionPayload): boolean {
    const ask = this.#asks.get(pendingId);
    if (ask === undefined) return false;
    this.#closeAsk(ask, decision.behavior === "allow", undefined, decision);
    return true;
  }

  /**
   * Every IPC event on its way to the windows. Returns what to send instead:
   * a child's ask is shown on the person's chat at the top of its tree, and a
   * child's turn end finishes its job.
   */
  observe(event: IpcEvent): IpcEvent {
    switch (event.kind) {
      case "permission-request": {
        const job = jobOfChild(this.list(), event.permission.sessionId);
        if (job === undefined) return event;
        const root = rootOf(this.list(), job);
        const turn = this.#options.activeTurn(root.parentSessionId);
        const { turnId: _t, operationId: _o, clientMessageId: _c, ...rest } = event.permission;
        const ids = turn ?? (root.parentTurnId !== null ? { turnId: root.parentTurnId } : {});
        return { kind: "permission-request", permission: {
          ...rest, ...ids, sessionId: root.parentSessionId,
          ...(job.worktree ? { jobWorktree: job.worktree } : {}),
          subAgent: { sessionId: job.childSessionId ?? job.id, nickname: `${delegateAgentLabel(job.agent)} job` },
        } };
      }
      case "turn-result": {
        this.#expireAsksOf(event.sessionId, event.turnId);
        const job = jobOfChild(this.list(), event.sessionId);
        if (job !== undefined) void this.#childTurnEnded(job.id, event.result.stopReason, event.result.finalMessage);
        return event;
      }
      case "turn-error": {
        this.#expireAsksOf(event.sessionId, event.turnId);
        const job = jobOfChild(this.list(), event.sessionId);
        if (job !== undefined) void this.#childTurnEnded(job.id, "errored", "", event.message);
        return event;
      }
      default:
        return event;
    }
  }

  /** Bring a delivered job's changes into the parent chat's project, uncommitted. */
  async bringIn(jobId: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const job = this.#jobs.get(jobId);
    if (job === undefined || job.worktree === null) return { ok: false, message: "This job has no changes to bring in." };
    if (!isEnded(job.view.state)) return { ok: false, message: "The job is still running." };
    if (job.view.changes !== "waiting") return { ok: false, message: "These changes were already handled." };
    const target = job.parentCwd || this.#options.cwdOf?.(job.view.parentSessionId) || job.worktree.sourceRoot;
    try { await this.#options.worktrees.bringIn(job.worktree, target); }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : "The changes could not be brought in." }; }
    this.#update(job, { changes: "brought_in" });
    return { ok: true };
  }

  /** Throw a job's changes away with its worktree. */
  async discard(jobId: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const job = this.#jobs.get(jobId);
    if (job === undefined) return { ok: false, message: "This job is gone." };
    if (!isEnded(job.view.state)) return { ok: false, message: "The job is still running." };
    if (job.worktree !== null) await this.#options.worktrees.remove(job.worktree).catch(() => {});
    this.#update(job, { changes: "discarded" });
    return { ok: true };
  }

  dispose(): void {
    for (const ask of [...this.#asks.values()]) this.#closeAsk(ask, false, "AgenC Desktop closed.");
    for (const job of this.#jobs.values()) if (job.deadline !== null) clearTimeout(job.deadline);
    this.#flush();
  }

  // -------------------------------------------------------------------------

  async #start(job: Job): Promise<void> {
    const worktree = await this.#options.worktrees.create(job.parentCwd, job.view.id);
    job.worktree = worktree;
    this.#update(job, { worktree: worktree.path, branch: worktree.branch });
    if (job.cancelRequested) return;
    const child = await this.#options.runner.create(job.view.agent, worktree.path, job.model);
    chatWallet.inherit(job.view.parentSessionId, child);
    this.#update(job, { childSessionId: child });
    if (job.cancelRequested) return;
    const turn = await this.#options.runner.prompt(child, jobPrompt(job.view, worktree.path));
    job.operationId = turn.operationId;
    if (job.cancelRequested) { await this.#options.runner.cancel(child, turn.operationId).catch(() => {}); return; }
    this.#update(job, { state: "working" });
    const deadline = this.#options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    job.deadline = setTimeout(() => {
      job.deadline = null;
      if (isEnded(job.view.state)) return;
      job.cancelRequested = true;
      void this.#options.runner.cancel(child, turn.operationId).catch(() => {});
      this.#finish(job, "failed", `Stopped after ${Math.round(deadline / 60_000)} minutes.`);
    }, deadline);
    job.deadline.unref?.();
  }

  async #childTurnEnded(jobId: string, stopReason: string, finalMessage: string, error?: string): Promise<void> {
    const job = this.#jobs.get(jobId);
    if (job === undefined || isEnded(job.view.state)) return;
    const child = job.view.childSessionId;
    const spend = child !== null ? await this.#options.runner.spend(child).catch((): DelegationSpend => ({ usd: 0, mark: "missing" })) : job.view.spend;
    if (isEnded(job.view.state)) return;
    const changes = job.worktree !== null ? await this.#options.worktrees.changes(job.worktree).catch(() => null) : null;
    const result = {
      text: finalMessage.trim(),
      files: changes?.files ?? [],
      ...(changes !== null && changes.diff.length > 0 ? { diff: changes.diff } : {}),
      ...(changes?.cut === true ? { diffCut: true } : {}),
    };
    const overCap = spend.mark !== "missing" && spend.usd * 100 > job.view.capCents;
    const state: DelegationState = job.cancelRequested ? "cancelled"
      : overCap ? "over_cap"
        : stopReason === "completed" ? "delivered" : "failed";
    this.#update(job, { spend, result, changes: result.files.length > 0 ? "waiting" : "none" });
    this.#finish(job, state, state === "failed" && error !== undefined ? `${delegateAgentLabel(job.view.agent)} could not finish: ${error}` : changes?.refused);
    if (changes !== null && changes.refused === undefined && changes.files.length === 0) await this.#dropEmptyWorktree(job);
  }

  /** A job that changed nothing needs no worktree; its chat stays. */
  async #dropEmptyWorktree(job: Job): Promise<void> {
    if (job.worktree === null) return;
    const tree = job.worktree;
    await this.#options.worktrees.remove(tree).catch(() => {});
    job.worktree = null;
    this.#update(job, { worktree: null });
  }

  #finish(job: Job, state: DelegationState, text?: string): void {
    if (isEnded(job.view.state)) return;
    if (job.deadline !== null) { clearTimeout(job.deadline); job.deadline = null; }
    this.#update(job, { state, ...(text !== undefined ? { stateText: text } : {}), endedAt: this.#now() });
    for (const waiter of [...job.waiters]) waiter();
  }

  #update(job: Job, patch: Partial<DelegationJobView>): void {
    const state = patch.state ?? job.view.state;
    job.view = {
      ...job.view, ...patch,
      ...(patch.state !== undefined && patch.stateText === undefined ? { stateText: stateText(state, job.view.agent) } : {}),
      updatedAt: this.#now(),
    };
    this.#changed();
  }

  #ask(job: Job, payer: PayerBudget, reason: string, signal?: AbortSignal): Promise<boolean> {
    const all = this.list();
    const root = rootOf(all, job.view);
    const sessionId = root.parentSessionId;
    const turn = this.#options.activeTurn(sessionId);
    const pendingId = `${DELEGATION_ASK_PREFIX}${randomUUID()}`;
    const name = delegateAgentLabel(job.view.agent);
    return new Promise(resolve => {
      const ask: Ask = { pendingId, jobId: job.view.id, sessionId, turn, resolve: approved => resolve(approved) };
      this.#asks.set(pendingId, ask);
      const permission: PendingPermission = {
        pendingId, sessionId, requestId: job.view.parentCallId ?? job.view.id,
        ...(job.view.parentCallId !== null ? { callId: job.view.parentCallId } : {}),
        ...(turn !== null ? { operationId: turn.operationId, clientMessageId: turn.clientMessageId, ...(turn.turnId !== undefined ? { turnId: turn.turnId } : {}) } : {}),
        toolName: "market_delegate", permissions: [], kind: "market_delegate",
        input: { agent: name, priceCap: usd(job.view.capCents), job: job.view.text },
        reason: `${payer.name} wants to hand a job to ${name} for up to ${usd(job.view.capCents)}. ${reason}`,
        delegation: { jobId: job.view.id, payerName: payer.name, agent: job.view.agent, text: job.view.text, capCents: job.view.capCents, reason },
        ...(job.view.parentJobId !== null && job.view.childSessionId === null && sessionId !== job.view.parentSessionId
          ? { subAgent: { sessionId: job.view.parentSessionId, nickname: `${delegateAgentLabel(jobOfChild(all, job.view.parentSessionId)?.agent ?? "agenc")} job` } }
          : {}),
      };
      this.#options.push({ kind: "permission-request", permission });
      signal?.addEventListener("abort", () => this.#closeAsk(ask, false, "This turn ended."), { once: true });
    });
  }

  #closeAsk(ask: Ask, approved: boolean, reason?: string, decision?: PermissionDecisionPayload): void {
    if (!this.#asks.delete(ask.pendingId)) return;
    this.#options.push({ kind: "permission-resolved", pendingId: ask.pendingId,
      decision: decision ?? { behavior: "deny", ...(reason !== undefined ? { reason } : {}) } });
    ask.resolve(approved, reason);
  }

  #expireAsksOf(sessionId: string, turnId?: string): void {
    for (const ask of [...this.#asks.values()]) {
      if (ask.sessionId !== sessionId) continue;
      if (turnId !== undefined && ask.turn?.turnId !== undefined && ask.turn.turnId !== turnId) continue;
      this.#closeAsk(ask, false, "This turn ended.");
    }
  }

  #changed(): void {
    this.#options.push({ kind: "delegation-jobs", jobs: this.list() });
    this.#save();
  }

  #trim(): void {
    if (this.#jobs.size <= MAX_JOBS) return;
    const old = [...this.#jobs.values()].filter(job => isEnded(job.view.state)).sort((a, b) => a.view.createdAt - b.view.createdAt);
    for (const job of old.slice(0, this.#jobs.size - MAX_JOBS)) this.#jobs.delete(job.view.id);
  }

  #load(): { jobs: DelegationJobView[]; extras: Record<string, StoredExtra> } {
    const path = this.#options.storePath;
    const none = { jobs: [], extras: {} };
    if (path === null || !existsSync(path)) return none;
    try {
      const raw = JSON.parse(readFileSync(path, "utf8")) as { jobs?: unknown; extras?: unknown };
      if (!Array.isArray(raw.jobs)) return none;
      const jobs = raw.jobs.filter((job): job is DelegationJobView => typeof job === "object" && job !== null &&
        typeof (job as DelegationJobView).id === "string" && typeof (job as DelegationJobView).parentSessionId === "string");
      const extras: Record<string, StoredExtra> = {};
      if (typeof raw.extras === "object" && raw.extras !== null) {
        for (const [id, value] of Object.entries(raw.extras as Record<string, unknown>)) {
          const extra = value as Partial<StoredExtra> | null;
          if (extra === null || typeof extra !== "object" || typeof extra.parentCwd !== "string") continue;
          const tree = extra.worktree;
          const worktree = tree !== null && typeof tree === "object" && typeof tree?.path === "string" && typeof tree.branch === "string"
            && typeof tree.base === "string" && typeof tree.sourceRoot === "string" ? tree : null;
          extras[id] = { parentCwd: extra.parentCwd, worktree };
        }
      }
      return { jobs, extras };
    } catch (error) {
      this.#options.log?.(`delegation: could not read the saved jobs: ${error instanceof Error ? error.message : String(error)}`);
      return none;
    }
  }

  #save(): void {
    if (this.#options.storePath === null || this.#saveTimer !== null) return;
    this.#saveTimer = setTimeout(() => { this.#saveTimer = null; this.#flush(); }, 250);
    this.#saveTimer.unref?.();
  }

  #flush(): void {
    const path = this.#options.storePath;
    if (path === null) return;
    if (this.#saveTimer !== null) { clearTimeout(this.#saveTimer); this.#saveTimer = null; }
    try {
      const temp = `${path}.${process.pid}.tmp`;
      const extras = Object.fromEntries([...this.#jobs.values()].map(job => [job.view.id, { parentCwd: job.parentCwd, worktree: job.worktree }]));
      writeFileSync(temp, JSON.stringify({ version: 1, jobs: this.list(), extras }), { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, path);
    } catch (error) {
      this.#options.log?.(`delegation: could not save the jobs: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** What the child is told: the job, where to work, and what to hand back. */
export function jobPrompt(job: DelegationJobView, folder: string): string {
  return [
    "Another agent in AgenC Desktop hands you this job. Work only in this folder, which is a git worktree of its own:",
    folder,
    "Do not commit and do not push. The person decides what to keep.",
    "When you are done, reply with a short summary of what you did and anything left open.",
    "",
    "The job:",
    job.text,
  ].join("\n");
}

interface StoredExtra {
  readonly parentCwd: string;
  readonly worktree: JobWorktree | null;
}
