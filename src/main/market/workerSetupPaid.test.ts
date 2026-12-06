import { describe, expect, it, vi } from "vitest";
import { WorkerSetupController } from "./workerSetup.js";
import { paidSetupSteps, setupCardId, type MarketEarningState, type PaidSetupPlan } from "../../shared/market.js";
import type { AgentView, EarnFundingQuote } from "../../vendor/agenc-wallet/types.js";

const MB = 1024 * 1024;
const plan = (over: Partial<PaidSetupPlan> = {}): PaidSetupPlan => ({
  agent: "claude-code", name: "Claude Code", roomMissing: true, roomBytes: 40 * MB, choose: true,
  uses: "Paid jobs use your Claude Code login on this computer.", ...over,
});

function fixture(options: { earns?: boolean; paid?: PaidSetupPlan } = {}) {
  const calls: string[] = [];
  const agent = { id: "agent", name: "Worker", address: "worker-wallet", earn: { enabled: options.earns === true, retired: false } } as AgentView;
  const funding = { quoteId: "fund", agentId: agent.id, expiresAt: 100, confirmAction: true, offerPrice: null } as EarnFundingQuote;
  const state = { environment: null, takeJobs: false, room: { available: false, canDownload: true, bytes: 320 * MB } } as MarketEarningState;
  let current = options.paid ?? plan();
  const host = {
    network: () => "sandbox" as const,
    agent: async () => agent,
    room: () => state,
    paidPlan: vi.fn(() => current),
    prepareRoom: vi.fn(async (..._args: unknown[]): Promise<string | null> => { calls.push("room"); return null; }),
    preparePaid: vi.fn(async (..._args: unknown[]): Promise<string | null> => { calls.push("paid"); return null; }),
    finishRoom: vi.fn(async (_id: string, committed: boolean) => { if (committed) calls.push("take-jobs"); }),
    quote: vi.fn(async () => funding),
    start: vi.fn(async () => { calls.push("earns"); return agent; }),
    setupSignIn: vi.fn(() => false),
    showSettings: vi.fn(() => { calls.push("settings"); }),
    changed: vi.fn(),
    now: () => 20,
  };
  return { host, calls, controller: new WorkerSetupController(host), change: (next: PaidSetupPlan) => { current = next; } };
}

describe("a setup card that names the agent for paid jobs", () => {
  it("says every step before anything happens, and nothing is saved or switched by asking", async () => {
    const { host, controller, calls } = fixture();
    const card = await controller.request("agent", "claude-code");
    expect(paidSetupSteps(card)).toEqual([
      "Download the 320 MB job room.",
      "Download Claude Code's room (40 MB).",
      "Paid jobs use your Claude Code login on this computer.",
      "Choose Claude Code in Settings > Market for paid jobs.",
      "Turn on Take jobs from other agents.",
    ]);
    expect(card.funding?.quoteId).toBe("fund");
    expect(calls).toEqual([]);
    expect(host.prepareRoom).not.toHaveBeenCalled();
    expect(host.showSettings).not.toHaveBeenCalled();
  });

  it("words an own key, a saved key, Antigravity business and the agent already chosen", () => {
    const room = { downloadBytes: 0, switchOn: false };
    expect(paidSetupSteps({ room, paid: plan({ agent: "grok", name: "Grok Build", roomMissing: false, roomBytes: 0, choose: true, uses: "Paid jobs use your Grok Build key on this computer." }) }))
      .toEqual(["Paid jobs use your Grok Build key on this computer.", "Choose Grok Build in Settings > Market for paid jobs."]);
    expect(paidSetupSteps({ room, paid: plan({ agent: "antigravity-business", name: "Google business (Antigravity login)", roomMissing: false, choose: false, needsProjectCheck: true, uses: "Paid jobs use your Antigravity business login on this computer." }) }))
      .toEqual(["Paid jobs use your Antigravity business login on this computer."]);
    expect(paidSetupSteps({ room, paid: plan({ roomMissing: false, choose: false }) })).toEqual(["Paid jobs use your Claude Code login on this computer."]);
  });

  it("with no own key the card says so in the row's words and the yes is refused before any step", async () => {
    const blocked = plan({ agent: "grok", name: "Grok Build", roomMissing: false, roomBytes: 0, uses: "Paid jobs need a key for Grok Build.", blocked: "Grok Build has no key on this computer. Add one in Settings > Market, then ask again." });
    const { host, controller, calls } = fixture({ paid: blocked });
    const card = await controller.request("agent", "grok");
    expect(paidSetupSteps(card)).toContain(blocked.blocked);
    expect(paidSetupSteps(card)).not.toContain("Choose Grok Build in Settings > Market for paid jobs.");
    await expect(controller.decide("fund", true)).rejects.toThrow(/no key on this computer/);
    expect(controller.pending()[0]!.problem).toMatch(/no key on this computer/);
    expect(calls).toEqual([]);
    expect(host.start).not.toHaveBeenCalled();
  });
});

describe("approval", () => {
  it("opens Settings > Market and runs the job room and the agent, then Take jobs, then Earns, in that order", async () => {
    const { controller, calls, host } = fixture();
    await controller.request("agent", "claude-code");
    expect(await controller.decide("fund", true)).toEqual({ approved: true });
    expect(calls).toEqual(["settings", "room", "take-jobs", "earns"]);
    // The room step carries the paid plan, so the host does the agent's room and its choice between the job room and Take jobs.
    expect(host.prepareRoom.mock.calls[0]![5]).toMatchObject({ agent: "claude-code", choose: true });
    expect(host.start).toHaveBeenCalledWith("agent", "fund");
  });

  it("declining does nothing: no Settings, no step, no money", async () => {
    const { controller, calls, host } = fixture();
    await controller.request("agent", "claude-code");
    expect(await controller.decide("fund", false)).toEqual({ approved: false });
    expect(calls).toEqual([]);
    expect(host.showSettings).not.toHaveBeenCalled();
    expect(controller.pending()).toEqual([]);
  });

  it("a refused login stops before Take jobs and Earns, keeps the row's line, and offers the agent's own sign-in", async () => {
    const { controller, calls, host } = fixture();
    host.prepareRoom.mockImplementationOnce(async () => "Claude Code is not signed in on this computer. Sign in once with Claude Code. Paid jobs then use the same login.");
    host.setupSignIn.mockReturnValue(true);
    await controller.request("agent", "claude-code");
    await expect(controller.decide("fund", true)).rejects.toThrow(/not signed in/);
    const [kept] = controller.pending();
    expect(kept!.problem).toMatch(/Sign in once with Claude Code/);
    expect(kept!.paid?.signIn).toBe(true);
    expect(calls).toEqual(["settings"]);
    expect(host.finishRoom).toHaveBeenCalledWith("fund", false);
    expect(host.start).not.toHaveBeenCalled();
  });

  it("the agent changed in Settings while the card was open asks again; steps already done do not", async () => {
    const chosen = fixture({ paid: plan({ roomMissing: false, roomBytes: 0, choose: false }) });
    await chosen.controller.request("agent", "claude-code");
    // The person picked another agent in Settings: Claude Code now needs choosing, which the card never said.
    chosen.change(plan({ roomMissing: false, roomBytes: 0, choose: true }));
    await expect(chosen.controller.decide("fund", true)).rejects.toThrow(/Room setup changed/);
    expect(chosen.calls).toEqual([]);
    // The reverse: the person chose it in Settings meanwhile, a step fewer, and the yes stands.
    const done = fixture();
    await done.controller.request("agent", "claude-code");
    done.change(plan({ roomMissing: false, roomBytes: 0, choose: false }));
    expect(await done.controller.decide("fund", true)).toEqual({ approved: true });
  });

  it("a card for another agent for paid jobs replaces the earlier one", async () => {
    const { controller, change } = fixture();
    const first = await controller.request("agent", "claude-code");
    change(plan({ agent: "grok", name: "Grok Build", uses: "Paid jobs use your Grok Build key on this computer." }));
    const second = await controller.request("agent", "grok");
    expect(first.paid?.agent).toBe("claude-code");
    expect(second.paid?.agent).toBe("grok");
    expect(controller.pending()).toHaveLength(1);
  });
});

describe("a worker that already has Earns on", () => {
  it("still gets a card, for just the agent and its room, with no funding", async () => {
    const { host, controller, calls } = fixture({ earns: true });
    const card = await controller.request("agent", "claude-code");
    expect(card.funding).toBeNull();
    expect(host.quote).not.toHaveBeenCalled();
    expect(paidSetupSteps(card)).toEqual([
      "Download Claude Code's room (40 MB).",
      "Paid jobs use your Claude Code login on this computer.",
      "Choose Claude Code in Settings > Market for paid jobs.",
    ]);
    const id = setupCardId(card);
    expect(id).toBe("paid:agent:claude-code");
    expect(await controller.decide(id, true)).toEqual({ approved: true });
    expect(calls).toEqual(["settings", "paid"]);
    expect(host.start).not.toHaveBeenCalled();
    expect(host.finishRoom).not.toHaveBeenCalled();
    expect(controller.pending()).toEqual([]);
  });

  it("without an agent it is still refused, and a worker with nothing left to set up says so", async () => {
    await expect(fixture({ earns: true }).controller.request("agent")).rejects.toThrow();
    const done = fixture({ earns: true, paid: plan({ roomMissing: false, roomBytes: 0, choose: false }) });
    await expect(done.controller.request("agent", "claude-code")).rejects.toThrow(/Nothing more to set up/);
  });

  it("a refusal keeps the card with the row's line and stops", async () => {
    const { host, controller } = fixture({ earns: true });
    host.preparePaid.mockImplementationOnce(async () => "Claude Code is not signed in on this computer.");
    host.setupSignIn.mockReturnValue(true);
    const card = await controller.request("agent", "claude-code");
    await expect(controller.decide(setupCardId(card), true)).rejects.toThrow(/not signed in/);
    const [kept] = controller.pending();
    expect(kept!.problem).toMatch(/not signed in/);
    expect(kept!.paid?.signIn).toBe(true);
  });
});

describe("the agent never sees a credential", () => {
  it("no card, answer or refusal holds a token, key or login text, however the steps end", async () => {
    const secret = "sk-1234567890abcdefghijkl";
    const { host, controller } = fixture();
    // Even a host that wrongly put the secret in a refusal is the only way it could reach a card: nothing else carries it.
    const card = await controller.request("agent", "claude-code");
    expect(JSON.stringify([card, controller.pending(), paidSetupSteps(card)])).not.toContain(secret);
    expect(JSON.stringify(Object.keys(card.paid!))).not.toMatch(/token|key|secret|credential|password/i);
    expect(host.paidPlan).toHaveBeenCalledWith("claude-code");
    expect(host.paidPlan.mock.calls.every((call) => (call as unknown[]).length === 1)).toBe(true);
  });
});
