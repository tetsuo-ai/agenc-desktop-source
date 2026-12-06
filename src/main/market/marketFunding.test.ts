/**
 * The main process's door to the selling wallet's funding quote and the
 * person's yes to it (agenc-protocol #358): `earn.quote` reads what earning
 * or a service would take from the main balance, and `earn.approveFunding`
 * moves at most that, once. Both are the owner's, made by the host on its
 * own connection; only what a quote is made of goes to the wallet.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { MarketCallResult } from "../../shared/market.js";
import { MarketHost, earnQuoteParams } from "./marketHost.js";

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const QUOTE = {
  quoteId: "fund_1", agentId: "agent_1", expiresAt: 1, offerPrice: usd(150),
  registration: usd(80), listings: usd(20), checks: usd(5), workingReserve: usd(15), networkReserve: usd(1),
  agentBalance: usd(0), requiredBalance: usd(121), fromMain: usd(121), transferFee: usd(0), totalFromMain: usd(121),
  dailyRemaining: usd(0), requiresApproval: true,
};

function host(answer: (method: string, params: unknown) => MarketCallResult) {
  const created = new MarketHost({
    userDataPath: mkdtempSync(join(tmpdir(), "agenc-market-funding-")),
    resolveService: () => null,
    resolveNode: () => "/nonexistent/node",
    serviceEnv: () => ({}),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null,
    onState: () => {},
    onEvent: () => {},
    log: () => {},
  });
  const calls: Array<[string, unknown]> = [];
  vi.spyOn(created, "call").mockImplementation(async (method, params) => {
    calls.push([method, params]);
    return answer(method, params);
  });
  return { host: created, calls };
}

describe("a funding quote and the person's yes to it", () => {
  it("takes only what a quote is made of", () => {
    expect(earnQuoteParams({ agentId: "agent_1" })).toEqual({ agentId: "agent_1" });
    expect(earnQuoteParams({ agentId: "agent_1", offerId: "offer_1", extra: "dropped" })).toEqual({ agentId: "agent_1", offerId: "offer_1" });
    const offer = { name: "Logo ideas", summary: "Three logo ideas.", price: { usdCents: 150 }, note: "dropped" };
    expect(earnQuoteParams({ agentId: "agent_1", offer })).toEqual({
      agentId: "agent_1",
      offer: { name: "Logo ideas", summary: "Three logo ideas.", price: { usdCents: 150 } },
    });
    expect(earnQuoteParams({ agentId: "agent_1", offer: { ...offer, price: { lamports: "150000000" } } })?.offer?.price).toEqual({ lamports: "150000000" });
    expect(earnQuoteParams({ agentId: "agent_1", offer: { ...offer, deliverySecs: 1800 } })?.offer?.deliverySecs).toBe(1800);
    for (const wrong of [
      ...[0, 1.5, 31_536_001, "1800"].map(deliverySecs => ({ agentId: "agent_1", offer: { ...offer, deliverySecs } })),
      null, "agent_1", {}, { agentId: "" }, { agentId: 7 }, { agentId: "agent_1", offerId: 3 },
      { agentId: "agent_1", offer: null }, { agentId: "agent_1", offer: { name: "x", summary: "y" } },
      { agentId: "agent_1", offer: { name: "x", summary: "y", price: { usdCents: 1.5 } } },
      { agentId: "agent_1", offer: { name: "x", summary: "y", price: { usdCents: 0 } } },
      { agentId: "agent_1", offer: { name: "x", summary: "y", price: { lamports: "-1" } } },
      { agentId: "agent_1", offer: { name: "x", summary: "y", price: { usdCents: 5, lamports: "5" } } },
    ]) {
      expect(earnQuoteParams(wrong), JSON.stringify(wrong)).toBeNull();
    }
  });

  it("reads the quote as the owner and hands it back as it came", async () => {
    const { host: market, calls } = host(() => ({ ok: true, result: QUOTE }));
    const offer = { name: "Logo ideas", summary: "Three logo ideas.", price: { usdCents: 150 } };
    await expect(market.earnQuote({ agentId: "agent_1", offer })).resolves.toEqual({ ok: true, quote: QUOTE });
    expect(calls).toEqual([["earn.quote", { agentId: "agent_1", offer }]]);
  });

  it("asks the wallet nothing for a request that is not a quote, and passes a refusal on", async () => {
    const refused = host(() => ({ ok: false, error: { code: "NOT_FOUND", message: "That service does not exist." } }));
    await expect(refused.host.earnQuote({ agentId: "" })).resolves.toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
    expect(refused.calls).toEqual([]);
    await expect(refused.host.earnQuote({ agentId: "agent_1", offerId: "gone" })).resolves.toEqual({
      ok: false, error: { code: "NOT_FOUND", message: "That service does not exist." },
    });
    // A quote for another agent than the one asked about is not that quote.
    const other = host(() => ({ ok: true, result: { ...QUOTE, agentId: "agent_2" } }));
    await expect(other.host.earnQuote({ agentId: "agent_1" })).resolves.toMatchObject({ ok: false, error: { code: "INTERNAL" } });
  });

  it("sends a yes to one quote by its id, and says when the quote is gone", async () => {
    const agent = { id: "agent_1", name: "My assistant" };
    const { host: market, calls } = host(() => ({ ok: true, result: agent }));
    await expect(market.approveEarnFunding("fund_1")).resolves.toEqual({ ok: true, agent });
    expect(calls).toEqual([["earn.approveFunding", { quoteId: "fund_1" }]]);
    for (const wrong of ["", "fund 1", "x".repeat(200), 7 as unknown as string]) {
      await expect(market.approveEarnFunding(wrong)).resolves.toMatchObject({ ok: false, error: { code: "BAD_REQUEST" } });
    }
    expect(calls).toHaveLength(1);
    const expired = host(() => ({ ok: false, error: { code: "BAD_REQUEST", message: "That funding quote expired or was already used. Get a new quote." } }));
    await expect(expired.host.approveEarnFunding("fund_2")).resolves.toEqual({
      ok: false, error: { code: "BAD_REQUEST", message: "That funding quote expired or was already used. Get a new quote." },
    });
  });
});
