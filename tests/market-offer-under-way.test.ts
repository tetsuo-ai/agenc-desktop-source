/** Hotfix 0.1.18: what the rest of the app does with a request whose yes Market is still working on. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MarketOfferAsk } from "../src/shared/market.js";

const ask = (extra: Partial<MarketOfferAsk> = {}): MarketOfferAsk => ({
  id: "offer_1", agentId: "agent_1", agentName: "Claude Code", kind: "new", name: "Proofread", description: "Send a paragraph.",
  priceCents: 100, charged: false, cost: null, note: null, funding: null, network: "mainnet", createdAt: 1, expiresAt: Date.now() + 1000, ...extra,
}) as MarketOfferAsk;
afterEach(() => { vi.unstubAllGlobals(); });

describe("an under-way request in the rest of the app", () => {
  it("a yes told it is under way is no error, and a refusal still is", async () => {
    vi.stubGlobal("window", { agenc: { marketDecideOfferAsk: vi.fn()
      .mockResolvedValueOnce({ ok: true, underWay: true }).mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, message: "Market's check refused this listing." }) } });
    const { decideOfferAsk } = await import("../src/renderer/src/market.js");
    expect(await decideOfferAsk("offer_1", true, "q")).toBe("under-way");
    expect(await decideOfferAsk("offer_1", true, "q")).toBeUndefined();
    await expect(decideOfferAsk("offer_1", true, "q")).rejects.toThrow("Market's check refused this listing.");
  });

  it("the outcome is read through the preload, and a failed read is nothing kept", async () => {
    const read = vi.fn().mockResolvedValueOnce({ ok: true, words: "Done." }).mockRejectedValueOnce(new Error("closed"));
    vi.stubGlobal("window", { agenc: { marketOfferOutcome: read } });
    const { readOfferOutcome } = await import("../src/renderer/src/market.js");
    expect(await readOfferOutcome("offer_1")).toEqual({ ok: true, words: "Done." });
    expect(await readOfferOutcome("offer_1")).toBeNull();
  });

  it("waits for nobody: not in the sidebar's count, not a row to answer", async () => {
    const { marketWaitingCount } = await import("../src/renderer/src/market.js");
    const count = (offerAsks: MarketOfferAsk[]) => marketWaitingCount({ approvals: [], workAsks: [], offerAsks, deliveries: 0 });
    expect(count([ask(), ask({ id: "offer_2" })])).toBe(2);
    expect(count([ask({ underWay: true }), ask({ id: "offer_2" })])).toBe(1);
  });

  it("Market's own card draws no button while it is under way, and says why", async () => {
    vi.stubGlobal("window", { agenc: {} });
    const { OfferAskCard } = await import("../src/renderer/src/components/market/parts.js");
    const waiting = renderToStaticMarkup(createElement(OfferAskCard, { ask: ask(), onDecide: async () => undefined }));
    expect(waiting).toContain("No thanks");
    const underWay = renderToStaticMarkup(createElement(OfferAskCard, { ask: ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), onDecide: async () => undefined }));
    expect(underWay).toContain("Still publishing. This card updates when it is done.");
    expect(underWay).not.toContain("No thanks");
    expect(underWay).not.toContain("Retry");
  });
});
