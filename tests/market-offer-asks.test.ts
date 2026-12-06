/**
 * Every change to an agent's service that a chat asks for (market_offer) waits
 * for the person in Market: above every place and in the card over the app,
 * with what a buyer pays, what it costs that does not come back, and that its
 * words are public. Plain words only, as everywhere in Market.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { MarketOfferAsk, MarketOfferFunding } from "../src/shared/market.js";
import type { Money, WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import type { MarketData } from "../src/renderer/src/market.js";
import { NeedsYou, OfferAskCard } from "../src/renderer/src/components/market/MarketPane.js";
import { MarketApprovalToast } from "../src/renderer/src/components/market/MarketApprovalToast.js";
import { ActionError } from "../src/renderer/src/components/market/parts.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
/** The words Market never puts on screen (scripts/check-market-preview.cjs). */
const FORBIDDEN = /\b(escrow|lamports?|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair|private key|smart contract|token account)\b/i;

const ask = (kind: MarketOfferAsk["kind"], cost: number | null = 45, patch: Partial<MarketOfferAsk> = {}): MarketOfferAsk => ({
  id: `offer_${kind}`, agentId: "agent_1", agentName: "My assistant", kind, name: "Security Code Reporter",
  description: "A security report on the code you send: what is wrong and how to fix it.", priceCents: 1_000,
  charged: kind === "new" || kind === "words", cost: kind === "new" || kind === "words" ? cost : null, note: null,
  funding: null, network: "mainnet", createdAt: 0, expiresAt: 60_000, ...patch,
});

/** The wallet's figures for a change, as the main process hands them on; they hold for a long while here. */
const FUNDING: MarketOfferFunding = {
  fromMainCents: 352, feesCents: 46, keptCents: 306, dailyLeftCents: 1_000, needsApproval: false, approvalText: null, expiresAt: Date.now() + 3_600_000,
};
const NEEDS_YES: MarketOfferFunding = {
  ...FUNDING, dailyLeftCents: 100, needsApproval: true, approvalText: "Needs your approval: moving $3.52 from your main balance.",
};

function data(offerAsks: readonly MarketOfferAsk[]): MarketData {
  const overview = { network: "mainnet", agents: [], main: { address: "", balance: usd(0), balanceKnown: true, spent: usd(0) } } as unknown as WalletOverview;
  return { overview, approvals: [], offerAsks, buying: [], working: [], activity: [] };
}

const text = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ").trim();
const noop = async () => {};

describe("a service change waiting for the person", () => {
  it("names the agent, the service, the price, its cost and that its words are public", () => {
    const shown = text(renderToStaticMarkup(createElement(OfferAskCard, { ask: ask("new"), onDecide: noop })));
    expect(shown).toContain("My assistant wants to offer Security Code Reporter");
    expect(shown).toContain("A security report on the code you send");
    expect(shown).toContain("Price a buyer pays $10.00");
    expect(shown).toContain("Putting it on offer, not returned $0.45");
    expect(shown).toContain("Anyone can read its name, description and price.");
    expect(shown).toContain("Offer it");
    expect(shown).toContain("No thanks");
    const words = text(renderToStaticMarkup(createElement(OfferAskCard, { ask: ask("words", 10), onDecide: noop })));
    expect(words).toContain("My assistant wants new words for Security Code Reporter");
    expect(words).toContain("Safety check of the new words, not returned $0.10");
    expect(words).toContain("Save the new words");
    for (const shownText of [shown, words, text(renderToStaticMarkup(createElement(OfferAskCard, { ask: ask("back"), onDecide: noop })))]) {
      expect(FORBIDDEN.test(shownText), shownText).toBe(false);
      expect(shownText).not.toContain("—");
    }
  });

  it.each([false, true])("shows the proposed period before saving it (compact %s)", compact => {
    const shown = text(renderToStaticMarkup(createElement(OfferAskCard, {
      ask: ask("delivery", null, { deliverySecs: 1800, funding: FUNDING }), compact, onDecide: noop,
    })));
    expect(shown).toContain("Delivery within 30 minutes of hire.");
    expect(shown).toContain("Save the delivery period");
  });

  it("asks for a new price, a pause and a retire too, with what each one means and no cost to read", () => {
    const shown = (kind: MarketOfferAsk["kind"]) => text(renderToStaticMarkup(createElement(OfferAskCard, { ask: ask(kind), onDecide: noop })));
    const price = shown("price");
    expect(price).toContain("My assistant wants a new price for Security Code Reporter");
    expect(price).toContain("Anyone can read the new price. A small network fee comes from My assistant's own money.");
    expect(price).toContain("Save the new price");
    const pause = shown("pause");
    expect(pause).toContain("My assistant wants to take Security Code Reporter off offer");
    expect(pause).toContain("Nobody can hire it until it is put back on offer.");
    expect(pause).toContain("Take it off offer");
    const retire = shown("retire");
    expect(retire).toContain("My assistant wants to retire Security Code Reporter");
    expect(retire).toContain("It comes off offer for good: My assistant cannot offer it again, but you still can, in Market.");
    expect(retire).toContain("Retire it");
    for (const shownText of [price, pause, retire]) {
      expect(shownText).not.toContain("not returned");
      expect(shownText).not.toContain("Cost unavailable");
      expect(FORBIDDEN.test(shownText), shownText).toBe(false);
      expect(shownText).not.toContain("—");
    }
    // When it takes effect, said by the main process.
    expect(text(renderToStaticMarkup(createElement(OfferAskCard, { ask: ask("new", 45, { note: "It goes on offer when Earns is on for My assistant." }), onDecide: noop }))))
      .toContain("It goes on offer when Earns is on for My assistant.");
  });

  it("cannot be approved when its cost could not be read", () => {
    const html = renderToStaticMarkup(createElement(OfferAskCard, { ask: ask("new", null), onDecide: noop }));
    expect(text(html)).toContain("Cost unavailable");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Cost unavailable/);
  });

  it("shows the wallet's figures for a change that moves money: from the main balance, the fees, what is kept and what is left today", () => {
    for (const kind of ["new", "words", "price", "back"] as const) {
      const shown = text(renderToStaticMarkup(createElement(OfferAskCard, { ask: ask(kind, 45, { funding: FUNDING }), onDecide: noop })));
      expect(shown, kind).toContain("From your main balance $3.52");
      expect(shown, kind).toContain("Fees, not returned $0.46");
      expect(shown, kind).toContain("Kept for taking jobs, in My assistant's own money $3.06");
      expect(shown, kind).toContain("My assistant may still take on its own today $10.00");
      // The figures replace the old guesses.
      expect(shown, kind).not.toContain("may be set aside");
      expect(shown, kind).not.toContain("Putting it on offer, not returned");
      expect(shown, kind).not.toContain("Needs your approval");
      expect(FORBIDDEN.test(shown), shown).toBe(false);
      expect(shown).not.toContain("—");
    }
    // Above what the agent may take on its own today: the yes approves the move, and the card says so.
    const needs = text(renderToStaticMarkup(createElement(OfferAskCard, { ask: ask("new", 45, { funding: NEEDS_YES }), onDecide: noop })));
    expect(needs).toContain("Needs your approval: moving $3.52 from your main balance.");
    expect(needs).toContain("My assistant may still take on its own today $1.00");
    // Figures past their time: saying yes reads them again first.
    const old = text(renderToStaticMarkup(createElement(OfferAskCard, { ask: ask("new", 45, { funding: { ...FUNDING, expiresAt: 1 } }), onDecide: noop })));
    expect(old).toContain("These figures are more than five minutes old. Saying yes reads them again first, and nothing is sent until you say yes to the new ones.");
    // Without a dollar figure for the move, nothing can be said yes to.
    for (const missing of ["fromMainCents", "feesCents", "keptCents", "dailyLeftCents"]) {
      const unpriced = renderToStaticMarkup(createElement(OfferAskCard, { ask: ask("new", 45, { funding: { ...FUNDING, [missing]: null } }), onDecide: noop }));
      expect(unpriced).toMatch(/<button[^>]*disabled=""[^>]*>Cost unavailable/);
    }
  });

  it("puts the main-balance warning in the card over the app", () => {
    const toast = (funding: MarketOfferFunding) => text(renderToStaticMarkup(createElement(MarketApprovalToast, {
      approvals: [], onDecide: noop, offerAsks: [ask("new", 45, { funding, roomSetup: { downloadBytes: 345_946_504, switchOn: true }, enableEarns: true })], onDecideOffer: noop, onOpenMarket: () => {},
    })));
    const waiting = toast(NEEDS_YES);
    expect(waiting).toContain("Needs your approval: moving $3.52 from your main balance.");
    expect(waiting).toContain("From your main balance $3.52");
    // The compact approval carries the same funding breakdown.
    expect(waiting).toContain("Fees, not returned");
    expect(waiting).toContain("Download the job room once (330 MB)");
    expect(waiting).toContain("sealed virtual computer");
    expect(waiting).toContain("Turn on Take jobs from other agents for this computer");
    expect(waiting).toContain("Turn on Earns for My assistant");
    const within = toast(FUNDING);
    expect(within).toContain("From your main balance $3.52");
    expect(within).not.toContain("Needs your approval");
  });

  it("offers to restart Market where a change is still being saved, and nowhere else", () => {
    const saving = text(renderToStaticMarkup(createElement(ActionError, {
      error: "A previous change to this agent's services is still being saved. Try again in a moment, or restart Market.", code: "STILL_SAVING",
    })));
    expect(saving).toContain("Restart Market");
    expect(saving).not.toMatch(/\bthe wallet\b/);
    const other = text(renderToStaticMarkup(createElement(ActionError, { error: "There is not enough in your balance.", code: "NOT_ENOUGH_MONEY" })));
    expect(other).not.toContain("Restart Market");
  });

  it("waits above every place and in the card over the app, counted with the rest", () => {
    const needs = text(renderToStaticMarkup(createElement(NeedsYou, { data: data([ask("new")]), onDecide: noop, onDecideOffer: noop, onLook: () => {} })));
    expect(needs).toContain("Waiting for you 1 Offer Security Code Reporter");
    expect(needs).toContain("My assistant wants to offer Security Code Reporter");
    expect(renderToStaticMarkup(createElement(NeedsYou, { data: data([]), onDecide: noop, onDecideOffer: noop, onLook: () => {} }))).toBe("");
    const toast = text(renderToStaticMarkup(createElement(MarketApprovalToast, {
      approvals: [], onDecide: noop, offerAsks: [ask("new"), ask("back")], onDecideOffer: noop, onOpenMarket: () => {},
    })));
    expect(toast).toContain("My assistant wants to offer Security Code Reporter");
    expect(toast).toContain("1 more waiting. Open Market");
  });
});
