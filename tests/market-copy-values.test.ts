/**
 * Task addresses and receipts in Market are long values people paste
 * elsewhere (an explorer, a message to support). Each one shows in full with
 * a Copy button beside it, the same CopyButton as a balance's address on
 * Home: the button copies the whole value, never a shortened one, and says
 * Copied for a moment. Reads, amounts and actions stay as they were.
 */
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import type { ChildHireView } from "../src/vendor/agenc-wallet/child-hire.js";
import type { JobView, Money, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { ChildHireCard, ChildShareConsent } from "../src/renderer/src/components/market/ChildHireCard.js";
import { TurnDownFacts } from "../src/renderer/src/components/market/MarketJobs.js";
import { WorkApproval } from "../src/renderer/src/components/market/MarketWorkerJobs.js";
import { PrivateInputs } from "../src/renderer/src/components/market/PrivateInputs.js";

const TASK = "Task".padEnd(44, "1");
const PARENT = "Parent".padEnd(44, "1");
const CHILD = "Child".padEnd(44, "1");
const FUNDING = "Funding".padEnd(88, "1");
const SETTLEMENT = "Settlement".padEnd(88, "1");

/** A value as CopyValue draws it: in full, its Copy button straight after it. */
const copyRow = (value: string, label?: string) =>
  `<div class="market-address market-copy-value">${label === undefined ? "" : `<span>${label}</span>`}<code>${value}</code>`
  + `<button type="button" class="market-button">Copy</button></div>`;

const NOW = Date.UTC(2026, 10, 21, 12, 0, 0);
const HOUR = 3_600_000;
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });

const small = usd(0.05);
const workQuote: WorkerQuote = {
  id: "work_1", agentId: "worker", action: "claim", charge: small, dailyRemaining: usd(500), expiresAt: 1800000000000,
  flows: [{ label: "Network fee", from: "worker-address", to: "Network", amount: small }],
  balances: [{ account: "worker-address", net: usd(-0.05) }],
  job: { task: TASK, title: "A summary", brief: "Sum this up", direct: false, buyer: "buyer-address", worker: "worker-address",
    treasury: "treasury-address", futureRent: small, contest: false, modelBudgetCents: 50, request: "Sum this up.", criteria: [],
    deadline: 1800000000, reward: usd(500), payout: usd(490), deposit: small, rent: small, recordRent: small, feeReserve: small,
    networkFee: small, depositReturns: null, reviewSeconds: 3600, releaseBy: null, releaseWindow: null, expiresAt: null,
    resultHash: null, resultBytes: null, preview: null, canSubmit: false, canRelease: false },
} as unknown as WorkerQuote;

/** A delivery the buyer turned down, while the provider may still dispute it. */
const turnedDown = {
  id: "job_1", role: "buying", kind: "hire", agentId: "agent_1", title: "Plain English Summary", request: "Sum this up.",
  price: usd(50), status: "in_review", statusText: "You turned this down.", createdAt: NOW - HOUR, updatedAt: NOW, task: TASK,
  listing: "Listing".padEnd(44, "1"), provider: "Provider".padEnd(44, "1"),
  result: { text: "Three short points.", uri: null, hash: "958ae81c", verified: true, files: [] },
  autoApproveAt: null, autoRefundAt: null, reviewEndsAt: NOW + 72 * HOUR,
  turnDown: { disputable: true, disputeEndsAt: NOW + 72 * HOUR, disputed: false, bond: usd(100), ifNobodyActs: "buyer_refunded", providerSuspended: false },
  canDispute: false, canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null,
  turnDownRecorded: true, firstRecordCost: null, receiptUrl: null, error: null,
} as unknown as JobView;

const escrow = (jobId: string, task: string, fundingSignature: string | null, signature: string | null) =>
  ({ jobId, task, status: "settled", deadline: null, reviewEndsAt: null, action: null, fundingSignature, signature });
const supplierHire = {
  parent: escrow("parent-job", PARENT, FUNDING, SETTLEMENT), child: escrow("child-job", CHILD, null, null), phase: "funded",
  purchaseKey: "k", payer: "seller-agent", sellerAgentId: "agent_1", parentSellerNet: usd(100), supplier: "supplier",
  supplierAuthority: "supplier-authority", treasury: "funding-treasury",
  policy: { allowedListings: ["l"], maxDebitLamports: "1", returnBeforeSecs: 60, reviewWindowSecs: 60, sharing: "public-brief" },
  request: { listing: "supplier-listing", brief: "Check totals", outputs: ["text"] },
  quote: { id: "q", price: usd(20), expiresAt: NOW + 60_000 },
  payout: { listingVersion: "1", price: usd(20), operator: null, operatorFeeBps: 0, operatorFee: usd(0), marketplaceFeeBps: 500,
    maximumMarketplaceFee: usd(1), minimumSellerNet: usd(19), minimumSellerNetIfOperatorCannotReceive: usd(19) },
  reviewReserve: usd(2), maxDebit: usd(25), dailyAvailable: usd(100), cap: usd(50), cutoff: 1_800_000_000, importReceipt: null,
} as unknown as ChildHireView;
const hireCard = () => createElement(ChildHireCard, { view: supplierHire, decide: async () => {}, refresh: async () => {}, openJob() {} });

describe("a Copy button beside each task address and receipt", () => {
  it("on a worker's job card, under Task address", () => {
    const html = renderToStaticMarkup(createElement(WorkApproval, { quote: workQuote, name: "Agent", refresh() {}, onNotice() {} }));
    expect(html).toContain(`<summary>Task address</summary>${copyRow(TASK)}</details>`);
  });

  it("on a turned-down job's details, as the Job", () => {
    const html = renderToStaticMarkup(createElement(TurnDownFacts, { job: turnedDown, now: NOW }));
    expect(html).toContain(`<dt>Job</dt><dd>${copyRow(TASK)}</dd>`);
    // The delivery fingerprint is not an address or a receipt: it stays as it was.
    expect(html).toContain("<dt>Delivery fingerprint</dt><dd><code>958ae81c</code></dd>");
  });

  it("on the release of private files, as the Task", () => {
    const preview = { parties: { authority: "Worker1111", claim: "Claim1", generation: "1", room: "Room1", task: TASK, worker: "W1", claimedAt: "1800000000" },
      keySignature: "sig", processing: "On this device", deadline: Date.now() + 60_000, files: [{ name: "theme.txt", bytes: 49 }] };
    const html = renderToStaticMarkup(createElement(PrivateInputs, { brief: "One haiku.", criteria: [], recipient: "Worker1111",
      processing: "On this device", supported: false, onApprove: async () => {}, grant: { preview: preview as never, release: async () => {} } }));
    expect(html).toContain(copyRow(TASK, "Task"));
    expect(html).not.toContain(`Task · ${TASK}`);
  });

  it("on a supplier hire: both jobs and both receipts", () => {
    const html = renderToStaticMarkup(hireCard());
    for (const [value, label] of [[PARENT, undefined], [FUNDING, "Funding receipt"], [SETTLEMENT, "Settlement receipt"], [CHILD, undefined]] as const) {
      expect(html).toContain(copyRow(value, label));
    }
    expect(html.match(/>Copy<\/button>/g)).toHaveLength(4);
    // The jobs still open as before.
    expect(html).toContain(">Open parent job</button>");
    expect(html).toContain(">Open supplier job</button>");
  });

  it("on the buyer's approval to share with a supplier, as the parent order", () => {
    const html = renderToStaticMarkup(createElement(ChildShareConsent, { parentTask: PARENT, supplier: "supplier",
      request: { listing: "supplier-listing", brief: "Check totals", outputs: ["text"] } as never, files: ["a.txt"],
      authorize: async () => "proof", choose() {} }));
    expect(html).toContain(copyRow(PARENT, "Parent order"));
  });
});

describe("pressing Copy", () => {
  it("copies the whole value of its own row and says Copied for a moment", async () => {
    const { window, document } = installMiniDom();
    const copied: string[] = [];
    window.agenc = { timeline: true, platform: "darwin", clipboardWrite: async (text: string) => { copied.push(text); } };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    const buttons = () => document.querySelectorAll("button").filter(button => ["Copy", "Copied"].includes(button.textContent));
    try {
      await act(async () => root.render(hireCard()));
      expect(buttons().map(button => button.textContent)).toEqual(["Copy", "Copy", "Copy", "Copy"]);
      for (const [index, value] of [PARENT, FUNDING, SETTLEMENT, CHILD].entries()) {
        await act(async () => { buttons()[index]!.dispatchEvent(new MiniEvent("click")); });
        expect(copied.at(-1)).toBe(value);
        expect(buttons()[index]!.textContent).toBe("Copied");
        // The button sits beside the value it copies.
        expect(buttons()[index]!.closest(".market-copy-value")!.querySelector("code")!.textContent).toBe(value);
        await act(async () => { vi.advanceTimersByTime(1_600); });
        expect(buttons()[index]!.textContent).toBe("Copy");
      }
      expect(copied).toEqual([PARENT, FUNDING, SETTLEMENT, CHILD]);
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
