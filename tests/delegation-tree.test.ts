import { describe, expect, it } from "vitest";
import {
  committedCents, decideBudget, depthOf, descendantsOf, rootOf, spendText, treeSpend, usd,
  type DelegationJobView, type PayerBudget,
} from "../src/shared/delegation.js";

const job = (id: string, parentJobId: string | null, patch: Partial<DelegationJobView> = {}): DelegationJobView => ({
  id, parentJobId, parentSessionId: `s-${parentJobId ?? "root"}`, parentTurnId: null, parentCallId: null, childSessionId: `s-${id}`,
  agent: "claude-code", text: "x", capCents: 50, payerAgentId: "a1", payerName: "Agent 1", state: "working", stateText: "",
  spend: { usd: 0, mark: "missing" }, worktree: null, branch: null, result: null, changes: "none", createdAt: 0, updatedAt: 0, endedAt: null,
  ...patch,
});

describe("job tree", () => {
  const jobs = [job("a", null), job("b", "a"), job("c", "b"), job("d", "a"), job("e", null)];
  it("walks descendants deepest first, finds the root and the depth", () => {
    expect(descendantsOf(jobs, "a").map(item => item.id)).toEqual(["c", "b", "d"]);
    expect(rootOf(jobs, jobs[2]!).id).toBe("a");
    expect(depthOf(jobs, jobs[2]!)).toBe(2);
    expect(descendantsOf(jobs, "e")).toEqual([]);
  });
  it("adds spend over the tree with the weakest mark", () => {
    const spent = [job("a", null, { spend: { usd: 0.1, mark: "reported" } }), job("b", "a", { spend: { usd: 0.02, mark: "estimated" } })];
    expect(treeSpend(spent, "a")).toEqual({ usd: 0.12000000000000001, mark: "estimated" });
    expect(treeSpend([...spent, job("c", "b")], "a").mark).toBe("missing");
    expect(spendText({ usd: 0.004, mark: "reported" })).toBe("under $0.01");
    expect(spendText({ usd: 0, mark: "missing" })).toBe("Cost not reported");
  });
  it("survives a loop in the parent ids", () => {
    const loop = [job("x", "y"), job("y", "x")];
    expect(descendantsOf(loop, "x").map(item => item.id)).toEqual(["y"]);
    expect(["x", "y"]).toContain(rootOf(loop, loop[0]!).id);
  });
});

describe("budget", () => {
  const payer: PayerBudget = { agentId: "a1", name: "Agent 1", budgetCents: 100, practice: true };
  it("counts running jobs by cap and ended ones by spend, today only, for this payer", () => {
    expect(committedCents(job("a", null))).toBe(50);
    expect(committedCents(job("a", null, { state: "delivered", spend: { usd: 0.031, mark: "reported" } }))).toBe(4);
    expect(committedCents(job("a", null, { state: "declined" }))).toBe(0);
    // Nobody reported a cost: the job may have spent all it was allowed to, unless its chat never began.
    expect(committedCents(job("a", null, { state: "delivered", childSessionId: "chat" }))).toBe(50);
    expect(committedCents(job("a", null, { state: "delivered", childSessionId: "chat", spend: { usd: Number.NaN, mark: "reported" } }))).toBe(50);
    expect(committedCents(job("a", null, { state: "cancelled", childSessionId: null }))).toBe(0);
    const day = 24 * 60 * 60 * 1000;
    const jobs = [job("a", null, { createdAt: 0 }), job("b", null, { createdAt: 0, payerAgentId: "a2" }), job("old", null, { createdAt: -day })];
    expect(decideBudget(jobs, payer, 50, 10)).toEqual({ kind: "run", committedCents: 50 });
    expect(decideBudget(jobs, payer, 51, 10)).toMatchObject({ kind: "ask", committedCents: 50, reason: "Above what Agent 1 may spend on its own today ($0.50 left of $1)." });
  });
  it("asks every time on a zero budget and refuses what cannot run", () => {
    expect(decideBudget([], { ...payer, budgetCents: 0 }, 1, 0).kind).toBe("ask");
    expect(decideBudget([], { ...payer, practice: false }, 1, 0).kind).toBe("refuse");
    expect(decideBudget([], payer, 0, 0).kind).toBe("refuse");
    expect(decideBudget([], payer, 2_001, 0).kind).toBe("refuse");
    expect(usd(50)).toBe("$0.50");
    expect(usd(1200)).toBe("$12");
  });
});

import { connectDelegationLineage, jobLineageNodes } from "../src/renderer/src/delegationLineage.js";
import { setDelegationJobs, setJobChatOpener } from "../src/renderer/src/delegationJobs.js";

describe("jobs as lineage nodes (pw-lineage DESIGN.md 2.2)", () => {
  const jobs = [
    job("a", null, { parentSessionId: "root", state: "delivered", endedAt: 9, spend: { usd: 0.01, mark: "estimated" } }),
    job("b", "a", { parentSessionId: "s-a", state: "needs_approval" }),
    job("c", null, { parentSessionId: "other" }),
  ];
  it("makes job nodes with chat or job parents, the root, states and the spend as cost", () => {
    const nodes = jobLineageNodes(jobs, ["root"]);
    expect(nodes.map(node => [node.id, node.parentId, node.rootId, node.state])).toEqual([
      ["job:a", "chat:root", "chat:root", "done"], ["job:b", "job:a", "chat:root", "waiting"]]);
    expect(nodes[0]).toMatchObject({ kind: "job", agent: { kind: "claude-code" }, endedAt: 9, open: { kind: "job", jobId: "a" },
      usage: { mark: "missing", costUsd: 0.01, costMark: "estimated" } });
    expect(nodes[1]!.usage).toEqual({ mark: "missing" });
  });
  it("answers the two hooks from the live list and opens the job's chat", () => {
    let provider: ((ids: readonly string[]) => readonly unknown[]) | null = null;
    let opener: ((id: string) => void) | null = null;
    const opened: string[] = [];
    setDelegationJobs(jobs);
    setJobChatOpener(id => { opened.push(id); return true; });
    const off = connectDelegationLineage({ registerLineageJobs: p => { provider = p; }, registerLineageJobOpener: o => { opener = o; } });
    expect(provider!(["other"])).toHaveLength(1);
    opener!("a");
    expect(opened).toEqual(["s-a"]);
    off();
    expect(provider).toBeNull();
    setDelegationJobs([]);
    setJobChatOpener(null);
  });
});
