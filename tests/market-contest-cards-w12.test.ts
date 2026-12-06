import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { JobView, Money, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { ContestEntries } from "../src/renderer/src/components/market/ContestEntries.js";
import { walletNamesOf } from "../src/renderer/src/components/market/contestWords.js";
import { BriefFields, briefProblem } from "../src/renderer/src/components/market/JobTerms.js";
import { RefreshQuote } from "../src/renderer/src/components/market/MarketHire.js";
import { ChatWorkCard, shortWorkCard } from "../src/renderer/src/components/market/ChatWorkCards.js";
import { plainPreview } from "../src/renderer/src/components/market/deliveryPreview.js";
import { apartWords, waitingRows } from "../src/renderer/src/components/market/WaitingForYou.js";
import { turnDownFacts } from "../src/renderer/src/components/market/turnDown.js";

/** w12 (a tester's regression sweep 12 of rel/0.1.17, rt12-a bugs 3 and 4 and the minor list). */

const usd = (cents: number): Money => ({ lamports: String(cents * 100000), usdCents: cents, quotedUsd: (cents / 100).toFixed(2) });
const lam = (lamports: number, cents: number): Money => ({ lamports: String(lamports), usdCents: cents, quotedUsd: (cents / 100).toFixed(2) });
/** The visible text: everything outside a closed <details>. */
function openText(html: string): string {
  return html.replace(/<details[\s\S]*?<\/details>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}
function allText(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
}

const MAIN = "Cg7hVtgHmainBalance11111111111111111111111";
const AGENT = "6LSBFthHmyAssistant1111111111111111111111";
const WORKER_PDA = "H12arWfKnWorkerPda111111111111111111111111";
const TREASURY = "85ruB1upTreasury11111111111111111111111111";
const names = walletNamesOf({ main: { address: MAIN }, agents: [{ address: AGENT, name: "My assistant" }] });

describe("contest views in dollars and words (rt12-a 3)", () => {
  const job = (quote: "winner" | "cleanup") => ({
    id: "j1", kind: "request", role: "buying", status: "delivered", title: "Coffee slogan", agentId: "", price: usd(10),
    terms: { contest: { maxEntries: 2, entryDepositLamports: "10000000", releaseAt: 2_000_000_000 }, deadline: 1, reviewWindowSecs: 86400, eligibility: null, listingDurationSecs: null },
    contestEntries: [{ id: "e1", worker: WORKER_PDA, recipient: AGENT, hash: "d5c2aa", dataHex: "00", submittedAt: 1_800_000_000, status: "submitted", text: "Your beacon for great coffee.", uri: null }],
    contestQuote: quote === "winner"
      ? { id: "q1", claimGeneration: "1", entryId: "e1", action: "winner", reason: "", recipient: AGENT, payer: MAIN, treasury: TREASURY, proof: "d5c2aa",
          transfers: [{ label: "Prize", recipient: AGENT, amount: lam(950000, 10) }, { label: "Marketplace share", recipient: TREASURY, amount: lam(50000, 1) }],
          gross: usd(10), grossLimit: usd(10), feeLimit: usd(1), prize: lam(950000, 10), marketFee: usd(1), entryRefund: usd(0), networkFee: lam(5000, 0), recordCost: lam(0, 0), expiresAt: Date.now() + 60_000 }
      : { id: "q2", claimGeneration: "1", entryId: "", action: "cleanup", reason: "", recipient: MAIN, payer: MAIN, treasury: TREASURY,
          transfers: [{ label: "Contest record rent", recipient: MAIN, amount: lam(12367920, 124) }],
          gross: usd(0), grossLimit: usd(0), feeLimit: usd(0), prize: usd(0), marketFee: usd(0), entryRefund: usd(0), networkFee: lam(5000, 0), recordCost: lam(0, 0), expiresAt: Date.now() + 60_000 },
  }) as unknown as JobView;
  const render = (quote: "winner" | "cleanup") => renderToStaticMarkup(createElement(ContestEntries, { job: job(quote), refresh: () => {}, names }));

  it("names the person's own agent on an entry, its addresses behind Details", () => {
    const html = render("winner");
    expect(openText(html)).toContain("Entry from My assistant");
    expect(openText(html)).not.toMatch(/Submitter|Payout wallet|H12arWfKn|6LSBFthH/);
    expect(allText(html)).toContain(WORKER_PDA);
    expect(allText(html)).toContain(AGENT);
  });
  it("the winner quote reads dollars and who, never an address or lamports in the open", () => {
    const text = openText(render("winner"));
    expect(text).toContain("Prize to My assistant");
    expect(text).toContain("$0.10");
    expect(text).toContain("Marketplace share to the marketplace");
    expect(text).toContain("Your main balance pays the fees");
    expect(text).not.toMatch(/lamports|Recipient|Treasury|fingerprint|Cg7h|6LSBF|85ruB/);
  });
  it("keeps the exact figures and addresses behind Details", () => {
    const html = render("winner");
    expect(allText(html)).toContain("950000 lamports");
    expect(allText(html)).toContain(TREASURY);
  });
  it("the deposit quote names the main balance in words", () => {
    const text = openText(render("cleanup"));
    expect(text).toContain("Contest record rent to your main balance $1.24");
    expect(text).not.toMatch(/lamports|Cg7h/);
  });
});

describe("the hire form never goes quiet (rt12-a 4)", () => {
  it("a past exact deadline says what is wrong", () => {
    expect(briefProblem(1_000, [], 2_000)).toBe("The deadline has passed. Pick a later one.");
    const fields = { criteria: "", setCriteria: () => {}, date: "2020-01-01T00:00:00", setDate: () => {}, review: "86400", setReview: () => {}, valid: false,
      problem: "The deadline has passed. Pick a later one.", params: { acceptance: [], reviewWindowSecs: 86400 } };
    const html = renderToStaticMarkup(createElement(BriefFields, { fields, busy: false, hire: true }));
    expect(html).toMatch(/role="alert"[^>]*>The deadline has passed. Pick a later one./);
  });
  it("Refresh quote shows whenever a quote can be read again", () => {
    const html = renderToStaticMarkup(createElement(RefreshQuote, { draft: { ready: true, refresh: () => {} }, uncertain: false, busy: false }));
    expect(html).toContain("Refresh quote");
    expect(renderToStaticMarkup(createElement(RefreshQuote, { draft: { ready: false, refresh: () => {} }, uncertain: false, busy: false }))).toBe("");
  });
});

function workQuote(action: "claim" | "submit", preview: string | null = null): WorkerQuote {
  return {
    id: "wq1", agentId: "a1", action, expiresAt: Date.now() + 60_000, charge: action === "claim" ? usd(123) : usd(28), dailyRemaining: usd(500),
    flows: action === "claim" ? [{ label: "Claim rent", from: AGENT, to: "Job", amount: usd(23) }, { label: "Deposit", from: AGENT, to: "Job", amount: usd(100) }] : [],
    balances: [],
    job: { title: "Coffee slogan", request: "A slogan.", criteria: [], reward: usd(10), payout: usd(9), deposit: usd(100), rent: usd(23), recordRent: usd(0),
      futureRent: null, feeReserve: usd(0), networkFee: usd(0), deadline: 0, direct: false, reviewSeconds: 0, releaseBy: null, contest: true, cleanup: false,
      preview, resultBytes: 10, resultHash: "ab", task: "T" },
  } as unknown as WorkerQuote;
}

describe("worker cards (rt12-a minor)", () => {
  it("the take-job card's open lines add up to its total", () => {
    const card = shortWorkCard(workQuote("claim"));
    const labels = card.lines.map(line => line.label);
    expect(labels).toContain("Claim rent");
    expect(card.lines.find(line => line.label === "Claim rent")?.amount).toBe("$0.23");
    expect(labels.at(-1)).toBe("From your agent's own money");
  });
  it("lists Claim rent once in Details", () => {
    const card = shortWorkCard(workQuote("claim"));
    expect(card.details.filter(row => row.label.toLowerCase() === "claim rent")).toHaveLength(1);
  });
  it("the submit card shows the delivery as plain text, the link behind Details", () => {
    const raw = "**Slogan:** `Your beacon` for great coffee.\n\nFull file: agenc://artifact/sha256/abcdef0123";
    expect(plainPreview(raw)).toEqual({ text: "Slogan: Your beacon for great coffee.\n\nFull file:", links: ["agenc://artifact/sha256/abcdef0123"] });
    const html = renderToStaticMarkup(createElement(ChatWorkCard, { quote: workQuote("submit", raw), waiting: true, onOpenMarket: () => {} }));
    expect(openText(html)).toContain("Slogan: Your beacon for great coffee.");
    expect(openText(html)).not.toMatch(/\*\*|`|agenc:\/\//);
    expect(allText(html)).toContain("agenc://artifact/sha256/abcdef0123");
  });
});

describe("Waiting rows and the turned-down views (rt12-a minor)", () => {
  const delivered = (id: string, request: string, createdAt: number) => ({ id, kind: "hire", role: "buying", status: "delivered", title: "Haiku Writer", agentId: "a1",
    price: usd(20), request, canApprove: true, autoApproveAt: null, statusText: "", createdAt, terms: null }) as unknown as JobView;
  it("two jobs of one service say what tells them apart", () => {
    const rows = waitingRows({ data: { approvals: [], buying: [delivered("j1", "A haiku about the sea at dawn", 1), delivered("j2", "A haiku about a river", 2)], working: [] } as never,
      names: new Map([["a1", "My assistant"]]), now: Date.now(), onDecide: async () => {}, onDecideOffer: async () => {}, onLook: () => {}, open: () => {}, refresh: () => {}, onNotice: () => {} });
    const metas = rows.map(row => row.meta.filter(Boolean).join(" · "));
    expect(metas[0]).not.toBe(metas[1]);
    expect(metas[0]).toContain("Asked for: A haiku about the sea at dawn");
  });
  it("falls back to the time when the requests read the same", () => {
    const a = delivered("j1", "Same", Date.UTC(2026, 10, 26, 10, 0)), b = delivered("j2", "Same", Date.UTC(2026, 10, 26, 11, 0));
    expect(apartWords(a, [a, b])).toMatch(/^Hired /);
    expect(apartWords(a, [a, b])).not.toBe(apartWords(b, [a, b]));
  });
  it("the buyer's turned-down view names the bond", () => {
    const now = Date.now();
    const job = { id: "j1", kind: "hire", role: "buying", status: "in_review", title: "Haiku", price: usd(20), reviewEndsAt: now + 3 * 86400_000,
      turnDown: { disputable: true, disputed: false, disputeEndsAt: now + 3 * 86400_000, bond: usd(100), ifNobodyActs: "buyer_refunded", providerSuspended: false } } as unknown as JobView;
    const facts = turnDownFacts(job, now);
    expect(facts.some(([label, value]) => /bond/i.test(label) && value === "$1.00")).toBe(true);
  });
});
