/**
 * The pretend Market the panel preview runs on (`devMockMarket.ts`), held to
 * revision 9: a turn-down waits for the provider's dispute and refunds the
 * buyer when nobody acts, a ruling needs a dispute, the provider's person
 * disputes for a bond unless the marketplace suspended its agent, a first
 * cancel or turn-down starts the buyer's record, a job keeps only a small fee,
 * and nothing is signed for the marketplace while it is not on the revision
 * the wallet signs for. The preview check drives these screens in Electron;
 * this keeps the mock it reads honest without one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketCallResult } from "../src/shared/market.js";
import type { ApprovalView, JobView } from "../src/vendor/agenc-wallet/types.js";

type Hooks = {
  __mockMarketTurnedDown: () => void;
  __mockMarketDispute: () => void;
  __mockMarketRule: (payProvider: boolean) => void;
  __mockMarketTurnDownEnds: () => void;
  __mockMarketSuspend: (suspended?: boolean) => void;
  __mockMarketGate: (state: "updating" | "outdated" | null) => void;
};

const HAIKU = "HaikuWriter1111111111111111111111111111111";

async function market() {
  const page = {} as Hooks;
  vi.stubGlobal("window", page);
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const api = createMockMarket();
  const call = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    const answer: MarketCallResult = await api.marketCall(method as never, params as never);
    if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
    return answer.result as T;
  };
  const jobOf = async (jobId: string) => (await call<{ job: JobView }>("jobs.get", { jobId })).job;
  const mainCents = async () => (await call<{ main: { balance: { usdCents: number } } }>("overview")).main.balance.usdCents;
  /** A haiku hired by the first agent, paid from the balance, delivered. */
  const delivered = async (): Promise<JobView> => {
    const placed = await call<{ job: JobView; approval: ApprovalView | null }>("market.hire", { agentId: "agent_1", listing: HAIKU, request: "A haiku about rain." });
    await call("approvals.decide", { approvalId: placed.approval!.id, approve: true });
    await vi.advanceTimersByTimeAsync(7_000);
    const job = await jobOf(placed.job.id);
    expect(job.status).toBe("delivered");
    return job;
  };
  /** The answer as the panel gets it, a refusal included. */
  const raw = (method: string, params: Record<string, unknown> = {}): Promise<MarketCallResult> => api.marketCall(method as never, params as never);
  return { page, call, raw, jobOf, mainCents, delivered, approvalFor: (placed: { approval: ApprovalView | null }) => placed.approval };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the preview's pretend Market", () => {
  it("keeps only a small fee per job and sets the rest aside to come back", async () => {
    const { call } = await market();
    const found = await call<{ networkFee: { usdCents: number } }>("market.find", { query: "haiku" });
    expect(found.networkFee.usdCents).toBe(10);
    const placed = await call<{ approval: ApprovalView }>("market.hire", { agentId: "agent_1", listing: HAIKU, request: "A haiku." });
    expect(placed.approval.fees.usdCents).toBe(10);
    expect(placed.approval.deposits.usdCents).toBe(83);
  });

  it("holds a turned-down delivery for the provider's dispute, names the first record's cost, and refunds when nobody disputes", async () => {
    const { page, call, jobOf, mainCents, delivered } = await market();
    const job = await delivered();
    expect(job.firstRecordCost?.usdCents).toBe(13);
    expect(job.turnDownRecorded).toBe(true);
    const held = (await call<{ job: JobView }>("jobs.refund", { jobId: job.id })).job;
    expect(held.status).toBe("in_review");
    expect(held.turnDown).toMatchObject({ disputable: true, disputed: false, ifNobodyActs: "buyer_refunded", bond: { usdCents: 100 } });
    expect(held.turnDown!.disputeEndsAt).toBe(Date.now() + 3 * 86_400_000);
    expect(held.statusText).toBe("You turned this down. The time to dispute it ends in 3 days. If nobody disputes it, the price comes back then.");
    // The record exists now: the next job names no cost.
    expect((await jobOf(job.id)).firstRecordCost).toBeNull();
    const before = await mainCents();
    page.__mockMarketRule(false);
    expect((await jobOf(job.id)).status).toBe("in_review");
    page.__mockMarketTurnDownEnds();
    const back = await jobOf(job.id);
    expect(back.status).toBe("refunded");
    expect(back.statusText).toBe("The provider did not dispute your turn-down in time, so the price came back.");
    expect((await mainCents()) - before).toBe(20);
  });

  it("rules only on a disputed turn-down, and gives the buyer the bond when it rules for them", async () => {
    const { page, call, jobOf, mainCents, delivered } = await market();
    const job = await delivered();
    await call("jobs.refund", { jobId: job.id });
    page.__mockMarketDispute();
    const disputed = await jobOf(job.id);
    expect(disputed.turnDown?.disputed).toBe(true);
    expect(disputed.reviewEndsAt).toBe(Date.now() + 3 * 86_400_000);
    const before = await mainCents();
    page.__mockMarketRule(false);
    expect((await jobOf(job.id)).status).toBe("refunded");
    expect((await mainCents()) - before).toBe(120);
  });

  it("lets the person dispute a turn-down of their agent's work for a bond, and pays the agent when the reviewers rule for it", async () => {
    const { page, call, jobOf } = await market();
    page.__mockMarketTurnedDown();
    const working = (await call<{ jobs: JobView[] }>("jobs.list", { role: "working" })).jobs[0]!;
    expect(working).toMatchObject({ role: "working", status: "in_review", canDispute: true, turnDown: { bond: { usdCents: 100 }, disputed: false } });
    // The agent's own money cannot cover the bond: said in SOL, which the panel says again in dollars.
    await expect(call("jobs.dispute", { jobId: working.id })).rejects.toMatchObject({
      code: "NOT_ENOUGH_MONEY",
      message: expect.stringMatching(/^Disputing this turn-down needs 0\.0117 SOL: the bond of 0\.01 SOL/),
    });
    await call("agents.fund", { agentId: "agent_1", amount: { usdCents: 200 } });
    const disputed = (await call<{ job: JobView }>("jobs.dispute", { jobId: working.id })).job;
    expect(disputed).toMatchObject({ canDispute: false, turnDown: { disputed: true } });
    const agentCents = async () =>
      (await call<{ agents: { id: string; balance: { usdCents: number } }[] }>("overview")).agents.find((agent) => agent.id === "agent_1")!.balance.usdCents;
    expect(await agentCents()).toBe(200 - 116);
    await expect(call("jobs.dispute", { jobId: working.id })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    page.__mockMarketRule(true);
    expect((await jobOf(working.id)).status).toBe("paid");
    expect(await agentCents()).toBe(200 + 40);
  });

  it("refuses the dispute of an agent the marketplace suspended, and its sentence says why", async () => {
    const { page, call, jobOf } = await market();
    page.__mockMarketTurnedDown();
    const working = (await call<{ jobs: JobView[] }>("jobs.list", { role: "working" })).jobs[0]!;
    expect(working.turnDown?.providerSuspended).toBe(false);
    page.__mockMarketSuspend(true);
    const held = await jobOf(working.id);
    expect(held).toMatchObject({ canDispute: false, turnDown: { providerSuspended: true, disputed: false } });
    expect(held.statusText).toBe(
      "The buyer turned this down. The marketplace has suspended your agent, and a suspended agent cannot dispute. When the time to dispute ends in 3 days, the price goes back to the buyer.",
    );
    await call("agents.fund", { agentId: "agent_1", amount: { usdCents: 200 } });
    await expect(call("jobs.dispute", { jobId: working.id })).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    // Let go, it may dispute again.
    page.__mockMarketSuspend(false);
    expect(await jobOf(working.id)).toMatchObject({ canDispute: true, turnDown: { providerSuspended: false } });
  });

  it("signs nothing for the marketplace while it is not on the wallet's revision, and says whether waiting helps", async () => {
    const { page, call, raw } = await market();
    const hire = { agentId: "agent_1", listing: HAIKU, request: "A haiku." };
    const placed = await call<{ approval: ApprovalView }>("market.hire", hire);
    page.__mockMarketGate("updating");
    expect(await raw("approvals.decide", { approvalId: placed.approval.id, approve: true })).toEqual({
      ok: false,
      error: { code: "NOT_AVAILABLE", message: expect.stringMatching(/^The marketplace program is still on revision 8/), retryable: true },
    });
    expect(await raw("market.hire", hire)).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE", retryable: true } });
    // Reading goes on, and saying no signs nothing.
    await call("overview");
    await call("approvals.decide", { approvalId: placed.approval.id, approve: false });
    page.__mockMarketGate("outdated");
    expect(await raw("market.hire", hire)).toMatchObject({ ok: false, error: { code: "NOT_AVAILABLE", retryable: false } });
    page.__mockMarketGate(null);
    await call("market.hire", hire);
  });

  it("sends the price back to the buyer when the agent lets its time run out", async () => {
    const { page, call, jobOf } = await market();
    page.__mockMarketTurnedDown();
    const working = (await call<{ jobs: JobView[] }>("jobs.list", { role: "working" })).jobs[0]!;
    page.__mockMarketTurnDownEnds();
    expect(await jobOf(working.id)).toMatchObject({ status: "refunded", canDispute: false, statusText: "This job was not paid. The price went back to the buyer." });
  });
});
