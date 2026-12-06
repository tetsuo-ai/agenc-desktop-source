import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IpcEvent, PendingPermission } from "../../shared/types.js";
import type { DelegateAgent, DelegationJobView, DelegationSpend, PayerBudget } from "../../shared/delegation.js";
import { DelegationHost, jobPrompt, type ChildRunner, type TurnIds, type WorktreeMaker } from "./delegationHost.js";
import type { JobWorktree } from "./jobWorktree.js";
import { jobForAgent } from "./delegateTools.js";

interface FakeChild { agent: DelegateAgent; cwd: string; prompts: string[]; cancelled: string[]; spend: DelegationSpend }

function setup(options: { budgetCents?: number; practice?: boolean; unavailable?: string | null; storePath?: string | null; deadlineMs?: number } = {}) {
  const events: IpcEvent[] = [];
  const children = new Map<string, FakeChild>();
  let next = 0;
  const runner: ChildRunner = {
    unavailable: async () => options.unavailable ?? null,
    create: async (agent, cwd) => { const id = `child-${++next}`; children.set(id, { agent, cwd, prompts: [], cancelled: [], spend: { usd: 0, mark: "missing" } }); return id; },
    prompt: async (sessionId, text) => { children.get(sessionId)!.prompts.push(text); return { operationId: `op-${sessionId}`, clientMessageId: `cm-${sessionId}` }; },
    cancel: async (sessionId, operationId) => { children.get(sessionId)!.cancelled.push(operationId); },
    spend: async sessionId => children.get(sessionId)!.spend,
  };
  const removed: string[] = [];
  let changed = [{ path: "src/a.js", added: 2, removed: 1, op: "update" as const }];
  const brought: string[] = [];
  const worktrees: WorktreeMaker = {
    create: async (source, jobId): Promise<JobWorktree> => ({ path: `/wt/${jobId}`, branch: `agenc/job-${jobId}`, base: "abc", sourceRoot: source }),
    changes: async () => ({ files: changed, diff: changed.length > 0 ? "diff --git a/src/a.js b/src/a.js\n" : "", cut: false }),
    bringIn: async (tree, target) => { brought.push(`${tree.path}->${target}`); },
    remove: async tree => { removed.push(tree.path); },
  };
  const turns = new Map<string, TurnIds>([["parent", { turnId: "turn-1", operationId: "op-1", clientMessageId: "cm-1" }]]);
  const payer: PayerBudget = { agentId: "agent_1", name: "Agent 1", budgetCents: options.budgetCents ?? 100, practice: options.practice ?? true };
  let now = 1_000_000;
  const host = new DelegationHost({
    runner, worktrees, payer: async () => payer, activeTurn: id => turns.get(id) ?? null,
    push: event => events.push(host.observe(event)), storePath: options.storePath ?? null, now: () => now,
    ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
  });
  const asks = () => events.flatMap(event => event.kind === "permission-request" ? [event.permission] : []);
  return { host, events, children, turns, asks, removed, brought, tick: (ms: number) => { now += ms; },
    nothingChanged: () => { changed = []; } };
}

const base = { parentSessionId: "parent", parentCwd: "/project", agent: "claude-code" as const, text: "Add a test for add()", capCents: 50 };

/** The child's turn ends the way the chat hosts say it: a turn-result event. */
function childEnds(host: DelegationHost, sessionId: string, stopReason: "completed" | "errored" | "stopped" = "completed", text = "Added the test.") {
  host.observe({ kind: "turn-result", sessionId, operationId: `op-${sessionId}`, clientMessageId: `cm-${sessionId}`, turnId: "t",
    result: { stopReason, exitCode: 0, finalMessage: text } } as IpcEvent);
}

async function settle(): Promise<void> { for (let i = 0; i < 10; i += 1) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); }

describe("delegation host: budget", () => {
  it("runs at once inside the paying agent's daily budget", async () => {
    const { host, children } = setup({ budgetCents: 100 });
    const result = await host.delegate(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.job.state).toBe("working");
    expect(result.job.payerName).toBe("Agent 1");
    const child = children.get(result.job.childSessionId!)!;
    expect(child.cwd).toBe(`/wt/${result.job.id}`);
    expect(child.prompts[0]).toContain("Add a test for add()");
    expect(child.prompts[0]).toContain(child.cwd);
  });

  it("asks inside the parent turn past the budget, in Market's words, and runs on a yes", async () => {
    const { host, asks } = setup({ budgetCents: 60 });
    expect((await host.delegate(base)).ok).toBe(true);
    const pending = host.delegate({ ...base, callId: "call-7" });
    await settle();
    const ask = asks()[0] as PendingPermission;
    expect(ask.kind).toBe("market_delegate");
    expect(ask.sessionId).toBe("parent");
    expect(ask.turnId).toBe("turn-1");
    expect(ask.callId).toBe("call-7");
    expect(ask.reason).toBe("Agent 1 wants to hand a job to Claude Code for up to $0.50. Above what Agent 1 may spend on its own today ($0.10 left of $0.60).");
    expect(ask.delegation?.capCents).toBe(50);
    expect(host.list().at(-1)?.state).toBe("needs_approval");
    expect(host.respondPermission(ask.pendingId, { behavior: "allow", scope: "once" })).toBe(true);
    const result = await pending;
    expect(result.ok && result.job.state).toBe("working");
  });

  it("a budget of zero asks every time, and a no starts nothing", async () => {
    const { host, asks, children } = setup({ budgetCents: 0 });
    const pending = host.delegate(base);
    await settle();
    expect(asks()[0]?.reason).toContain("Agent 1 asks you every time.");
    host.respondPermission(asks()[0]!.pendingId, { behavior: "deny" });
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.job?.state).toBe("declined");
    expect(children.size).toBe(0);
  });

  it("the ask expires when the parent turn ends", async () => {
    const { host, asks, events } = setup({ budgetCents: 0 });
    const pending = host.delegate(base);
    await settle();
    host.observe({ kind: "turn-result", sessionId: "parent", operationId: "op-1", clientMessageId: "cm-1", turnId: "turn-1",
      result: { stopReason: "stopped", exitCode: 130, finalMessage: "" } } as IpcEvent);
    expect((await pending).job?.state).toBe("declined");
    const resolved = events.find(event => event.kind === "permission-resolved");
    expect(resolved?.kind === "permission-resolved" && resolved.pendingId).toBe(asks()[0]!.pendingId);
  });

  it("refuses real money, a cap above the limit, and an agent that is not installed", async () => {
    expect(await setup({ practice: false }).host.delegate(base)).toMatchObject({ ok: false, message: expect.stringContaining("practice money") });
    expect(await setup().host.delegate({ ...base, capCents: 2_500 })).toMatchObject({ ok: false, message: expect.stringContaining("at most $20") });
    expect(await setup({ unavailable: "Codex is not installed on this computer." }).host.delegate({ ...base, agent: "codex" }))
      .toMatchObject({ ok: false, message: "Codex is not installed on this computer." });
  });

  it("an ended job counts its spend against the day, not its cap", async () => {
    const { host, children, asks } = setup({ budgetCents: 60 });
    const first = await host.delegate(base);
    if (!first.ok) throw new Error("not started");
    children.get(first.job.childSessionId!)!.spend = { usd: 0.04, mark: "estimated" };
    childEnds(host, first.job.childSessionId!);
    await settle();
    expect(host.get(first.job.id)?.state).toBe("delivered");
    expect((await host.delegate(base)).ok).toBe(true);
    expect(asks()).toHaveLength(0);
  });
});

describe("delegation host: results", () => {
  it("brings back the child's answer, its changes and its spend; changes wait for the person", async () => {
    const { host, children, brought } = setup();
    const started = await host.delegate({ ...base, wait: false });
    if (!started.ok) throw new Error("not started");
    const child = started.job.childSessionId!;
    children.get(child)!.spend = { usd: 0.012, mark: "estimated" };
    const waiting = host.wait(started.job.id, 5_000);
    childEnds(host, child, "completed", "Added tests/add.test.js.");
    const job = (await waiting)!;
    expect(job.state).toBe("delivered");
    expect(job.result?.text).toBe("Added tests/add.test.js.");
    expect(job.result?.files).toEqual([{ path: "src/a.js", added: 2, removed: 1, op: "update" }]);
    expect(job.spend).toEqual({ usd: 0.012, mark: "estimated" });
    expect(job.changes).toBe("waiting");
    const forAgent = jobForAgent(job, host.list());
    expect(forAgent).toMatchObject({ state: "delivered", result: "Added tests/add.test.js.", spent: "$0.01 estimated",
      changed_files: ["update src/a.js +2 -1"], changes: expect.stringContaining("not in the project") });
    expect(brought).toEqual([]);
    expect(await host.bringIn(job.id)).toEqual({ ok: true });
    expect(brought).toEqual([`/wt/${job.id}->/project`]);
    expect(host.get(job.id)?.changes).toBe("brought_in");
    expect(await host.bringIn(job.id)).toMatchObject({ ok: false });
  });

  it("a child that spent past its cap ends over_cap", async () => {
    const { host, children } = setup();
    const started = await host.delegate(base);
    if (!started.ok) throw new Error("not started");
    children.get(started.job.childSessionId!)!.spend = { usd: 0.9, mark: "reported" };
    childEnds(host, started.job.childSessionId!);
    await settle();
    expect(host.get(started.job.id)?.state).toBe("over_cap");
    expect(host.get(started.job.id)?.stateText).toBe("Stopped at its price cap.");
  });

  it("a failed child turn fails the job; the deadline stops a child that runs too long", async () => {
    const one = setup();
    const a = await one.host.delegate(base);
    if (!a.ok) throw new Error("not started");
    one.host.observe({ kind: "turn-error", sessionId: a.job.childSessionId!, operationId: "x", clientMessageId: "y", turnId: "t",
      code: "OUTSIDE_AGENT_FAILED", retryable: true, message: "rate limited" } as IpcEvent);
    await settle();
    expect(one.host.get(a.job.id)).toMatchObject({ state: "failed", stateText: "Claude Code could not finish: rate limited" });

    vi.useFakeTimers();
    try {
      const two = setup({ deadlineMs: 60_000 });
      const b = await two.host.delegate(base);
      if (!b.ok) throw new Error("not started");
      vi.advanceTimersByTime(60_001);
      expect(two.host.get(b.job.id)).toMatchObject({ state: "failed", stateText: "Stopped after 1 minutes." });
      expect(two.children.get(b.job.childSessionId!)!.cancelled).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("discard removes the worktree", async () => {
    const { host, removed } = setup();
    const started = await host.delegate(base);
    if (!started.ok) throw new Error("not started");
    expect(await host.discard(started.job.id)).toMatchObject({ ok: false });
    childEnds(host, started.job.childSessionId!);
    await settle();
    expect(await host.discard(started.job.id)).toEqual({ ok: true });
    expect(removed).toEqual([`/wt/${started.job.id}`]);
  });
});

describe("delegation host: worktrees left behind", () => {
  it("a job that changed nothing loses its worktree; one cancelled midway keeps its partial work for the person", async () => {
    const t = setup();
    t.nothingChanged();
    const a = await t.host.delegate(base);
    if (!a.ok) throw new Error("not started");
    childEnds(t.host, a.job.childSessionId!);
    await settle();
    expect(t.host.get(a.job.id)).toMatchObject({ state: "delivered", changes: "none", worktree: null });
    expect(t.removed).toEqual([`/wt/${a.job.id}`]);

    const u = setup();
    const b = await u.host.delegate(base);
    if (!b.ok) throw new Error("not started");
    await u.host.cancel(b.job.id);
    expect(u.host.get(b.job.id)).toMatchObject({ state: "cancelled", changes: "waiting", result: { files: [{ path: "src/a.js" }] } });
    expect(u.removed).toEqual([]);
    expect(await u.host.bringIn(b.job.id)).toEqual({ ok: true });
  });
});

describe("delegation host: the tree and cancel", () => {
  async function tree() {
    const t = setup({ budgetCents: 1_000 });
    const root = await t.host.delegate({ ...base, agent: "agenc" });
    if (!root.ok) throw new Error("no root");
    const child = await t.host.delegate({ ...base, parentSessionId: root.job.childSessionId!, parentCwd: `/wt/${root.job.id}` });
    if (!child.ok) throw new Error("no child");
    const grand = await t.host.delegate({ ...base, parentSessionId: child.job.childSessionId!, parentCwd: `/wt/${child.job.id}`, agent: "codex" });
    if (!grand.ok) throw new Error("no grandchild");
    return { ...t, root: root.job, child: child.job, grand: grand.job };
  }

  it("links each job to the job whose chat asked for it", async () => {
    const { host, root, child, grand } = await tree();
    expect(root.parentJobId).toBeNull();
    expect(child.parentJobId).toBe(root.id);
    expect(grand.parentJobId).toBe(child.id);
    expect(host.jobsOf("parent").map(job => job.id)).toEqual([root.id, child.id, grand.id]);
    expect(host.jobsOf(child.childSessionId!).map(job => job.id)).toEqual([grand.id]);
    // Three deep is the limit.
    expect(await host.delegate({ ...base, parentSessionId: grand.childSessionId!, parentCwd: "/x" }))
      .toMatchObject({ ok: false, message: expect.stringContaining("deep") });
  });

  it("cancel stops the job and everything under it, deepest first", async () => {
    const { host, children, root, child, grand } = await tree();
    const order: string[] = [];
    for (const [id, fake] of children) {
      const push = fake.cancelled.push.bind(fake.cancelled);
      fake.cancelled.push = (...items: string[]) => { order.push(id); return push(...items); };
    }
    await host.cancel(root.id);
    expect(order).toEqual([grand.childSessionId, child.childSessionId, root.childSessionId]);
    for (const job of [root, child, grand]) expect(host.get(job.id)?.state).toBe("cancelled");
    // A late turn end of a cancelled child changes nothing.
    childEnds(host, grand.childSessionId!);
    await settle();
    expect(host.get(grand.id)?.state).toBe("cancelled");
  });

  it("cancelling a middle job leaves its parent running", async () => {
    const { host, root, child, grand } = await tree();
    await host.cancel(child.id);
    expect(host.get(root.id)?.state).toBe("working");
    expect(host.get(child.id)?.state).toBe("cancelled");
    expect(host.get(grand.id)?.state).toBe("cancelled");
  });

  it("a grandchild's ask is shown on the person's chat, named after the job that asked", async () => {
    const { host, events, grand } = await tree();
    const out = host.observe({ kind: "permission-request", permission: { pendingId: "oa-perm-1", sessionId: grand.childSessionId!,
      requestId: "r", toolName: "Bash", permissions: [], turnId: "child-turn", operationId: "child-op" } });
    expect(out.kind === "permission-request" && out.permission).toMatchObject({
      pendingId: "oa-perm-1", sessionId: "parent", turnId: "turn-1", operationId: "op-1",
      subAgent: { sessionId: grand.childSessionId, nickname: "Codex job" },
    });
    // A chat that is not a child is left alone.
    const plain = { kind: "permission-request" as const, permission: { pendingId: "p", sessionId: "other", requestId: "r", permissions: [] } };
    expect(host.observe(plain)).toBe(plain);
    expect(events.some(event => event.kind === "delegation-jobs")).toBe(true);
  });

  it("a cancel while the ask waits ends the job and closes the ask", async () => {
    const { host, asks } = setup({ budgetCents: 0 });
    const pending = host.delegate(base);
    await settle();
    const job = host.list()[0]!;
    await host.cancel(job.id);
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(host.get(job.id)?.state).toBe("cancelled");
    expect(host.ownsPending(asks()[0]!.pendingId)).toBe(false);
  });
});

describe("delegation host: kept across restarts", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it("keeps jobs and their worktrees; a job that ran when Desktop closed reads as failed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dlg-")); dirs.push(dir);
    const storePath = join(dir, "delegations.json");
    const one = setup({ storePath });
    const a = await one.host.delegate(base);
    const b = await one.host.delegate(base);
    if (!a.ok || !b.ok) throw new Error("not started");
    childEnds(one.host, a.job.childSessionId!);
    await settle();
    one.host.dispose();
    const two = setup({ storePath });
    const kept = new Map(two.host.list().map(job => [job.id, job] as [string, DelegationJobView]));
    expect(kept.get(a.job.id)?.state).toBe("delivered");
    expect(kept.get(b.job.id)).toMatchObject({ state: "failed", stateText: "Desktop closed while it ran." });
    expect(await two.host.bringIn(a.job.id)).toEqual({ ok: true });
    expect(two.brought).toEqual([`/wt/${a.job.id}->/project`]);
  });
});

describe("job prompt", () => {
  it("names the folder and says not to commit", () => {
    const text = jobPrompt({ text: "Do X" } as DelegationJobView, "/wt/job");
    expect(text).toContain("/wt/job");
    expect(text).toContain("Do not commit");
    expect(text.endsWith("Do X")).toBe(true);
  });
});
