import { expect, it, vi } from "vitest";
import { WorkerSetupController } from "./workerSetup.js";
import type { MarketEarningState } from "../../shared/market.js";
import type {
  AgentView,
  EarnFundingQuote,
} from "../../vendor/agenc-wallet/types.js";

function fixture() {
  let now = 20;
  const agent = {
    id: "agent",
    name: "Worker",
    address: "worker-wallet",
    earn: { enabled: false, retired: false },
  } as AgentView;
  const funding = {
    quoteId: "fund",
    agentId: agent.id,
    expiresAt: 100,
    confirmAction: true,
    offerPrice: null,
  } as EarnFundingQuote;
  const room = {
    environment: null,
    takeJobs: false,
    room: { available: false, canDownload: true, bytes: 320 },
  } as MarketEarningState;
  const host = {
    network: () => "sandbox" as const,
    agent: async () => agent,
    room: () => room,
    prepareRoom: vi.fn(async (): Promise<string | null> => null),
    finishRoom: vi.fn(async () => {}),
    quote: vi.fn(async () => funding),
    start: vi.fn(async () => agent),
    changed: vi.fn(),
    now: () => now,
  };
  return {
    host,
    controller: new WorkerSetupController(host),
    expire: () => {
      now = 101;
    },
  };
}
it("prepares the reviewed room and consumes the exact quote once, without listing an offer", async () => {
  const { host, controller } = fixture();
  const card = await controller.request("agent");
  expect(await controller.request("agent")).toEqual(card);
  expect(host.quote).toHaveBeenCalledTimes(1);
  expect(card.room).toEqual({ downloadBytes: 320, switchOn: true });
  expect(host.start).not.toHaveBeenCalled();
  expect(await controller.decide("fund", true)).toEqual({ approved: true });
  expect(host.start).toHaveBeenCalledWith("agent", "fund");
  expect(host.finishRoom).toHaveBeenCalledWith("fund", true);
  await expect(controller.decide("fund", true)).rejects.toThrow();
});
it("declines without preparing and refuses expired funding after a download", async () => {
  const { controller, host, expire } = fixture();
  await controller.request("agent");
  await controller.decide("fund", false);
  expect(host.prepareRoom).not.toHaveBeenCalled();
  await controller.request("agent");
  host.prepareRoom.mockImplementation(async () => {
    expire();
    return null;
  });
  await expect(controller.decide("fund", true)).rejects.toThrow(/expired/);
  expect(host.start).not.toHaveBeenCalled();
  expect(host.finishRoom).toHaveBeenCalledWith("fund", false);
});
it("keeps the approved room available after a lost funding reply and never retries a send", async () => {
  const { controller, host } = fixture();
  await controller.request("agent");
  host.start.mockRejectedValueOnce(new Error("connection closed"));
  await expect(controller.decide("fund", true)).rejects.toThrow(/closed/);
  expect(host.finishRoom).toHaveBeenCalledWith("fund", true);
  // The card stays and says the outcome is unknown, with no second send.
  const [kept] = controller.pending();
  expect(kept).toMatchObject({ outcomeUnknown: true });
  expect(kept!.problem).toMatch(/could not tell whether the setup went through.*connection closed/);
  await expect(controller.decide("fund", true)).rejects.toThrow(/could not tell/);
  expect(host.start).toHaveBeenCalledTimes(1);
  await controller.decide("fund", false);
  expect(controller.pending()).toEqual([]);
});

// A tester's Mac, 0.1.16 real test 2: on practice money the room step refused
// in 0 ms, and the card vanished with the error unseen.
it("keeps a card whose setup stopped, with the reason and a Retry that sends the same quote", async () => {
  const { controller, host } = fixture();
  await controller.request("agent");
  host.prepareRoom.mockResolvedValueOnce("Service setup stopped. The service was not published.");
  await expect(controller.decide("fund", true)).rejects.toThrow(/stopped/);
  expect(host.start).not.toHaveBeenCalled();
  expect(host.finishRoom).toHaveBeenCalledWith("fund", false);
  const [kept] = controller.pending();
  expect(kept).toMatchObject({ problem: "Service setup stopped. The service was not published." });
  expect(kept!.preparing).toBeUndefined();
  expect(kept!.outcomeUnknown).toBeUndefined();
  expect(await controller.decide("fund", true)).toEqual({ approved: true });
  expect(host.start).toHaveBeenCalledWith("agent", "fund");
  expect(controller.pending()).toEqual([]);
});

/**
 * The funding quote lives five minutes and the first setup downloads the job
 * room, which takes longer. After the room is ready the quote is read again:
 * the same figures go on under the yes already given, with the new quote;
 * any other figure needs a new yes on a new card. The ended quote is never sent.
 */
function slowRoom(next: (quote: EarnFundingQuote) => Partial<EarnFundingQuote> | Error) {
  let now = 20;
  const money = (lamports: string) => ({ lamports, usdCents: null });
  const agent = { id: "agent", name: "Worker", address: "worker-wallet", earn: { enabled: false, retired: false } } as AgentView;
  const first = { quoteId: "fund_1", agentId: "agent", expiresAt: 100, confirmAction: true, offerPrice: null,
    fromMain: money("3450000"), totalFromMain: money("3455000"), transferFee: money("5000"), workingReserve: money("3000000") } as unknown as EarnFundingQuote;
  const room = { environment: null, takeJobs: false, room: { available: false, canDownload: true, bytes: 320 } } as MarketEarningState;
  let reads = 0;
  const host = {
    network: () => "sandbox" as const,
    agent: async () => agent,
    room: () => room,
    // The download takes longer than the quote lives, and leaves the room on this computer.
    prepareRoom: vi.fn(async (): Promise<string | null> => { now += 400; (room.room as { available: boolean }).available = true; return null; }),
    finishRoom: vi.fn(async () => {}),
    quote: vi.fn(async () => {
      reads += 1;
      if (reads === 1) return first;
      const made = next(first);
      if (made instanceof Error) throw made;
      return { ...first, quoteId: `fund_${reads}`, expiresAt: now + 300, ...made } as EarnFundingQuote;
    }),
    start: vi.fn(async () => agent),
    changed: vi.fn(),
    now: () => now,
  };
  return { host, controller: new WorkerSetupController(host), first };
}

it("goes on with a new quote of the very same figures after a slow room download, and never sends the ended quote", async () => {
  const { host, controller } = slowRoom(() => ({}));
  await controller.request("agent");
  expect(await controller.decide("fund_1", true)).toEqual({ approved: true });
  expect(host.quote).toHaveBeenCalledTimes(2);
  expect(host.start.mock.calls).toEqual([["agent", "fund_2"]]);
  expect(host.finishRoom).toHaveBeenCalledWith("fund_1", true);
  expect(controller.pending()).toEqual([]);
});

it.each([
  ["the amount from the main balance", { fromMain: { lamports: "3450001", usdCents: null } }],
  ["the transfer fee", { transferFee: { lamports: "5001", usdCents: null } }],
  ["a figure that was not there before", { shortfall: { lamports: "1", usdCents: null } }],
] as Array<[string, Partial<EarnFundingQuote>]>)("asks for a new yes when %s changed while the room was prepared", async (_what, change) => {
  const { host, controller } = slowRoom(() => change);
  await controller.request("agent");
  await expect(controller.decide("fund_1", true)).rejects.toThrow(/figures changed.*nothing was sent.*approve again/i);
  expect(host.start).not.toHaveBeenCalled();
  expect(host.finishRoom).toHaveBeenCalledWith("fund_1", false);
  // The new figures wait on their own card, with the room as it is now. No yes was carried over.
  const [card] = controller.pending();
  expect(card).toMatchObject({ agentId: "agent", recipient: "worker-wallet", room: { downloadBytes: 0, switchOn: true }, funding: { quoteId: "fund_2", ...change } });
  expect(card).not.toHaveProperty("preparing");
  expect(controller.pending()).toHaveLength(1);
  // The ended card cannot be approved again.
  await expect(controller.decide("fund_1", true)).rejects.toThrow(/Refresh/);
  expect(host.start).not.toHaveBeenCalled();
  // The person's yes to the new figures sends exactly that quote, once.
  host.prepareRoom.mockImplementation(async () => null);
  expect(await controller.decide("fund_2", true)).toEqual({ approved: true });
  expect(host.start.mock.calls).toEqual([["agent", "fund_2"]]);
});

it.each([
  ["cannot be read", () => new Error("The wallet service is not running.")],
  ["is for another agent", () => ({ agentId: "other" })],
  ["lists a service", () => ({ offerPrice: { lamports: "1", usdCents: 1 } })],
  ["needs no approval", () => ({ confirmAction: false })],
  ["has already ended", () => ({ expiresAt: 0 })],
] as Array<[string, () => Partial<EarnFundingQuote> | Error]>)("sends nothing when the quote read again %s", async (_what, next) => {
  const { host, controller } = slowRoom(next);
  await controller.request("agent");
  await expect(controller.decide("fund_1", true)).rejects.toThrow();
  expect(host.start).not.toHaveBeenCalled();
  expect(host.finishRoom).toHaveBeenCalledWith("fund_1", false);
  // The card stays and says why; nothing was sent.
  expect(controller.pending()).toHaveLength(1);
  expect(controller.pending()[0]!.problem).toBeTruthy();
  expect(controller.pending()[0]!.outcomeUnknown).toBeUndefined();
});

it("does not read the quote again while the approved one still stands", async () => {
  const { host, controller } = slowRoom(() => ({}));
  host.prepareRoom.mockImplementation(async () => null);
  await controller.request("agent");
  expect(await controller.decide("fund_1", true)).toEqual({ approved: true });
  expect(host.quote).toHaveBeenCalledTimes(1);
  expect(host.start.mock.calls).toEqual([["agent", "fund_1"]]);
});

// Built app on practice money (0.1.16 real test 2 rerun): the wallet refused
// the funding ("Review the job room and its exact funding quote.") because
// Take jobs went on only after it. The approved switch goes on first.
it("turns the approved switch on before it sends the funding", async () => {
  const { controller, host } = fixture();
  await controller.request("agent");
  await controller.decide("fund", true);
  expect(host.finishRoom.mock.invocationCallOrder[0]).toBeLessThan(host.start.mock.invocationCallOrder[0]!);
  expect(host.finishRoom).toHaveBeenCalledTimes(1);
});

it("retries a stopped setup whose room came down meanwhile, without a new card", async () => {
  const { controller, host } = fixture();
  const card = await controller.request("agent");
  host.prepareRoom.mockResolvedValueOnce("The job room self-test did not finish. Check the room and retry.");
  await expect(controller.decide("fund", true)).rejects.toThrow(/self-test/);
  // The download finished before the self-test stopped.
  (host.room().room as { available: boolean }).available = true;
  expect(card.room.downloadBytes).toBe(320);
  expect(await controller.decide("fund", true)).toEqual({ approved: true });
});

// Money review item 5: a plain wallet refusal is an answer, not "unknown".
it("shows a wallet refusal with its reason, Retry and Take jobs on, and a Retry reads new figures", async () => {
  const { controller, host } = fixture();
  await controller.request("agent");
  host.start.mockRejectedValueOnce(Object.assign(new Error("This funding quote was already used."), { code: "PRICE_CHANGED" }));
  await expect(controller.decide("fund", true)).rejects.toThrow(/already used/);
  const [kept] = controller.pending();
  expect(kept!.outcomeUnknown).toBeUndefined();
  expect(kept!.problem).toBe("This funding quote was already used. Take jobs is on. Nothing was sent.");
  // Retry asks the wallet again: the refused quote is never sent twice.
  host.quote.mockResolvedValueOnce({ ...kept!.funding!, quoteId: "fund_2" });
  expect(await controller.decide("fund", true)).toEqual({ approved: true });
  expect(host.start).toHaveBeenNthCalledWith(2, "agent", "fund_2");
});

it("keeps unknown for no answer, a timeout or a lost connection only", async () => {
  const { noAnswer } = await import("./workerSetup.js");
  expect(noAnswer(new Error("socket closed"))).toBe(true);
  expect(noAnswer(Object.assign(new Error("x"), { code: "NETWORK" }))).toBe(true);
  expect(noAnswer(Object.assign(new Error("x"), { code: "INTERNAL" }))).toBe(true);
  for (const code of ["PRICE_CHANGED", "NOT_ENOUGH_MONEY", "BAD_REQUEST", "NOT_AVAILABLE", "BUSY", "NOT_ALLOWED"])
    expect(noAnswer(Object.assign(new Error("x"), { code }))).toBe(false);
});

// Money review item 7: worker setup reused the service's "The service was not published".
it("words a stopped worker setup as its own, with no service named", async () => {
  const { setupHalted } = await import("./workerSetup.js");
  expect(setupHalted("worker")).toBe("Worker setup stopped. Nothing was sent.");
  expect(setupHalted("worker")).not.toMatch(/service/i);
  expect(setupHalted("service")).toBe("Service setup stopped. The service was not published.");
});

// 0.1.22 D: a funding quote is many Solana reads, so it may take a while on mainnet, but never forever.
it("waits for a slow funding quote within its bound, and says it when one does not come, with nothing sent", async () => {
  const { SETUP_QUOTE_LATE } = await import("./workerSetup.js");
  const { host } = fixture();
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  const quote = host.quote.getMockImplementation()!;
  host.quote.mockImplementationOnce(async () => { await slow; return quote(); });
  const controller = new WorkerSetupController({ ...host, quoteMs: 2_000 });
  const asking = controller.request("agent");
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  expect((await asking).funding?.quoteId).toBe("fund");

  // One that never comes ends at the bound: no card, and the next yes reads no figures it never had.
  const never = new WorkerSetupController({ ...host, quote: vi.fn(() => new Promise<EarnFundingQuote>(() => {})), quoteMs: 50 });
  await expect(never.request("agent")).rejects.toThrow(SETUP_QUOTE_LATE);
  expect(never.pending()).toEqual([]);
  expect(host.start).not.toHaveBeenCalled();
});

it("keeps the card with the reason when the figures read again after the room do not come in time", async () => {
  const { SETUP_QUOTE_LATE } = await import("./workerSetup.js");
  const { host, expire } = fixture();
  const controller = new WorkerSetupController({ ...host, quoteMs: 50 });
  await controller.request("agent");
  host.prepareRoom.mockImplementationOnce(async () => {
    expire();
    return null;
  });
  host.quote.mockImplementationOnce(() => new Promise<EarnFundingQuote>(() => {}));
  await expect(controller.decide("fund", true)).rejects.toThrow(SETUP_QUOTE_LATE);
  expect(host.start).not.toHaveBeenCalled();
  expect(host.finishRoom).toHaveBeenCalledWith("fund", false);
  expect(controller.pending()[0]).toMatchObject({ problem: SETUP_QUOTE_LATE });
});
