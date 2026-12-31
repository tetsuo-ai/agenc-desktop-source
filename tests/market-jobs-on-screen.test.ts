import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

/** A window whose rows come on the screen when the test says so. */
class Screen {
  static watched = new Map<unknown, Screen>();
  constructor(readonly found: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(row: unknown): void { Screen.watched.set(row, this); }
  disconnect(): void { for (const [row, watcher] of Screen.watched) if (watcher === this) Screen.watched.delete(row); }
}
let dom: MiniDom;
let root: Root;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  dom = installMiniDom();
  Screen.watched.clear();
  vi.stubGlobal("IntersectionObserver", Screen);
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  Object.assign(dom.window, { setInterval, clearInterval });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  (await import("../src/renderer/src/market.js")).forgetMarketPanel();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const rows = () => dom.document.querySelectorAll(".market-job");
const move = (row: MiniElement, isIntersecting: boolean) => act(async () => { Screen.watched.get(row)?.found([{ isIntersecting }]); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function show(jobs: JobView[], answer: (id: string) => unknown, focusJobId: string | null = null) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const asked: string[] = [];
  dom.window.agenc = { timeline: true, marketCall: async (method: string, { jobId }: { jobId: string }) => {
    asked.push(`${method} ${jobId}`);
    return method === "jobs.reviewRecord"
      ? { ok: true, result: { entries: [], historyAvailable: true, termsAvailable: true, quote: null } } : answer(jobId);
  } };
  await act(async () => {
    root.render(createElement(MarketJobs, {
      data: { overview: { agents: [] }, buying: jobs, working: [], jobsStale: false } as never,
      role: "buying", onRole() {}, focusJobId, onFocused() {}, onFindSomeone() {}, refresh() {},
    }));
  });
  return asked;
}
const about = (asked: readonly string[]) => [...new Set(asked.map(one => one.split(" ")[1]))];

it("reads only the jobs that are on the screen, not forty at once", async () => {
  const jobs = Array.from({ length: 40 }, (_, n): JobView => ({ ...deliveredJob(), id: `job_${n}`, task: `Task${n}`, previewTruncated: true }));
  const asked = await show(jobs, id => ({ ok: true, result: { job: { ...jobs.find(job => job.id === id)!, previewTruncated: false } } }));
  await wait(5_000);
  expect(rows()).toHaveLength(40);
  expect(asked).toEqual([]);
  await move(rows()[0]!, true);
  await wait(150);
  expect(about(asked)).toEqual(["job_0"]);
  // Scrolled past: on the screen for a moment only.
  await move(rows()[7]!, true);
  await wait(100);
  await move(rows()[7]!, false);
  await wait(5_000);
  expect(about(asked)).toEqual(["job_0"]);
  // A press asks at once.
  await act(async () => { rows()[9]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  await act(async () => { rows()[9]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  expect(about(asked)).toEqual(["job_0", "job_9"]);
  // What was read stays read when the job leaves the screen.
  expect(Screen.watched.has(rows()[0])).toBe(false);
});

it("reads a job at once when another screen asks for it", async () => {
  const jobs = Array.from({ length: 3 }, (_, n): JobView => ({ ...deliveredJob(), id: `job_${n}`, task: `Task${n}` }));
  Object.assign(Object.getPrototypeOf(dom.document.createElement("li")), { scrollIntoView() {} });
  expect(about(await show(jobs, () => ({ ok: true, result: { job: jobs[2] } }), "job_2"))).toEqual(["job_2"]);
});

it("keeps the contest page during a slow refresh and drops decisions the new row no longer offers", async () => {
  const row = { ...deliveredJob(), kind: "request", result: null, canApprove: false, canRefund: false, previewTruncated: true,
    terms: { contest: { maxEntries: 2, releaseAt: Math.floor(Date.now() / 1000) + 60 }, reviewWindowSecs: 86400, deadline: null } } as JobView;
  const entry = { id: "one", hash: "a", worker: "worker", recipient: "recipient", dataHex: "", text: "The first poem.",
    uri: null, status: "submitted", submittedAt: 1_800_000_000 };
  const quote = { id: "first", action: "winner", entryId: entry.id, proof: entry.hash, prize: row.price, networkFee: row.price,
    recordCost: row.price, payer: "payer", recipient: entry.recipient, expiresAt: Date.now() + 60_000 };
  const full = { ...row, previewTruncated: false, contestEntries: [entry], contestQuote: quote };
  const next = Promise.withResolvers<unknown>();
  const read = () => ({ ok: true, result: { job: full } });
  await show([row], read);
  await move(rows()[0]!, true);
  await wait(150);
  const field = dom.document.querySelector("textarea")!;
  expect(field).toBeDefined();
  expect(buttonNamed(dom, "Confirm and pay winner")).toBeDefined();
  const update = { ...row, updatedAt: row.updatedAt + 1 };
  await show([update], () => next.promise);
  await wait(35_000);
  expect(dom.document.body.textContent).toContain(entry.text);
  expect(dom.document.body.textContent).not.toContain("reading all of this job");
  expect(dom.document.querySelector("textarea") === field).toBe(true);
  expect(buttonNamed(dom, "Pay this winner")?.hasAttribute("disabled")).toBe(false);
  expect(buttonNamed(dom, "Confirm and pay winner")).toBeUndefined();
  const second = { ...entry, id: "two", hash: "b", text: "The second poem." };
  await act(async () => next.resolve({ ok: true, result: { job: { ...update, previewTruncated: false, contestEntries: [second] } } }));
  expect(dom.document.body.textContent).not.toContain(entry.text);
  expect(dom.document.body.textContent).toContain(second.text);
  // Sometimes the list itself contained the last complete page.
  await show([{ ...full, contestEntries: [entry, second], updatedAt: row.updatedAt + 2 } as JobView], read);
  await wait(150);
  const failed = Promise.withResolvers<unknown>();
  const receipt = { action: "reject" as const, quoteId: "reject", entryId: entry.id, signature: "sent", transfers: [] };
  await show([{ ...row, updatedAt: row.updatedAt + 3, contestReceipt: receipt }], () => failed.promise);
  expect(dom.document.body.textContent).toContain(entry.text);
  expect(dom.document.querySelectorAll("textarea")).toHaveLength(1);
  await wait(26_000);
  expect(buttonNamed(dom, "Pay this winner")).toBeUndefined();
  expect(buttonNamed(dom, "Reject this entry")).toBeUndefined();
  await show([{ ...row, updatedAt: row.updatedAt + 4, status: "paid", contestReleaseOpen: true }], () => failed.promise);
  expect(dom.document.body.textContent).toContain(second.text);
  expect(buttonNamed(dom, "Release this share")).toBeUndefined();
  await act(async () => failed.resolve({ ok: false, error: { code: "NETWORK", message: "Offline." } }));
  expect(dom.document.body.textContent).toContain(second.text);
  expect(buttonNamed(dom, "Reject this entry")).toBeUndefined();
  expect(buttonNamed(dom, "Try again")).toBeDefined();
});

it("shows Cancel from the first moment, says that it reads the figures, and frees it only with them", async () => {
  const job: JobView = { ...deliveredJob(), status: "waiting", statusText: "Waiting for the provider to start.", canApprove: false, result: null, autoApproveAt: null };
  const whole = { ...job, refundQuote: "The full price comes back." };
  let answer: (value: unknown) => void = () => {};
  await show([job], () => new Promise(resolve => { answer = resolve; }));
  const cancel = () => buttonNamed(dom, "Cancel and get the price back")!;
  await act(async () => { rows()[0]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  expect(cancel().hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("reading what comes back");
  await act(async () => answer({ ok: false, error: { code: "BUSY", message: "Busy for a moment.", retryable: true } }));
  expect(cancel().hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("What comes back could not be read.");
  await act(async () => { dom.document.querySelectorAll("button").filter(node => node.textContent.trim() === "Try again").at(-1)!.dispatchEvent(new MiniEvent("click")); });
  expect(dom.document.body.textContent).toContain("reading what comes back");
  await act(async () => answer({ ok: true, result: { job: whole } }));
  expect(cancel().hasAttribute("disabled")).toBe(false);
  expect(dom.document.body.textContent).not.toContain("reading what comes back");
});

it("reads no review for a cancelled job but keeps the history of a refunded delivery", async () => {
  const returned: JobView = { ...deliveredJob(), status: "refunded", canApprove: false, canRefund: false, autoApproveAt: null };
  const open = async (job: JobView) => {
    const calls = await show([job], () => { throw Error("Unexpected read"); });
    await act(async () => { rows()[0]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
    return calls;
  };
  const cancelled = await open({ ...returned, id: "cancelled", result: null });
  expect(rows()[0]!.textContent).toContain("cancelled");
  expect(cancelled).toEqual([]);
  expect(await open(returned)).toContain("jobs.reviewRecord " + returned.id);
});

it("keeps Cancel on the card while the wallet cannot read the job, and frees it with the next row", async () => {
  // The owner's own Solana provider refused calls for 15 seconds (2026-12-24): the button was gone, without a word.
  const { canRefund: _, ...rest } = deliveredJob();
  const unread: JobView = { ...rest, id: "job_1", task: "Task1", status: "waiting", statusText: "Waiting for the provider to start.", canRefund: false,
    refundUnread: true, canApprove: false, result: null, autoApproveAt: null, updatedAt: 1 };
  const free: JobView = { ...unread, canRefund: true, refundQuote: "The full price comes back.", updatedAt: 2 };
  delete (free as { refundUnread?: true }).refundUnread;
  let whole = unread;
  const answer = () => ({ ok: true, result: { job: whole } });
  await show([unread], answer);
  const cancel = () => buttonNamed(dom, "Cancel and get the price back");
  await act(async () => { rows()[0]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  await wait(1_000);
  expect(cancel()?.hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("What comes back could not be read yet. Market tries again by itself.");
  whole = free;
  await show([free], answer);
  await wait(1_000);
  expect(cancel()?.hasAttribute("disabled")).toBe(false);
  expect(dom.document.body.textContent).not.toContain("could not be read");
  // Somebody took it: nothing to cancel, and nothing about it.
  whole = { ...unread, status: "working", updatedAt: 3 };
  delete (whole as { refundUnread?: true }).refundUnread;
  await show([whole], answer);
  await wait(1_000);
  expect(cancel()).toBeFalsy();
  expect(dom.document.body.textContent).not.toContain("could not be read");
});

it("keeps the review of a refunded delivery that cannot be fetched now", async () => {
  const job: JobView = { ...deliveredJob(), status: "refunded", statusText: "Your price was refunded.", result: null,
    deliveryUnread: "unreachable", canApprove: false, canRefund: false, autoApproveAt: null };
  await show([job], () => { throw Error("unexpected call"); });
  const note = "The wrong document was delivered.";
  dom.window.agenc.marketCall = async () => ({ ok: true, result: { termsAvailable: true, historyAvailable: true, quote: null,
    entries: [{ action: "reject", at: Date.now(), note, hash: "print", signature: "done", fee: job.price, rent: null, deadline: null, attachments: [] }] } }) as never;
  expect(rows()[0].textContent).not.toContain("cancelled");
  await act(async () => { rows()[0].querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  await wait(1_000);
  expect(rows()[0].textContent).toContain(note);
});

it.each([["winner", "Winner ·"], ["release", "Share released ·"], ["reject", "Rejected ·"]] as const)(
  "says what the receipt of a decision (%s) says while the entries cannot be read again", async (action, words) => {
  const entry = { id: "one", hash: "a", worker: "worker", recipient: "recipient", dataHex: "", text: "A short poem.",
    uri: null, status: "submitted", submittedAt: 1_800_000_000 } as const;
  const base = { ...deliveredJob(), kind: "request", result: null, canApprove: false, canRefund: false, autoApproveAt: null, previewTruncated: true,
    terms: { contest: { maxEntries: 2, releaseAt: Math.floor(Date.now() / 1000) + 60 }, reviewWindowSecs: 86_400, deadline: null } } as JobView;
  await show([base], () => ({ ok: true, result: { job: { ...base, previewTruncated: false, contestEntries: [entry, { ...entry, id: "two" }] } } }));
  await move(rows()[0], true);
  await wait(150);
  expect(rows()[0].textContent.split("Submitted ·")).toHaveLength(3);
  await show([{ ...base, updatedAt: base.updatedAt + 1, status: action === "winner" ? "paid" : base.status,
    contestReceipt: { action, entryId: entry.id, proof: entry.hash, quoteId: "q", signature: "payment", transfers: [] } } as JobView],
    () => ({ ok: false, error: { code: "NETWORK", message: "Offline." } }));
  await wait(1_000);
  const text = rows()[0].textContent;
  expect(text).toContain(entry.text);
  expect(text.split(words)).toHaveLength(2);
  expect(text.split("Submitted ·")).toHaveLength(2);
});
