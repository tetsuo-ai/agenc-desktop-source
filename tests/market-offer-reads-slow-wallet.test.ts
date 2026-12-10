/**
 * 0.1.19 D2 (a) and (b), seen on mainnet on 2026-11-30 in a Claude Code chat: the person said yes, the publish ran past
 * the 90 s wait, and Market finished minutes later. After that the chat's card still said "Still publishing. This card
 * updates when it is done." with no buttons, and Market's Waiting for you showed the request as waiting again
 * ("Publishing the service.", figures more than five minutes old, Offer it again, No thanks), with no card of its own
 * in the chat. The main process ends the request correctly (slowPublishCard.test.ts); both screens showed old copies,
 * because they read the requests together with the wallet: the chat's read waited for a wallet call that did not
 * answer, and Market's read kept its last copy whenever one of its wallet calls failed.
 *
 * The renderer's own read paths, mounted in a minimal DOM, with a pretend main process whose request list changes as
 * MarketOffers changes it, and a wallet that stops answering (or refuses one read) while the listing is checked.
 */
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, type MiniDom } from "./helpers/mini-dom.js";
import type { MarketHostState, MarketOfferAsk } from "../src/shared/market.js";

let dom: MiniDom;
const roots: Array<{ unmount: () => void }> = [];
const settle = (ms = 50) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

const ask = (extra: Partial<MarketOfferAsk> = {}): MarketOfferAsk => ({
  id: "offer_1", agentId: "agent_1", agentName: "Claude Code", kind: "back", name: "Proofread", description: "Send a paragraph for a corrected copy.",
  priceCents: 100, charged: true, cost: 10, note: null, funding: null, network: "mainnet", createdAt: 1, expiresAt: Date.now() + 3_600_000,
  roomSetup: { downloadBytes: 0, switchOn: true }, chatSessionId: "chat-1", ...extra,
}) as MarketOfferAsk;
const PUBLISHING = ask({ progress: "Publishing the service." });
const UNDER_WAY = ask({ underWay: true, underWaySince: Date.now(), progress: "Still publishing. This card updates when it is done." });
const DONE = "It is not on offer, so nobody can see or hire it yet. Off offer while taking jobs is switched off.";

/** A pretend main process: the request list, the events it sends, and a wallet that answers, hangs or refuses. */
function host() {
  let asks: MarketOfferAsk[] = [PUBLISHING];
  let wallet: "answers" | "hangs" | "refuses" = "answers";
  const outcomes = new Map<string, { ok: boolean; words: string }>();
  const events: Array<(event: { type: string; approvalId?: string }) => void> = [];
  const ready = { status: "ready", network: "mainnet" } as unknown as MarketHostState;
  const answer = (method: string): unknown => {
    switch (method) {
      case "overview": return { network: "mainnet", agents: [{ id: "agent_1", name: "Claude Code" }], capabilities: [], solUsd: 150 };
      case "approvals.page": return { entries: [] };
      case "jobs.list": return { jobs: [], next: null };
      case "activity.list": return { activity: [] };
      default: return {};
    }
  };
  dom.window.agenc = {
    timeline: true,
    marketState: async () => ready,
    onMarketState: () => () => {},
    onMarketEvent: (callback: (event: { type: string }) => void) => { events.push(callback); return () => {}; },
    marketOfferAsks: async () => asks,
    marketChatCards: async () => ({}),
    marketOfferOutcome: async (id: string) => outcomes.get(id) ?? null,
    marketCall: (method: string) => {
      if (wallet === "hangs") return new Promise(() => {});
      if (wallet === "refuses" && method === "activity.list") return Promise.resolve({ ok: false, error: { code: "NETWORK", message: "Market did not answer." } });
      return Promise.resolve({ ok: true, result: answer(method) });
    },
  };
  return {
    set: (next: MarketOfferAsk[]) => { asks = next; },
    wallet: (next: typeof wallet) => { wallet = next; },
    end: (id: string, words: string) => { asks = asks.filter((entry) => entry.id !== id); outcomes.set(id, { ok: true, words }); },
    /** MarketOffers' onAsksChanged, as the window hears it. */
    changed: () => act(async () => { for (const callback of events) callback({ type: "approval", approvalId: "offer_1" }); }),
  };
}

async function render(node: () => ReactNode) {
  Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms), clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  roots.push(root);
  await act(async () => { root.render(createElement(node)); });
  return { text: () => container.textContent ?? "" };
}

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
});
// Every card's clock (useNow) keeps an interval while it is mounted: unmount while the minimal DOM still stands,
// so no tick fires into a test that has ended.
afterEach(async () => {
  const mounted = roots.splice(0);
  await act(async () => { for (const root of mounted) root.unmount(); });
  vi.unstubAllGlobals();
});

describe("the service card after a slow publish (0.1.19 D2)", () => {
  it("(a) the chat's card ends with what the change came to while a wallet read does not answer", async () => {
    const main = host();
    const { useMarketApprovals } = await import("../src/renderer/src/market.js");
    const { ChatOfferCard } = await import("../src/renderer/src/components/market/ChatMarketCard.js");
    let kept: MarketOfferAsk | null = null;
    // The chat draws its card as ChatMarketCards does: the request while it waits, else the copy it kept.
    function Chat(): ReactNode {
      const market = useMarketApprovals(true);
      const current = market.offerAsks.find((entry) => entry.id === "offer_1");
      if (current) kept = current;
      const shown = current ?? kept;
      return shown === null ? null : createElement(ChatOfferCard, { ask: shown, waiting: current !== undefined, onDecide: async () => "under-way" as const, onOpenMarket: () => {} });
    }
    const chat = await render(() => createElement(Chat));
    // A card takes clicks once it has been on screen a moment (useCardGuard).
    await settle(800);
    // The yes was given (the card's phase follows the request from here): the person sees each step.
    await act(async () => { buttonNamed(dom, "Offer it again")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle();
    // Past the 90 s wait: the request is under way, and the card says so.
    main.set([UNDER_WAY]);
    await main.changed();
    await settle();
    expect(chat.text()).toContain("Still publishing. This card updates when it is done.");
    // The listing's check takes minutes, and a read of the wallet meanwhile does not answer.
    main.wallet("hangs");
    await main.changed();
    await settle();
    // Market finished: the request ended, done. The card must say so, whatever the wallet read is doing.
    main.end("offer_1", DONE);
    await main.changed();
    await settle();
    expect(chat.text()).toContain(DONE);
    expect(chat.text()).not.toContain("Still publishing");
  });

  it("(b) Market never shows an old copy of the request, with its buttons, when one wallet read fails", async () => {
    const main = host();
    const { useMarketPanel, forgetMarketPanel } = await import("../src/renderer/src/market.js");
    forgetMarketPanel();
    const { WaitingForYou } = await import("../src/renderer/src/components/market/WaitingForYou.js");
    let shown: readonly MarketOfferAsk[] = [];
    function Panel(): ReactNode {
      const panel = useMarketPanel();
      shown = panel.data?.offerAsks ?? [];
      return panel.data === null ? null : createElement(WaitingForYou as never, { data: panel.data, onDecideOffer: async () => {}, onDecide: async () => {}, refresh: () => {}, onNotice: () => {}, names: {} } as never);
    }
    await render(() => createElement(Panel));
    await settle(300);
    expect(shown.map((entry) => entry.progress)).toEqual(["Publishing the service."]);
    // One of Market's reads of the wallet fails from here on (the wallet is busy with the listing).
    main.wallet("refuses");
    main.set([UNDER_WAY]);
    await main.changed();
    await settle(300);
    expect(shown).toMatchObject([{ id: "offer_1", underWay: true }]);
    main.end("offer_1", DONE);
    await main.changed();
    await settle(300);
    // The request ended: nothing waits for the person, and no Offer it again or No thanks is left on screen.
    expect(shown).toEqual([]);
    expect(buttonNamed(dom, "Offer it again")).toBeUndefined();
  });

  it("review 26: a card that ended while a wallet read hung leaves when that read is given up on, with no further event", async () => {
    const main = host();
    const approval = { id: "approval_1", agentId: "agent_1", agentName: "Claude Code", service: null, createdAt: 1, expiresAt: Date.now() + 3_600_000 };
    let approvals: unknown[] = [approval];
    let hang = false;
    const calls = dom.window.agenc.marketCall as (method: string) => Promise<unknown>;
    dom.window.agenc.marketCall = (method: string) => {
      if (method === "approvals.page") return Promise.resolve({ ok: false, error: { code: "BAD_REQUEST", message: "Older wallet." } });
      if (method === "approvals.list") return hang ? new Promise(() => {}) : Promise.resolve({ ok: true, result: { approvals } });
      return calls(method);
    };
    const market = await import("../src/renderer/src/market.js");
    expect(market.QUEUE_READ_MS).toBe(30_000);
    const before = market.setQueueReadMsForTests(300);
    try {
      let shown: readonly { id: string }[] = [];
      function Sidebar(): ReactNode {
        shown = market.useMarketApprovals(true).approvals;
        return null;
      }
      await render(() => createElement(Sidebar));
      await settle(100);
      expect(shown.map((entry) => entry.id)).toEqual(["approval_1"]);
      // A read starts and the wallet does not answer it.
      hang = true;
      await main.changed();
      await settle(50);
      // Meanwhile the approval ends (another screen answered it): its event asks for a read while the first one holds.
      approvals = [];
      hang = false;
      await main.changed();
      // No further event: the card must still leave once the hung read is given up on.
      await settle(1_000);
      expect(shown).toEqual([]);
    } finally {
      market.setQueueReadMsForTests(before);
    }
  });
});
