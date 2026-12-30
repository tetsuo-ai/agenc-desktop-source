/**
 * 0.1.22 K, seen on a tester's Mac with real money on 2026-12-02: the seller's "Yes, dispute it" published its
 * evidence, then the send failed ("The dispute was not sent. The network could not be reached."). From then on the job
 * said only "Evidence is public. The decision has not been confirmed." and "Dispute this turn-down" stayed disabled,
 * also after Market and the wallet started again: the button waited for the dispute's costs, and on a busy network the
 * wallet's read of them kept coming back empty. Nothing had gone out, and the time to dispute was running.
 *
 * Now the wallet says when a decision is known not sent (`publication.notSent`, agenc-protocol 0.1.22 round 6) and
 * keeps its words. The job says "The dispute was not sent. Try again.", the button works without the costs (the
 * question opens, reads them and takes them when they come), the question opens with the words that were not sent,
 * and only "Yes, dispute it" sends, once per press. The real Market rows, mounted in a minimal DOM over a pretend
 * wallet.
 */
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";
import type { JobView, Money } from "../src/vendor/agenc-wallet/types.js";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import type { ReviewPublication, ReviewQuote, ReviewRecord } from "../src/vendor/agenc-wallet/reviews.js";

const NOW = Date.now();
const HOUR = 3_600_000;
const TASK = "FakeJobA111111111111111111111111111111111111";
const EVIDENCE = "1743d0e7".padEnd(64, "a");
const NOTE = "The brief asked for one joke about cats, and the delivery is one joke about cats.";
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });

/** The seller's job: the buyer turned it down, and the time to dispute runs until Dec 5. */
function turnedDown(): JobView {
  return {
    id: `earn_agent_codex_${TASK}`, role: "working", kind: "hire", agentId: "agent_codex", title: "Joke Maker", request: "One joke about cats.",
    price: usd(183), status: "in_review",
    statusText: "The buyer turned this down. You can dispute that for a bond of $0.71. The time to dispute it ends in 3 days. If you do not dispute it, the price goes back to the buyer.",
    createdAt: NOW - 10 * HOUR, updatedAt: NOW - 9 * HOUR, task: TASK, listing: null, provider: null,
    result: { text: "Why did the cat sit on the computer? To keep an eye on the mouse.", uri: null, hash: "3b1d5f7a".repeat(8), verified: true, files: [] },
    autoApproveAt: null, autoRefundAt: null, reviewEndsAt: NOW + 60 * HOUR,
    turnDown: { disputable: true, disputeEndsAt: NOW + 60 * HOUR, disputed: false, bond: usd(71), ifNobodyActs: "buyer_refunded", providerSuspended: false },
    canDispute: true, canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null,
    turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null,
  } as JobView;
}

const QUOTE: ReviewQuote = {
  id: "quote_dispute", actions: ["dispute"], fee: usd(1), rejectionTotal: usd(1), disputeTotal: usd(83), rejectionRent: usd(0),
  disputeRent: usd(11), bond: usd(71), canPay: false, submissionCount: 1, deliveryHash: "3b1d5f7a".repeat(8),
  reviewEndsAt: NOW + 60 * HOUR, reviewWindowSeconds: 259_200, estimatedResubmitBy: null,
};

/** The wallet's state of the owner's job: the dispute's evidence published, nothing sent. */
const UNSENT: ReviewPublication = {
  action: "dispute", confirmed: false, notSent: true, hashes: [EVIDENCE], published: [EVIDENCE], review: { note: NOTE, attachments: [] },
};

function record(publication: ReviewPublication | undefined, terms: boolean, quote = QUOTE): ReviewRecord {
  return { entries: [], historyAvailable: terms, termsAvailable: terms, resubmitBy: null, quote: terms ? quote : null, draft: null,
    ...(publication && { publication }) };
}

/** The buyer's side: a delivery whose turn-down published its reason, and was not sent. */
const DELIVERY = QUOTE.deliveryHash;
const TURN_DOWN_NOTE = "The joke is about dogs, not cats.";
function delivered(): JobView {
  return { ...turnedDown(), id: "job_joke", role: "buying", agentId: "agent_pc", status: "delivered", statusText: "Delivered. Approve it to pay the provider.",
    listing: "Listing11111111111111111111111111111111111", provider: "Provider11111111111111111111111111111111111",
    result: { text: "Why did the dog sit in the shade? It did not want to be a hot dog.", uri: null, hash: DELIVERY, verified: true, files: [] },
    autoApproveAt: NOW + 20 * HOUR, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: true, canRefund: true, turnDownRecorded: true };
}
const TURN_DOWN_QUOTE: ReviewQuote = { ...QUOTE, id: "quote_turn_down", actions: ["reject"], canPay: true, submissionBound: true };
const UNSENT_TURN_DOWN: ReviewPublication = { action: "reject", confirmed: false, notSent: true, hashes: [EVIDENCE], published: [EVIDENCE],
  intendedDelivery: { submissionCount: 1, deliveryHash: DELIVERY }, review: { note: TURN_DOWN_NOTE, attachments: [] } };

describe("the words for a decision that was not sent", { timeout: 30_000 }, () => {
  it("says the dispute was not sent and to try again, where it used to say the decision had not been confirmed", async () => {
    const { ReviewHistory } = await import("../src/renderer/src/components/market/JobReview.js");
    const words = (publication: ReviewPublication, again: boolean) => renderToStaticMarkup(createElement(ReviewHistory,
      { jobId: "job", record: record(publication, true), retry: () => {}, again })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    expect(words(UNSENT, true)).toContain("Evidence is public. The dispute was not sent. Try again.");
    expect(words(UNSENT, true)).not.toContain("has not been confirmed");
    // Where the job no longer allows it (the time ran out), it says only what happened.
    expect(words(UNSENT, false)).toContain("Evidence is public. The dispute was not sent.");
    expect(words(UNSENT, false)).not.toContain("Try again");
    expect(words({ ...UNSENT, action: "reject" }, true)).toContain("The turn-down was not sent. Try again.");
    expect(words({ ...UNSENT, action: "change" }, true)).toContain("The change request was not sent. Try again.");
    expect(words({ action: "approve", confirmed: false, notSent: true, hashes: [], published: [] }, true)).toContain("The payment was not sent. Try again.");
    expect(words({ ...UNSENT, published: [] }, true)).toContain("Evidence may already be public. The dispute was not sent. Try again.");
    // A decision whose outcome is not known yet is not one to send again.
    const pending = words({ action: "dispute", confirmed: false, hashes: [EVIDENCE], published: [EVIDENCE], signature: "Sig1111" }, true);
    expect(pending).toContain("Waiting for the network to confirm");
    expect(pending).not.toMatch(/not sent|Try again/);
    const filed = { action: "dispute" as const, confirmed: true, evidencePending: true, hashes: [], signature: "Sig2222" };
    expect(words(filed, false)).toContain("The dispute was filed. The evidence upload is pending.");
    expect(words(filed, false)).not.toMatch(/not sent|Try again|awaiting confirmation/);
    // A wallet before round 6 says nothing of what was sent: the old words.
    expect(words({ confirmed: false, hashes: [EVIDENCE], published: [EVIDENCE] }, true)).toContain("Evidence is public. The decision has not been confirmed.");
  });
});

describe("a dispute that was not sent can be sent again", { timeout: 30_000 }, () => {
  let dom: MiniDom;
  const settle = (ms = 60) => act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms);
    else await new Promise((resolve) => setTimeout(resolve, ms));
  });
  beforeEach(() => {
    vi.resetModules();
    dom = installMiniDom();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The pretend wallet: the review record as the owner's wallet has it, and every confirmation sent. */
  function wallet(options: { terms: boolean; publication?: ReviewPublication; job?: JobView; quote?: ReviewQuote }) {
    const job = options.job ?? turnedDown();
    const state = { terms: options.terms, publication: options.publication, sends: [] as unknown[], transfers: [] as unknown[], fail: false, termsReads: 0,
      /** While set, every read of the costs waits for it, as on AgenC's connection (up to 40 s). */
      gate: null as Promise<void> | null };
    dom.window.agenc = {
      timeline: true,
      marketCall: async (method: string, params: Record<string, unknown>) => {
        if (method === "wallet.transferQuote") {
          state.transfers.push(params);
          return { ok: false, error: { code: "NETWORK", message: "Quote unavailable." } };
        }
        if (method === "jobs.reviewRecord") {
          if (params.termsOnly) {
            state.termsReads += 1;
            if (state.gate) await state.gate;
          }
          return { ok: true, result: record(state.publication, state.terms, options.quote) };
        }
        if (method === "jobs.get") return { ok: true, result: { job } };
        if (method === "jobs.confirmReview") {
          state.sends.push(params);
          if (state.fail) {
            state.fail = false;
            return { ok: false, error: { code: "NETWORK", retryable: true,
              message: "The verified evidence is public. Its fingerprints are in the job record. The dispute was not sent. The network could not be reached. Try again in a moment." } };
          }
          state.publication = { ...state.publication, confirmed: true, notSent: undefined, review: undefined, signature: "Sig1111" } as ReviewPublication;
          return { ok: true, result: { job: { ...job, canDispute: false } } };
        }
        return { ok: true, result: null };
      },
    };
    return state;
  }

  async function mount(job = turnedDown(), agents: unknown[] = []) {
    // The ticker's mark and the row's clock ask the window for intervals; the minimal window has none.
    Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
      clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
    const { createRoot } = await import("react-dom/client");
    const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => {
      root.render(createElement(MarketJobs, {
        data: { overview: { capabilities: [], agents }, approvals: [], buying: job.role === "buying" ? [job] : [],
          working: job.role === "working" ? [job] : [], activity: [] } as never,
        role: job.role, onRole: () => {}, focusJobId: job.id, onFocused: () => {}, onFindSomeone: () => {}, refresh: () => {},
      }));
    });
    await settle(200);
    return { text: () => (container.textContent ?? "").replace(/\s+/g, " "), unmount: () => act(async () => { root.unmount(); }) };
  }
  const press = async (label: string) => {
    const button = buttonNamed(dom, label);
    if (!button) throw new Error(`no ${label} button`);
    expect(button.hasAttribute("disabled"), `${label} is disabled`).toBe(false);
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    await settle(200);
  };
  const disabled = (label: string) => buttonNamed(dom, label)?.hasAttribute("disabled");

  it.each([false, true])("hides stale dispute offers while a signature exists (confirmed %s)", async confirmed => {
    const publication = { action: "dispute" as const, confirmed, evidencePending: confirmed, hashes: [], signature: "Sig2222" };
    const state = wallet({ terms: true, publication });
    const view = await mount();
    expect(view.text()).toContain(confirmed ? "The evidence upload is pending." : "Waiting for the network to confirm");
    expect(buttonNamed(dom, "Dispute this turn-down")).toBeUndefined();
    expect(state.sends).toEqual([]);
    await view.unmount();
  });

  it("keeps the exact wallet shortfall if the SOL balance drops after the quote", async () => {
    const { marketCall } = await import("../src/renderer/src/market.js");
    const message = "Add 0.000000001 SOL to the worker for dispute rent and fees.";
    dom.window.agenc = { marketCall: async () => ({ ok: false, error: { code: "NOT_ENOUGH_MONEY", message } }) };
    await expect(marketCall("jobs.confirmReview", { jobId: "job", review: {
      quoteId: QUOTE.id, action: "dispute", note: NOTE, attachments: [],
    } })).rejects.toMatchObject({ message, cut: false });
  });

  it("blocks an unfunded USDC bond and requests only the missing token amount for review", async () => {
    const usdc = (units: string): Money => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });
    const original = turnedDown();
    const job = { ...original, price: usdc("1000000"), turnDown: { ...original.turnDown!, bond: usdc("600000") } };
    const quote = { ...QUOTE, bond: job.turnDown!.bond, payer: "worker", disputeTotal: usd(12) };
    const state = wallet({ terms: true, job, quote, publication: { ...UNSENT, hashes: [], published: [] } });
    const view = await mount(job, [{ name: "Writer", id: job.agentId, address: "worker", balance: usd(100),
      usdcBalance: usdc("599999"), balanceKnown: true, earn: {} }]);
    await press("Dispute this turn-down");
    expect(view.text()).toContain("0.60 USDC");
    expect(view.text()).toContain("once the dispute is confirmed");
    expect(disabled("Yes, dispute it")).toBe(true);
    const transfer = { kind: "fund", asset: "USDC", agentId: job.agentId, amount: { units: "1" } };
    expect(state.transfers).toEqual([]);
    await press("Add 0.000001 USDC to Writer");
    expect(state.transfers).toEqual([transfer]);
    expect(view.text()).not.toContain("Quote unavailable.");
    await press("Review exact transfer");
    expect(state.transfers).toEqual([transfer, transfer]);
    expect(view.text()).toContain("Quote unavailable.");
    expect(state.sends).toEqual([]);
    await view.unmount();
  });

  it("says so, keeps the button working while the costs cannot be read, and sends the same words once they are", async () => {
    // The owner's job after the restart: a dispute not sent, and the costs not readable on the busy network.
    const state = wallet({ terms: false, publication: UNSENT });
    const view = await mount();
    // 0.1.22 build 1 and the final build: disabled here, for good.
    expect(disabled("Dispute this turn-down")).toBe(false);
    expect(view.text()).toContain("Evidence is public. The dispute was not sent. Try again.");
    expect(view.text()).not.toContain("The decision has not been confirmed.");
    await press("Dispute this turn-down");
    // The question opens with the words that were not sent, and says the costs are being read again.
    expect(view.text()).toContain("Dispute this turn-down?");
    expect(view.text()).toContain("The current costs and deadlines could not be read yet. Market reads them again soon.");
    expect(disabled("Yes, dispute it")).toBe(true);
    expect(disabled("Never mind")).toBe(false);
    expect(state.sends).toEqual([]);
    // The network answers again: the costs are read and taken, and the yes sends the words that were not sent.
    state.terms = true;
    const reads = state.termsReads;
    await press("Try again");
    expect(state.termsReads).toBeGreaterThan(reads);
    expect(view.text()).not.toContain("could not be read yet");
    expect(view.text()).toContain("Together now");
    expect(disabled("Yes, dispute it")).toBe(false);
    // The send fails again the same way: it says so, and the yes works again.
    state.fail = true;
    await press("Yes, dispute it");
    expect(view.text()).toContain("The network could not be reached. Try again in a moment.");
    expect(view.text()).toContain("The dispute was not sent. Try again.");
    expect(disabled("Yes, dispute it")).toBe(false);
    await press("Yes, dispute it");
    const sent = { jobId: turnedDown().id, review: { action: "dispute", quoteId: QUOTE.id, note: NOTE, attachments: [], files: [] } };
    expect(state.sends).toEqual([sent, sent]);
    expect(buttonNamed(dom, "Yes, dispute it")).toBeUndefined();
    await view.unmount();
  });

  it("reads the costs again by itself while the question waits for them, at Market's pace", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const state = wallet({ terms: false, publication: UNSENT });
    const view = await mount();
    await press("Dispute this turn-down");
    expect(view.text()).toContain("The current costs and deadlines could not be read yet. Market reads them again soon.");
    const reads = state.termsReads;
    // Not sooner than Market reads anything again by itself (readPace.ts).
    await settle(9_000);
    expect(state.termsReads).toBe(reads);
    state.terms = true;
    await settle(2_000);
    expect(state.termsReads).toBe(reads + 1);
    expect(view.text()).not.toContain("could not be read yet");
    expect(disabled("Yes, dispute it")).toBe(false);
    await press("Yes, dispute it");
    expect(state.sends).toEqual([{ jobId: turnedDown().id, review: { action: "dispute", quoteId: QUOTE.id, note: NOTE, attachments: [], files: [] } }]);
    await view.unmount();
  });

  it("opens the question with empty words when the wallet kept none, and the button still works", async () => {
    // A wallet before round 6: the fingerprints only, no word of what was sent.
    const state = wallet({ terms: true, publication: { confirmed: false, hashes: [EVIDENCE], published: [EVIDENCE] } });
    const view = await mount();
    expect(view.text()).toContain("Evidence is public. The decision has not been confirmed.");
    expect(disabled("Dispute this turn-down")).toBe(false);
    await press("Dispute this turn-down");
    expect(view.text()).toContain("Dispute this turn-down?");
    // No words yet: the yes waits for them.
    expect(disabled("Yes, dispute it")).toBe(true);
    expect(state.sends).toEqual([]);
    await view.unmount();
  });

  it("does the same for a buyer's turn-down that was not sent", async () => {
    const state = wallet({ terms: false, publication: UNSENT_TURN_DOWN, job: delivered(), quote: TURN_DOWN_QUOTE });
    const view = await mount(delivered());
    expect(disabled("Turn it down")).toBe(false);
    expect(view.text()).toContain("Evidence is public. The turn-down was not sent. Try again.");
    await press("Turn it down");
    expect(view.text()).toContain("The current costs and deadlines could not be read yet. Market reads them again soon.");
    expect(disabled("Yes, turn it down")).toBe(true);
    state.terms = true;
    await press("Try again");
    expect(disabled("Yes, turn it down")).toBe(false);
    await press("Yes, turn it down");
    expect(state.sends).toEqual([{ jobId: "job_joke", review: { action: "reject", quoteId: TURN_DOWN_QUOTE.id, note: TURN_DOWN_NOTE, attachments: [], files: [] } }]);
    await view.unmount();
  });

  it("takes the words that were not sent instead of the reason Market began with, also when they come later", async () => {
    const declined: JobView = { ...delivered(), deliveryLack: "declined" };
    for (const late of [false, true]) {
      const state = wallet({ terms: false, ...(!late && { publication: UNSENT_TURN_DOWN }), job: declined, quote: TURN_DOWN_QUOTE });
      const view = await mount(declined);
      await press("Turn it down");
      expect(view.text()).toContain("Why are you turning this down?");
      state.publication = UNSENT_TURN_DOWN;
      state.terms = true;
      await press("Try again");
      await press("Yes, turn it down");
      expect(state.sends, late ? "later" : "at once").toEqual([{ jobId: "job_joke", review: { action: "reject", quoteId: TURN_DOWN_QUOTE.id, note: TURN_DOWN_NOTE, attachments: [], files: [] } }]);
      await view.unmount();
    }
  });

  it("says on the ticker line that it is reading the costs while they take long, and Never mind still works", async () => {
    const state = wallet({ terms: true, publication: UNSENT });
    let release = () => {};
    state.gate = new Promise<void>((resolve) => { release = resolve; });
    const view = await mount();
    expect(disabled("Dispute this turn-down")).toBe(false);
    await press("Dispute this turn-down");
    expect(view.text()).toContain("reading the costs");
    expect(dom.document.querySelectorAll(".market-ticker").length).toBe(1);
    expect(disabled("Yes, dispute it")).toBe(true);
    // The question can be put away and opened again while the costs are read.
    await press("Never mind");
    expect(buttonNamed(dom, "Yes, dispute it")).toBeUndefined();
    await press("Dispute this turn-down");
    expect(view.text()).toContain("reading the costs");
    state.gate = null;
    release();
    await settle(200);
    expect(view.text()).not.toContain("reading the costs");
    expect(view.text()).toContain("Together now");
    await press("Yes, dispute it");
    expect(state.sends).toEqual([{ jobId: turnedDown().id, review: { action: "dispute", quoteId: QUOTE.id, note: NOTE, attachments: [], files: [] } }]);
    await view.unmount();
  });

  it("says the same on a delivery the buyer may pay, and that the costs could not be read once the read is over", async () => {
    const state = wallet({ terms: false, job: delivered(), quote: TURN_DOWN_QUOTE });
    let release = () => {};
    state.gate = new Promise<void>((resolve) => { release = resolve; });
    const view = await mount(delivered());
    expect(view.text()).toContain("reading the costs");
    expect(view.text()).not.toContain("The payment terms could not be read yet.");
    state.gate = null;
    release();
    await settle(200);
    expect(view.text()).not.toContain("reading the costs");
    expect(view.text()).toContain("The payment terms could not be read yet. Market reads them again soon.");
    await view.unmount();
  });

  it("keeps the button off once the costs that were read no longer offer a dispute", async () => {
    const state = wallet({ terms: true, publication: UNSENT });
    const original = dom.window.agenc as { marketCall: (method: string, params: Record<string, unknown>) => Promise<unknown> };
    const marketCall = original.marketCall;
    original.marketCall = async (method, params) => method === "jobs.reviewRecord"
      ? { ok: true, result: { ...record(state.publication, true), quote: null } }
      : marketCall(method, params);
    const view = await mount();
    expect(view.text()).toContain("Evidence is public. The dispute was not sent.");
    expect(view.text()).not.toContain("Try again.");
    expect(disabled("Dispute this turn-down")).toBe(true);
    await view.unmount();
  });
});
