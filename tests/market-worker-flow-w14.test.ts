import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { JobView, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { ContestEntries } from "../src/renderer/src/components/market/ContestEntries.js";
import { openWorkJob, shortWorkCard } from "../src/renderer/src/components/market/ChatWorkCards.js";
import { roomResultPreview } from "../src/renderer/src/components/market/deliveryPreview.js";
import { whenWords } from "../src/renderer/src/components/market/JobTerms.js";
import { deadlineText } from "../src/renderer/src/components/market/turnDown.js";
import { followMarketJob } from "../src/renderer/src/market.js";

/** w14 (a tester's real test 14 of rel/0.1.17, rt14-a and rt14-c). */

const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
function openText(html: string): string {
  return html.replace(/<details[\s\S]*?<\/details>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
}

describe("the worker sees its own contest entry (rt14-a minor)", () => {
  const job = {
    id: "earn_agent_1_Task1", kind: "request", role: "working", status: "paid", title: "A sea sentence", agentId: "agent_1", price: money("1000000", 10),
    terms: { contest: { maxEntries: 3, entryDepositLamports: "10000000", releaseAt: 2_000_000_000 }, deadline: 1, reviewWindowSecs: 86400, eligibility: null, listingDurationSecs: null },
    contestEntries: [], contestNext: null,
    result: { text: "The **sea** keeps its own time.", uri: null, hash: "abc", verified: true, files: [] },
  } as unknown as JobView;

  it("shows Your entry with its text, not the empty page line", () => {
    const text = openText(renderToStaticMarkup(createElement(ContestEntries, { job, refresh: () => {} })));
    expect(text).not.toContain("No submissions on this page");
    expect(text).toContain("Your entry");
    // The job view shows the delivery right below: the entry points to it, the text is said once.
    expect(text).toContain("What your agent entered is below.");
    expect(text).not.toContain("The sea keeps its own time.");
    expect(text).not.toMatch(/Choose winner|Reject entry|Quote/);
  });
  it("shows the entry's own text when the job has no delivery to show", () => {
    const own = { ...job, result: null, contestEntries: [{ status: "submitted", text: "Salt air, good coffee.", uri: null }] } as unknown as JobView;
    const text = openText(renderToStaticMarkup(createElement(ContestEntries, { job: own, refresh: () => {} })));
    expect(text).toContain("Your entry");
    expect(text).toContain("Salt air, good coffee.");
  });
});

const job = {
  cleanup: false, brief: "", direct: false, selectionDeadline: null, buyer: "B", worker: "W", treasury: "T",
  futureRent: money("0", 0), task: "Task1", title: "Write one short sentence about the sea", request: "One sentence about the sea.",
  criteria: [], reward: money("1000000", 10), payout: money("900000", 9), deposit: money("5000000", 50),
  deadline: 0, reviewSeconds: 0, rent: money("0", 0), recordRent: money("0", 0),
  feeReserve: money("0", 0), modelBudgetCents: 19, networkFee: money("5000", 0.05), contest: false, depositReturns: true,
  releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null, preview: null,
  canSubmit: true, canRelease: false,
};
const quote = (action: "claim" | "submit"): WorkerQuote => ({
  flows: [{ label: "Network fee", from: "A", to: "N", amount: money("5000", 0.05) }], balances: [], id: "work_1", agentId: "agent_1", action, job,
  expiresAt: Date.now() + 300_000, charge: money("5000", 0.05), dailyRemaining: money("0", 0),
} as unknown as WorkerQuote);

describe("the work cards say the network fee once (rt14-a minor, rt14-c 3)", () => {
  it("lists one network fee row on Take job and Submit", () => {
    for (const action of ["claim", "submit"] as const) {
      const rows = shortWorkCard(quote(action)).details.filter(row => /network fee/i.test(row.label));
      expect(rows).toHaveLength(1);
    }
  });
});

describe("the room's folder stays out of the open (rt14-c 3)", () => {
  it("the Submit card says the file by its name", () => {
    expect(roomResultPreview("Delivered as: sea_sentence.txt (in /work/outbox)").text).toBe("Delivered as: sea_sentence.txt");
    expect(roomResultPreview("Saved to /work/outbox/sea_sentence.txt.").text).toBe("Saved to sea_sentence.txt.");
  });
});

describe("Market says a time one way (rt14-a minor)", () => {
  it("a turn-down clock reads like every other time", () => {
    const now = new Date(2026, 10, 26, 9, 0).getTime();
    const at = new Date(2026, 10, 29, 14, 18).getTime();
    expect(deadlineText(at, now)).toBe(`${whenWords(at, now)}, in 3 days`);
    expect(deadlineText(at, now)).not.toContain(" at ");
  });
});

describe("Follow it in Market opens the job (rt14-c 2)", () => {
  it("selects the worker's job before Market opens", () => {
    const g = globalThis as { window?: unknown };
    const had = g.window;
    g.window = new EventTarget();
    try {
      let opened = 0;
      openWorkJob(quote("claim"), () => { opened += 1; });
      expect(opened).toBe(1);
      let link: unknown = null;
      const stop = followMarketJob((shown) => { link = shown; });
      stop();
      expect(link).toEqual({ jobId: "earn_agent_1_Task1", role: "working" });
    } finally {
      g.window = had;
    }
  });
});
