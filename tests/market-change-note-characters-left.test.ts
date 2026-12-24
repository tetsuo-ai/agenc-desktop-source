/**
 * The buyer's change request stops at 2000 characters. The row says how much room is left under "What should
 * change?" and warns near the limit. The real Market rows, mounted in a minimal DOM over mocked review data.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";
import type { JobView, Money } from "../src/vendor/agenc-wallet/types.js";
import type { ReviewQuote, ReviewRecord } from "../src/vendor/agenc-wallet/reviews.js";

const NOW = Date.now();
const HOUR = 3_600_000;
const HASH = "3b1d5f7a".repeat(8);
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });

const BUYING = {
  id: "job_example", role: "buying", kind: "hire", agentId: "agent_example", title: "Joke Maker", request: "One joke about cats.",
  price: usd(183), status: "delivered", statusText: "Delivered. Approve it to pay the provider.", createdAt: NOW - 10 * HOUR,
  updatedAt: NOW - 9 * HOUR, task: "FakeJobA111111111111111111111111111111111111", listing: null, provider: null,
  result: { text: "A joke about a dog.", uri: null, hash: HASH, verified: true, files: [] },
  autoApproveAt: NOW + 20 * HOUR, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: true,
  canAskChanges: true, canRefund: true, canRate: false, rating: null, ratingCost: null, turnDownRecorded: true,
  firstRecordCost: null, receiptUrl: null, error: null,
} as JobView;

/** The seller's side of a turned-down job, which may be disputed. */
const WORKING = {
  ...BUYING, id: "earn_example", role: "working", status: "in_review",
  autoApproveAt: null, reviewEndsAt: NOW + 60 * HOUR, canApprove: false, canAskChanges: false, canRefund: false,
  turnDown: { disputable: true, disputeEndsAt: NOW + 60 * HOUR, disputed: false, bond: usd(71), ifNobodyActs: "buyer_refunded", providerSuspended: false },
  canDispute: true, turnDownRecorded: false,
} as JobView;

const QUOTE: ReviewQuote = {
  id: "quote_example", actions: ["change", "reject", "dispute"], fee: usd(1), rejectionTotal: usd(1), disputeTotal: usd(83),
  rejectionRent: usd(0), disputeRent: usd(11), bond: usd(71), canPay: true, submissionBound: true, submissionCount: 1,
  deliveryHash: HASH, reviewEndsAt: NOW + 60 * HOUR, reviewWindowSeconds: 259_200, estimatedResubmitBy: null,
};

// The first test loads the whole Market row cold, which can pass vitest's 5 s on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

let dom: MiniDom;
let unmount: (() => void) | undefined;

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
});
afterEach(async () => {
  await act(async () => { unmount?.(); });
  unmount = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = (ms = 100) => act(async () => {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(ms);
  else await new Promise((resolve) => setTimeout(resolve, ms));
});

async function mount(job: JobView, extra: Partial<ReviewRecord> = {}, wallet?: string) {
  const sends: { review: { action: string; note: string } }[] = [];
  const state = {
    record: { entries: [], historyAvailable: true, termsAvailable: true, resubmitBy: null, quote: QUOTE, draft: null, ...extra } as ReviewRecord,
    job, reads: 0, sendFails: false, hold: undefined as Promise<void> | undefined,
  };
  dom.window.agenc = {
    timeline: true,
    marketCall: async (method: string, params: { review: { action: string; note: string } }) => {
      if (method === "jobs.reviewRecord") {
        state.reads++;
        await state.hold;
        return { ok: true, result: state.record };
      }
      if (method === "jobs.get") return { ok: true, result: { job: state.job } };
      if (method === "jobs.confirmReview") {
        sends.push(params);
        return state.sendFails
          ? { ok: false, error: { code: "NETWORK", retryable: true, message: "The network could not be reached." } }
          : { ok: true, result: null };
      }
      return { ok: true, result: null };
    },
  };
  Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms),
    clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  const { createRoot } = await import("react-dom/client");
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const root = createRoot(dom.document.body as unknown as Element);
  unmount = () => root.unmount();
  const draw = async (row: JobView) => {
    state.job = row;
    await act(async () => {
      root.render(createElement(MarketJobs, {
        data: { overview: { capabilities: [], agents: [], ...(wallet && { network: "sandbox", main: { address: wallet } }) },
          approvals: [], buying: row.role === "buying" ? [row] : [], working: row.role === "working" ? [row] : [], activity: [] } as never,
        role: row.role, onRole: () => {}, focusJobId: row.id, onFocused: () => {}, onFindSomeone: () => {}, refresh: () => {},
      }));
    });
    await settle();
  };
  await draw(job);
  return { sends, state, draw };
}

async function press(label: string) {
  const button = buttonNamed(dom, label);
  if (!button) throw new Error(`no ${label} button`);
  await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
  await settle();
}
const field = (): MiniElement => dom.document.querySelector("textarea")!;
const type = (value: string) => act(async () => {
  field().value = value;
  field().dispatchEvent(new MiniEvent("input"));
});
/** The element a screen reader reads as the field's description. */
const hint = (): MiniElement => dom.document.querySelector(`[id="${field().getAttribute("aria-describedby")}"]`)!;
const warning = (): MiniElement => hint().querySelector('[role="status"]')!;
const left = () => hint().textContent.trim();
const sendDisabled = () => buttonNamed(dom, "Send")!.hasAttribute("disabled");

it("shows the room left beside What should change, against the field's 2000 limit", async () => {
  await mount(BUYING);
  expect(dom.document.body.textContent).not.toContain("characters left");
  await press("Ask for changes");
  expect(field().getAttribute("maxlength")).toBe("2000");
  expect(left()).toBe("2,000 characters left");
  const label = field().closest("label")!;
  expect(label.textContent).toBe("What should change?");
  expect(label.nextSibling).toBe(hint());
  expect(hint().hasAttribute("aria-live")).toBe(false);
});

it("counts multiline text and Unicode as the field does, and counts back up to a cleared note", async () => {
  await mount(BUYING);
  await press("Ask for changes");
  await type("Cats.\nNot dogs.\n\n  Thanks ");
  expect(left()).toBe("1,974 characters left");
  // An emoji is two UTF-16 units, a combining accent is its own, a Chinese character is one.
  await type("😀e\u0301猫");
  expect(left()).toBe("1,995 characters left");
  await type("");
  expect(left()).toBe("2,000 characters left");
  expect(warning().textContent).toBe("");
  expect(sendDisabled()).toBe(true);
  await type(" \n ");
  expect(sendDisabled()).toBe(true);
});

it("warns in a status region near the limit and at the exact limit", async () => {
  await mount(BUYING);
  await press("Ask for changes");
  const region = warning();
  await type("a".repeat(1799));
  expect(left()).toBe("201 characters left");
  expect(region.textContent).toBe("");
  await type("a".repeat(1800));
  expect(left()).toBe("200 characters left Close to the limit.");
  expect(warning()).toBe(region);
  await type("a".repeat(1999));
  expect(left()).toBe("1 character left Close to the limit.");
  await type("a".repeat(2000));
  expect(left()).toBe("0 characters left Limit reached.");
  await type("a".repeat(1000));
  expect(left()).toBe("1,000 characters left");
  expect(region.textContent).toBe("");
});

it("counts a chat draft's words, a saved line break once, and says when a draft is too long", async () => {
  const draft = { action: "change" as const, note: "One\r\nTwo", attachments: [], quoteId: QUOTE.id };
  const first = await mount(BUYING, { draft });
  await press("Review chat draft");
  expect(left()).toBe("1,993 characters left");
  first.state.record = { ...first.state.record, draft: { ...draft, note: "a".repeat(2001) } };
  await press("Never mind");
  await first.draw({ ...BUYING, updatedAt: BUYING.updatedAt + 1 });
  await press("Review chat draft");
  expect(left()).toBe("1 character over the limit Shorten the note.");
});

it("keeps the draft and its count through a quote refresh", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { state, draw, sends } = await mount(BUYING);
  await press("Ask for changes");
  const note = "Cats, please.\n" + "a".repeat(1836);
  await type(note);
  expect(left()).toBe("150 characters left Close to the limit.");
  expect(sendDisabled()).toBe(false);
  const reads = state.reads;
  let answer!: () => void;
  state.hold = new Promise<void>(resolve => { answer = resolve; });
  state.record = { ...state.record, quote: { ...QUOTE, id: "quote_renewed", fee: usd(2) } };
  await draw({ ...BUYING, updatedAt: BUYING.updatedAt + 1, autoApproveAt: BUYING.autoApproveAt! + HOUR });
  // A changed row reads its costs again after a short pause.
  await settle(10_000);
  expect(state.reads).toBeGreaterThan(reads);
  expect(field().value).toBe(note);
  expect(left()).toBe("150 characters left Close to the limit.");
  expect(sendDisabled()).toBe(true);
  await act(async () => { answer(); });
  await settle();
  expect(field().value).toBe(note);
  expect(left()).toBe("150 characters left Close to the limit.");
  await press("Send");
  expect(sends).toHaveLength(1);
  expect(sends[0]!.review).toMatchObject({ action: "change", quoteId: "quote_renewed", note });
});

it("keeps the count with a note that was not sent, and starts again once the note is reset", async () => {
  const { state, sends } = await mount(BUYING);
  state.sendFails = true;
  await press("Ask for changes");
  await type("Cats, please.");
  await press("Send");
  expect(sends).toHaveLength(1);
  expect(field().value).toBe("Cats, please.");
  expect(left()).toBe("1,987 characters left");
  await press("Never mind");
  expect(field()).toBeNull();
  expect(dom.document.body.textContent).not.toContain("characters left");
  await press("Ask for changes");
  expect(left()).toBe("2,000 characters left");
  state.sendFails = false;
  await type("Cats, please.");
  await press("Send");
  expect(field()).toBeNull();
  await press("Ask for changes");
  expect(left()).toBe("2,000 characters left");
});

it("drops the count with the note when the delivery is no longer open to changes", async () => {
  const { draw } = await mount(BUYING);
  await press("Ask for changes");
  await type("Cats, please.");
  await draw({ ...BUYING, status: "changes_requested", canApprove: false, canAskChanges: false, updatedAt: BUYING.updatedAt + 1 });
  expect(field()).toBeNull();
  expect(dom.document.body.textContent).not.toContain("characters left");
  await draw({ ...BUYING, updatedAt: BUYING.updatedAt + 2 });
  await press("Ask for changes");
  expect(field().value).toBe("");
  expect(left()).toBe("2,000 characters left");
});

it("counts a change request the wallet's window had saved", async () => {
  vi.stubGlobal("localStorage", { getItem: () => null });
  installDraftDB();
  await mount(BUYING, {}, "FakeWalletA");
  await press("Ask for changes");
  await type("Cats,\nplease.");
  await settle();
  await act(async () => { unmount!(); });
  await mount(BUYING, {}, "FakeWalletA");
  await press("Ask for changes");
  expect(field().value).toBe("Cats,\nplease.");
  expect(left()).toBe("1,987 characters left");
});

it.each([
  ["Turn it down", BUYING, "Why are you turning this down?"],
  ["Dispute this turn-down", WORKING, "What evidence supports your dispute?"],
])("leaves the %s form alone", async (button, job, question) => {
  await mount(job);
  await press(button);
  await type("a".repeat(2000));
  expect(field().closest("label")!.textContent).toBe(question);
  expect(field().getAttribute("maxlength")).toBe("2000");
  expect(field().hasAttribute("aria-describedby")).toBe(false);
  expect(field().closest("label")!.nextSibling!.textContent).toBe("Attach public evidence or input files");
  expect(dom.document.body.textContent).not.toMatch(/characters? left|the limit|Limit reached/);
});
