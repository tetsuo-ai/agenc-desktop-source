/**
 * The card of a job says what became of it (a tester's pass over the finished app, 2026-12-30): a hire that was taken
 * at once, a turn-down that was disputed, a review that was published, a refund that arrived, and a contest.
 */
import { act, createElement, type ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import type { JobView, Money } from "../src/vendor/agenc-wallet/types.js";

let dom: ReturnType<typeof installMiniDom>;
const roots: (() => void)[] = [];
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const usdc = (units: string): Money => ({ mint: USDC_MINT, decimals: 6, units, lamports: units, usdCents: null });

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  installDraftDB();
  dom = installMiniDom();
  vi.stubGlobal("getComputedStyle", () => ({ width: "0px", height: "0px" }));
  Object.assign(dom.window, { setInterval, clearInterval });
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
});
afterEach(async () => {
  await act(async () => roots.splice(0).forEach(stop => stop()));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(element: ReactElement) {
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  roots.push(() => root.unmount());
  await act(async () => root.render(element));
  return box;
}

/** The opened card of one job of the buyer. */
async function card(job: JobView, answers: Record<string, () => unknown> = {}) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const calls: string[] = [];
  dom.window.agenc = { ...dom.window.agenc as object, timeline: true, windowVisible: () => true,
    marketCall: async (method: string) => {
      calls.push(method);
      return answers[method]?.() ?? { ok: true, result: method === "jobs.get" ? { job }
        : { entries: [], quote: null, draft: null, resubmitBy: null, termsAvailable: true, historyAvailable: true } };
    } };
  const box = await mount(createElement(MarketJobs, {
    data: { overview: { network: "sandbox", main: { address: "buyer", balanceKnown: true, balance: { lamports: "10000000", usdCents: 0 } }, agents: [] },
      working: [], buying: [job] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  }));
  if (!box.querySelector(".market-job-panel")) await click(box.querySelector(".market-job-row")!);
  await tick(100);
  return { box, calls, text: (part: string) => box.querySelector(part)?.textContent ?? "" };
}

const bought = (status: JobView["status"], over: object = {}) => ({ ...deliveredJob(), status, statusText: "", result: null, autoApproveAt: null,
  canApprove: false, canRefund: false, ...over }) as JobView;

/** A press on Hire: the wallet says that it was sent, and then answers with the job as it stands by then. */
async function hire(job: JobView) {
  const { untilSubmitted } = await import("../src/renderer/src/marketSubmissions.js");
  let hear!: (event: unknown) => void;
  dom.window.agenc = { onMarketEvent: (listener: typeof hear) => { hear = listener; return () => {}; } };
  const answer = Promise.withResolvers<{ job: JobView }>();
  const pressed = untilSubmitted("approvals.decide", { approvalId: "ask", approve: true }, () => answer.promise, () => {});
  hear({ type: "job", jobId: job.id, submitted: { job: { ...job, status: "starting" }, id: "ask", action: "hire" } });
  await pressed;
  answer.resolve({ job });
  await answer.promise;
}

const MISSING = "Confirmation is missing. Check this job before trying again.";

it.each(["working", "changes_requested", "delivered", "in_review", "paid"] as const)(
  "shows a hire that was taken before its text was read back like any other (%s)", async status => {
    const job = bought(status, { publicationVerified: false });
    await hire(job);
    const f = await card(job);
    expect(f.box.textContent).not.toContain(MISSING);
    expect(f.box.textContent).not.toContain("Check job");
    expect(f.text(".market-steps")).toMatch(/^HiredWorkingDelivered/);
  });

it.each(["starting", "waiting"] as const)("keeps the warning on a hire that nobody has taken and nobody has confirmed (%s)", async status => {
  const job = bought(status, { publicationVerified: false });
  await hire(job);
  const f = await card(job);
  expect(f.text(".market-job-row")).toContain(MISSING);
  expect(f.box.textContent).toContain("Check job");
  expect(f.box.querySelector(".market-steps")).toBeNull();
});

/** How often the eye reads these words on a page: what only a screen reader hears does not count. */
const seenTimes = (box: MiniElement, words: string) => {
  const count = (text: string) => text.split(words).length - 1;
  return count(box.textContent) - [...box.querySelectorAll(".market-sr")].reduce((sum, node) => sum + count(node.textContent), 0);
};

/** The list of jobs with one job of the buyer, closed. */
async function list(job: JobView) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  dom.window.agenc = { ...dom.window.agenc as object, timeline: true, windowVisible: () => true,
    marketCall: async (method: string) => ({ ok: true, result: method === "jobs.get" ? { job }
      : { entries: [], quote: null, draft: null, resubmitBy: null, termsAvailable: true, historyAvailable: true } }) };
  return mount(createElement(MarketJobs, {
    data: { overview: { network: "sandbox", main: { address: "buyer", balanceKnown: true, balance: { lamports: "10000000", usdCents: 0 } }, agents: [] },
      working: [], buying: [job] } as never,
    role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  }));
}

it("says once, in full and in its own column why a job did not start, and opening it is the check", async () => {
  const why = "The marketplace refused the request. A SOL fee may apply. Check the job and balances before retrying.";
  const job = bought("failed", { publicationVerified: false, statusText: why, error: why });
  await hire(job);
  const { failedSubmissions } = await import("../src/renderer/src/marketSubmissions.js");
  const box = await list(job);
  expect(box.querySelector(".market-job-failure")!.textContent).toBe(why);
  expect(seenTimes(box, why)).toBe(1);
  expect(box.textContent).not.toContain("Check job");
  expect(failedSubmissions([job])).toHaveLength(1);
  await click(box.querySelector(".market-job-row")!);
  expect(failedSubmissions([job])).toHaveLength(0);
  expect(box.querySelector(".market-job-panel")).not.toBeNull();
});

it("puts the way to check a hire without a confirmation under its words, and keeps both until somebody asks for the check", async () => {
  const job = bought("waiting", { publicationVerified: false });
  await hire(job);
  const { failedSubmissions } = await import("../src/renderer/src/marketSubmissions.js");
  const box = await list(job);
  expect(box.querySelector(".market-job-failure")!.textContent).toBe(MISSING);
  expect(box.querySelector(".market-job-check")!.textContent).toBe("Check job");
  expect(seenTimes(box, MISSING)).toBe(1);
  await click(box.querySelector(".market-job-row")!);
  expect(failedSubmissions([job])).toHaveLength(1);
  await click(box.querySelector(".market-job-check")!);
  expect(failedSubmissions([job])).toHaveLength(0);
  expect(box.querySelector(".market-job-check")).toBeNull();
  expect(box.querySelector(".market-job-panel")).not.toBeNull();
});

const DAY = 86_400_000;
const entry = (action: "reject" | "dispute", days: number) => ({ action, signature: action, hash: action, fee: null, rent: null,
  bond: action === "dispute" ? usdc("600000") : null, at: Date.now(), deadline: Date.now() + days * DAY, note: null, attachments: [] });
const TURNED_DOWN = "You turned this down. The time to dispute it ends in 3 days. If nobody disputes it, the price comes back.";
const turnedDown = (kind: JobView["kind"], ...entries: ReturnType<typeof entry>[]) => card(bought("in_review", {
  kind, price: usdc("2000000"), statusText: TURNED_DOWN, reviewEndsAt: Date.now() + 3 * DAY,
  turnDown: { disputable: true, disputeEndsAt: Date.now() + 3 * DAY, disputed: false, bond: usdc("600000"), ifNobodyActs: "buyer_refunded" },
}), { "jobs.reviewRecord": () => ({ ok: true, result: { entries, quote: null, draft: null, resubmitBy: null, termsAvailable: true, historyAvailable: true } }) });

it.each([["hire", "price", "The provider's bond"], ["request", "reward", "Their bond"]] as const)(
  "says at the top of a %s that the turn-down was disputed as soon as its history has the dispute", async (kind, what, bond) => {
    const f = await turnedDown(kind, entry("reject", 3), entry("dispute", 2));
    expect(f.text(".market-job-row")).toContain("Your turn-down was disputed. The reviewers' time to rule ends in 2 days. " +
      `If they rule for you, the ${what} comes back with the bond. If nobody rules, the ${what} comes back.`);
    expect(f.box.textContent).not.toContain("The time to dispute it ends");
    expect(f.text(".market-status")).toBe("disputed");
    expect(f.text(".market-steps")).toMatch(/Disputed$/);
    expect(f.text(".market-facts")).toMatch(new RegExp(`^The reviewers rule by.*in 2 days${bond}0\\.60 USDC$`));
  });

it("leaves a turn-down that nobody disputed as it was", async () => {
  const f = await turnedDown("hire", entry("reject", 3));
  expect(f.text(".market-job-row")).toContain(TURNED_DOWN);
  expect(f.text(".market-status")).toBe("turned down");
  expect(f.text(".market-facts")).toContain("The provider can dispute it until");
});

it("shows a published review at once in place of its form, and keeps the form when it was not published", async () => {
  const { PaidJobControls } = await import("../src/renderer/src/components/market/ConnectedJobPanels.js");
  const publish = vi.fn(async (): Promise<unknown> => ({ ok: false, error: { code: "NETWORK", message: "The network could not be reached." } }));
  dom.window.agenc = { marketCall: publish };
  const box = await mount(createElement(PaidJobControls, { job: bought("paid", { kind: "request" }), refresh() {} }));
  await click(box.querySelectorAll("button").find(button => button.textContent === "Leave a review")!);
  const field = box.querySelector("textarea")!;
  await act(async () => { field.value = "Clear and quick."; field.dispatchEvent(new MiniEvent("input")); });
  const send = () => act(async () => { box.querySelector("form")!.dispatchEvent(new MiniEvent("submit")); });
  await send();
  expect(box.textContent).toContain("The network could not be reached.");
  expect(box.querySelector("form")).not.toBeNull();
  publish.mockResolvedValueOnce({ ok: true, result: { review: { creator: "buyer", stars: 5, text: "Clear and quick." }, signature: "signed" } });
  await send();
  expect(publish).toHaveBeenLastCalledWith("jobs.publishReview", { jobId: "job_storm", stars: 5, text: "Clear and quick." });
  expect(box.textContent).toContain("Verified creator review by buyer: 5 of 5. Clear and quick.");
  expect(box.querySelector("form")).toBeNull();
});

const refunded = (...legs: object[]) => card(bought("refunded", { kind: "request", agentId: "", price: usdc("2000000"),
  statusText: "Refund of 2.00 USDC recorded. Check USDC credits on Home.",
  ...(legs.length && { usdcReceipts: [{ signature: "refund", account: "buyer", kind: "refund", at: Date.now(), delta: "-5000", payerFee: "5000",
    usdcMovements: legs.map(leg => ({ task: "task", signature: "refund", kind: "refund", amount: usdc("2000000"), recipient: "buyer", deferred: false, ...leg })) }] }) }));

it("says that a refund is back when its receipt shows the money in the main balance", async () => {
  const f = await refunded({});
  expect(f.text(".market-job-row")).toContain("Refund of 2.00 USDC recorded. The money came back to your main balance.");
  expect(f.box.textContent).not.toContain("Check USDC credits on Home.");
});

it.each([["waits as a credit", [{ deferred: true }]], ["came with a bond that waits as a credit", [{}, { kind: "bond award", deferred: true }]],
  ["has no receipt yet", []]] as const)("sends the person to the credits on Home when the refund %s", async (_, legs) => {
  const f = await refunded(...legs);
  expect(f.text(".market-job-row")).toContain("Refund of 2.00 USDC recorded. Check USDC credits on Home.");
});

it("asks for no review terms of a contest, which the wallet never gives, and says nothing of them", async () => {
  const contest = bought("delivered", { kind: "request", statusText: "Choose the winner.",
    terms: { contest: { maxEntries: 2, entryDepositLamports: "10000000", releaseAt: 2_000_000_000 }, deadline: null, reviewWindowSecs: 86400, eligibility: null, listingDurationSecs: null },
    contestEntries: ["one", "two"].map(id => ({ id, worker: id, recipient: id, hash: id, dataHex: "00", submittedAt: 1_800_000_000, status: "submitted", text: id, uri: null })) });
  const f = await card(contest, { "jobs.reviewRecord": () => ({ ok: false, error: { code: "NOT_ALLOWED", message: "Review contest entries in Jobs." } }) });
  for (let i = 0; i < 12; i++) await tick(10_000);
  expect(f.box.textContent).not.toContain("Review details are unavailable.");
  expect(f.calls).not.toContain("jobs.reviewRecord");
});
