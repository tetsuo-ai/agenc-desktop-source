import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import { DEFAULT_OUTPUT_AGREEMENT, outputAgreementCriterion } from "../src/vendor/agenc-wallet/job-exchange.js";
import type { MethodParams } from "../src/vendor/agenc-wallet/protocol.js";
import type { ApprovalView, Money } from "../src/vendor/agenc-wallet/types.js";
import { deadlineToLocal } from "../src/renderer/src/components/market/localDeadline.js";
import type { PreparedPost } from "../src/renderer/src/components/market/postList.js";
import type { PostList } from "../src/renderer/src/components/market/ReadyToPost.js";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { installMiniDom, MiniElement, MiniEvent } from "./helpers/mini-dom.js";

const scope = "sandbox:buyer";
const day = 86_400_000;
const stop: (() => void)[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  installDraftDB();
});

afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tick = (ms = 300) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const enter = (node: MiniElement, value: string) => act(async () => {
  if (node.localName === "input" && !("type" in node)) Object.assign(node, { type: "text" });
  node.value = value;
  node.dispatchEvent(new MiniEvent(node.localName === "select" ? "change" : "input"));
});
const sol = (value: bigint): Money => ({ lamports: String(value), usdCents: Number(value) / 100_000 });
const usdc = (value: string): Money => ({ mint: USDC_MINT, decimals: 6, units: value, lamports: value, usdCents: null });

function makeRow(revision: string, request: string, overrides: Partial<PreparedPost["fields"]> = {}, extra: Partial<PreparedPost> = {}): PreparedPost {
  return {
    revision,
    at: Date.now(),
    fields: {
      request,
      criteria: "",
      date: "",
      reviewText: "1",
      reviewUnit: "86400",
      reward: "1.00",
      usdc: true,
      days: "7",
      slots: "1",
      reputation: "0",
      mask: "1",
      fileNames: "",
      ...overrides,
    },
    cost: { sol: "9050000", usdc: "1000000", reward: "1000000", back: "8000000" },
    last: { id: "quote-" + revision, jobId: "job-" + revision },
    ...extra,
  };
}

function makeList(overrides: Partial<PostList> = {}): PostList {
  return {
    rows: [],
    ready: true,
    busy: false,
    formVersion: 0,
    message: "",
    posting: undefined,
    posted: 0,
    sent: false,
    closePosted: vi.fn(),
    add: vi.fn(async () => {}),
    edit: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    keep: vi.fn(async () => {}),
    check: vi.fn(async () => {}),
    post: vi.fn(async () => {}),
    ...overrides,
  };
}

function deliveryList(root: MiniElement): MiniElement | null {
  return root.querySelectorAll("dl").find(dl => {
    const label = dl.getAttribute("aria-label");
    if (label && /delivery/i.test(label)) return true;
    const labelledBy = dl.getAttribute("aria-labelledby");
    if (!labelledBy) return false;
    const heading = root.querySelector(`[id="${labelledBy}"]`);
    return heading !== null && /delivery/i.test(heading.textContent);
  }) ?? null;
}

function deliveryEntries(dl: MiniElement): [string, string][] {
  return dl.querySelectorAll("div").map(row => [
    row.querySelector("dt")?.textContent.trim() ?? "",
    row.querySelector("dd")?.textContent.trim() ?? "",
  ]);
}

function mountDom() {
  const dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const el = create(tag);
    if (tag === "option") Object.defineProperty(el, "value", { get: () => el.getAttribute("value") });
    if (tag === "select") {
      let picked: string | undefined;
      Object.defineProperty(el, "value", {
        get: () => picked ?? el.options.find(o => (o as unknown as HTMLOptionElement).selected)?.value,
        set: value => { picked = value; },
      });
    }
    if (tag === "textarea") Object.defineProperty(el, "defaultValue", { set: value => { el.value = value; } });
    return el;
  };
  return dom;
}

describe("Ready to post delivery date summary", () => {
  it("groups waiting rows by duration with explicit deadlines separate, excludes posted and reserved rows, and alters nothing", async () => {
    const dom = mountDom();
    const marketCall = vi.fn();
    dom.window.agenc = { marketCall, timeline: false };
    const { ReadyToPost } = await import("../src/renderer/src/components/market/ReadyToPost.js");
    const { createRoot } = await import("react-dom/client");
    const rows = [
      makeRow("r1", "Build chart", { days: "14" }),
      makeRow("r2", "Already sent", { days: "30" }, { posted: true }),
      makeRow("r3", "Fix login", { days: "1" }),
      makeRow("r4", "In flight", { days: "3" }),
      makeRow("r5", "Write brief", { days: "14" }),
      makeRow("r6", "Launch notes", { days: "7", date: "2027-01-15T12:00" }),
      makeRow("r7", "Second in flight", { days: "30" }),
    ];
    const list = makeList({
      rows,
      pending: {
        id: "quote-r4",
        jobId: "job-r4",
        revision: "r4",
        more: [{ id: "quote-r7", jobId: "job-r7", revision: "r7" }],
      },
    });

    const box = dom.document.body.appendChild(dom.document.createElement("div"));
    const root = createRoot(box as unknown as Element);
    stop.push(() => root.unmount());
    await act(async () => {
      root.render(createElement(ReadyToPost, { list, disabled: false, connectionPaused: false, canEdit: true }));
    });

    const section = box.querySelector('[aria-label="Ready to post"]')!;
    expect(section).not.toBeNull();
    const summary = deliveryList(section);
    expect(summary).not.toBeNull();
    expect(deliveryEntries(summary!)).toEqual([
      ["1 day", "1 request"],
      ["14 days", "2 requests"],
      ["Fixed date", "1 request"],
    ]);

    // Read-only: no interactive controls inside the summary.
    expect(summary!.querySelectorAll("button, a, input, select, textarea, details, summary")).toEqual([]);
    // Existing list order and totals are unchanged.
    expect(section.querySelector("ol")!.querySelectorAll("strong").map(node => node.textContent)).toEqual([
      "Build chart",
      "Fix login",
      "In flight",
      "Write brief",
      "Launch notes",
      "Second in flight",
    ]);
    expect(section.textContent).toContain("4 requests, 4.00 USDC and 0.0362 SOL in total.");
    expect(box.querySelector(`[id="${summary!.getAttribute("aria-labelledby")}"]`)?.textContent).toBe("Delivery dates");
    // No quotes, edits, removals or submissions triggered.
    expect(marketCall).toHaveBeenCalledTimes(0);
    expect(list.add).toHaveBeenCalledTimes(0);
    expect(list.edit).toHaveBeenCalledTimes(0);
    expect(list.remove).toHaveBeenCalledTimes(0);
    expect(list.keep).toHaveBeenCalledTimes(0);
    expect(list.check).toHaveBeenCalledTimes(0);
    expect(list.post).toHaveBeenCalledTimes(0);
  });

  it("hides the summary when no rows are waiting, handles posting/editing/unpriced states, and keeps accessible ids unique", async () => {
    const dom = mountDom();
    const marketCall = vi.fn();
    dom.window.agenc = { marketCall, timeline: false };
    const { ReadyToPost } = await import("../src/renderer/src/components/market/ReadyToPost.js");
    const { createRoot } = await import("react-dom/client");
    const box = dom.document.body.appendChild(dom.document.createElement("div"));
    const root = createRoot(box as unknown as Element);
    stop.push(() => root.unmount());

    // Only reserved and posted rows: section is shown for recovery, summary stays hidden.
    const reservedOnly = makeList({
      rows: [
        makeRow("r1", "Posted work", { days: "7" }, { posted: true }),
        makeRow("r2", "Held work", { days: "3" }),
      ],
      pending: { id: "quote-r2", jobId: "job-r2", revision: "r2" },
    });
    await act(async () => {
      root.render(createElement(ReadyToPost, { list: reservedOnly, disabled: false, connectionPaused: false, canEdit: true }));
    });
    expect(deliveryList(box)).toBeNull();

    // Empty list: no section and no summary.
    await act(async () => {
      root.render(createElement(ReadyToPost, { list: makeList(), disabled: false, connectionPaused: false, canEdit: true }));
    });
    expect(deliveryList(box)).toBeNull();

    // Posting in progress + form open (!canEdit) + unpriced waiting row + two instances with distinct ids.
    const activeList = makeList({
      rows: [
        makeRow("r1", "Sending now", { days: "3" }),
        makeRow("r2", "Needs reprice", { days: "7", usdc: false }, {
          cost: { sol: "9050000", usdc: "0", reward: "1000000", back: "8000000" },
        }),
        makeRow("r3", "Deadline job", { date: "2027-02-01T10:00" }),
      ],
      pending: { id: "quote-r1", jobId: "job-r1", revision: "r1" },
      posting: "r1",
      busy: true,
    });
    const otherList = makeList({
      rows: [makeRow("o1", "Other list", { days: "1" })],
    });
    await act(async () => {
      root.render(createElement("div", null,
        createElement(ReadyToPost, { list: activeList, disabled: false, connectionPaused: false, canEdit: false }),
        createElement(ReadyToPost, { list: otherList, disabled: false, connectionPaused: false, canEdit: true }),
      ));
    });
    const sections = box.querySelectorAll('[aria-label="Ready to post"]');
    expect(sections).toHaveLength(2);
    const first = deliveryList(sections[0]!);
    const second = deliveryList(sections[1]!);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(deliveryEntries(first!)).toEqual([
      ["7 days", "1 request"],
      ["Fixed date", "1 request"],
    ]);
    expect(deliveryEntries(second!)).toEqual([["1 day", "1 request"]]);
    expect(first!.getAttribute("aria-labelledby")).not.toBe(second!.getAttribute("aria-labelledby"));
    expect(marketCall).toHaveBeenCalledTimes(0);
    expect(activeList.post).toHaveBeenCalledTimes(0);
    expect(otherList.post).toHaveBeenCalledTimes(0);
  });

  it("updates across mixed durations, a fixed date, editing and removal without extra quotes or submissions", async () => {
    const dom = mountDom();
    const quotes: MethodParams<"wallet.quotePost">[] = [];
    const decisions: string[] = [];
    const marketCall = vi.fn(async (method: string, params: Record<string, unknown>) => {
      const ok = (result: unknown) => ({ ok: true, result });
      if (method === "overview") {
        return ok({
          network: "sandbox", offline: false, rpcBusy: false, agents: [], usdcEnabled: true,
          main: { address: "buyer", balanceKnown: true, balance: sol(1_000_000_000n), usdcBalance: usdc("20000000"), usdcFrozen: false },
        });
      }
      if (method === "wallet.quotePost") {
        const p = params as MethodParams<"wallet.quotePost">;
        quotes.push(p);
        const id = "purchase-" + quotes.length;
        const price = "units" in p.reward ? usdc(p.reward.units) : sol(BigInt((p.reward as { usdCents: number }).usdCents) * 100_000n);
        const total = sol((price.mint ? 0n : BigInt(price.lamports)) + 9_050_000n);
        const q: ApprovalView = {
          id, jobId: "job-" + id, agentId: "", agentName: "You", kind: "request", service: null,
          request: p.request, acceptance: [...p.acceptance ?? [], outputAgreementCriterion(p.outputs ?? DEFAULT_OUTPUT_AGREEMENT)],
          terms: {
            deadline: p.deadline ?? Math.floor(Date.now() / 1000) + p.deadlineDays! * 86400,
            listingDurationSecs: null, reviewWindowSecs: p.reviewWindowSecs!,
            eligibility: { minReputation: p.minReputation!, requiredCapabilities: p.requiredCapabilities! },
          },
          createdAt: Date.now(), expiresAt: Date.now() + 60_000, price, total, fromMain: total,
          deposits: sol(9_050_000n), refundableDeposit: sol(8_000_000n), fees: sol(1_050_000n),
          networkFees: sol(900_000n), retainedRent: sol(100_000n), cancellationRent: sol(50_000n),
        };
        return ok({ approval: q });
      }
      if (method === "approvals.decide") decisions.push(String(params.approvalId));
      return { ok: false, error: { code: "NOT_FOUND", message: "Unexpected call" } };
    });
    dom.window.agenc = { marketCall, timeline: false, marketPrivateProcessing: async () => "Local" };

    const { MarketHire } = await import("../src/renderer/src/components/market/MarketHire.js");
    const { createRoot } = await import("react-dom/client");
    const box = dom.document.body.appendChild(dom.document.createElement("div"));
    const root = createRoot(box as unknown as Element);
    stop.push(() => root.unmount());

    await act(async () => {
      root.render(createElement(MarketHire, {
        walletScope: scope, shown: true, offline: false, rpcBusy: false, usdcEnabled: true,
        onHired: vi.fn(), onJobs: vi.fn(), refresh() {}, postCost: null, agents: [], chatAgentId: null,
        search: {
          services: [], query: "", filters: {}, fee: null, error: null, hold() {}, readAt: null, total: 0, nextOffset: 0,
          loading: false, loadingMore: false, pending: false, recordsUnavailable: false,
          setFilters() {}, setQuery() {}, reload() {}, more() {}, refreshShown() {}, refreshNow() {}, attend() {},
        },
      }));
    });

    const button = (label: string, index = 0) => {
      const control = box.querySelectorAll("button").filter(b => b.textContent.startsWith(label))[index];
      expect(control, "Missing " + label).toBeDefined();
      return control!;
    };
    const field = (label: string) => box.querySelector(`[aria-label="${label}"]`)!;
    const listSection = () => box.querySelector('[aria-label="Ready to post"]');
    const addRow = async (name: string, options: { days?: string; fixedDate?: string } = {}) => {
      if (!box.querySelector(".market-post")) await click(button("Post a request"));
      await enter(box.querySelector(".market-post")!.querySelector("textarea")!, name);
      await enter(field("Currency"), "USDC");
      await enter(field("Reward in USDC"), "1.00");
      if (options.days) await enter(field("Done within"), options.days);
      if (options.fixedDate) await enter(box.querySelector('[step="1"]')!, deadlineToLocal(options.fixedDate));
      await tick();
      await click(button("Add to list"));
    };

    const fixed = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 5 * day).toISOString().slice(0, 16);
    await addRow("First three-day", { days: "3" });
    await addRow("One-week task", { days: "7" });
    await addRow("Second three-day", { days: "3" });
    await addRow("Calendar deadline", { fixedDate: fixed });

    const section = listSection()!;
    expect(deliveryEntries(deliveryList(section)!)).toEqual([
      ["3 days", "2 requests"],
      ["7 days", "1 request"],
      ["Fixed date", "1 request"],
    ]);
    expect(section.querySelector("ol")!.querySelectorAll("strong").map(node => node.textContent)).toEqual([
      "First three-day",
      "One-week task",
      "Second three-day",
      "Calendar deadline",
    ]);
    expect(section.textContent).toContain("4 requests, 4.00 USDC and 0.036 SOL in total. 0.032 SOL of it comes back later.");
    expect(button("Post all 4").textContent).toContain("4.00 USDC + 0.036 SOL from your main balance");

    const quotesBeforeRemove = quotes.length;
    await click(button("Remove", 3));
    expect(deliveryEntries(deliveryList(listSection()!)!)).toEqual([
      ["3 days", "2 requests"],
      ["7 days", "1 request"],
    ]);
    expect(button("Post all 3").textContent).toContain("3.00 USDC + 0.027 SOL from your main balance");
    expect(quotes).toHaveLength(quotesBeforeRemove);

    // Moving a row back to the form removes it from waiting immediately.
    await click(button("Edit", 0));
    expect(deliveryEntries(deliveryList(listSection()!)!)).toEqual([
      ["3 days", "1 request"],
      ["7 days", "1 request"],
    ]);

    // Remove remaining waiting rows: summary and list disappear.
    await click(button("Remove", 0));
    expect(deliveryEntries(deliveryList(listSection()!)!)).toEqual([["3 days", "1 request"]]);
    await click(button("Remove", 0));
    expect(listSection()).toBeNull();
    expect(deliveryList(box)).toBeNull();
    expect(decisions).toEqual([]);
  });
});
