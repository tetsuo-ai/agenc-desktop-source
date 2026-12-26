import { repeatedRequestTitleKey, repeatedWaitingTitleRevisions } from "../src/renderer/src/components/market/ReadyToPost.js";
import type { PreparedPost } from "../src/renderer/src/components/market/postList.js";
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import { DEFAULT_OUTPUT_AGREEMENT, outputAgreementCriterion } from "../src/vendor/agenc-wallet/job-exchange.js";
import type { MethodParams } from "../src/vendor/agenc-wallet/protocol.js";
import type { ApprovalView, Money } from "../src/vendor/agenc-wallet/types.js";
import { deadlineToLocal } from "../src/renderer/src/components/market/localDeadline.js";
import { whenWords } from "../src/renderer/src/components/market/plainWords.js";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { installMiniDom, MiniElement, MiniEvent } from "./helpers/mini-dom.js";

const scope = "sandbox:buyer";
const day = 86_400_000;
const stop: (() => void)[] = [];
let disk: ReturnType<typeof installDraftDB>;

/** Node has no Web Locks API, and posting a list needs navigator.locks. */
function installLocks() {
  const held = new Set<string>();
  const locks = {
    request: async (name: string, options: unknown, callback?: (lock: { name: string } | null) => unknown) => {
      const run = (typeof options === "function" ? options : callback) as (lock: { name: string } | null) => unknown;
      if (held.has(name)) return run(null);
      held.add(name);
      try { return await run({ name }); }
      finally { held.delete(name); }
    },
  };
  const nav = (globalThis as { navigator?: object }).navigator;
  if (nav) Object.defineProperty(nav, "locks", { configurable: true, value: locks });
  else vi.stubGlobal("navigator", { userAgent: "node", locks });
}

beforeEach(() => {
  vi.resetModules();
  installLocks();
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  disk = installDraftDB();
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

/** No decisions are deduplicated here. Even a second call with the same ID is visible. */
function fakeWallet() {
  const approvals = new Map<string, ApprovalView>();
  const quotes: MethodParams<"wallet.quotePost">[] = [];
  const decisions: string[] = [];
  const funded = new Set<string>();
  const committed: boolean[] = [];
  const wallet = {
    quotes, decisions, committed, funded,
    balance: { network: "sandbox", offline: false, rpcBusy: false, agents: [], usdcEnabled: true,
      main: { address: "buyer", balanceKnown: true, balance: sol(1_000_000_000n), usdcBalance: usdc("20000000"), usdcFrozen: false } },
    change: (_q: ApprovalView) => {},
    beforeQuote: async () => {},
    quoteError: (_p: MethodParams<"wallet.quotePost">): string | undefined => undefined,
    beforeAnswer: async (_id: string): Promise<string | undefined> => undefined,
  };
  const call = vi.fn(async (method: string, params: Record<string, unknown>) => {
    const ok = (result: unknown) => ({ ok: true, result });
    const error = (code: string) => ({ ok: false, error: { code, message: "The wallet refused this request." } });
    if (method === "overview") return ok(wallet.balance);
    if (method === "jobs.stageInputs") return ok({ commitment: "only-on-device", required: true, version: 1 });
    if (method === "wallet.quotePost") {
      const p = params as MethodParams<"wallet.quotePost">;
      quotes.push(p);
      const id = "purchase-" + quotes.length;
      await wallet.beforeQuote();
      const fault = wallet.quoteError(p);
      if (fault) return error(fault);
      const price = "units" in p.reward ? usdc(p.reward.units) : sol(BigInt((p.reward as { usdCents: number }).usdCents) * 100_000n);
      const total = sol((price.mint ? 0n : BigInt(price.lamports)) + 9_050_000n);
      const q: ApprovalView = {
        id, jobId: "job-" + id, agentId: "", agentName: "You", kind: "request", service: null,
        request: p.request, acceptance: [...p.acceptance ?? [], outputAgreementCriterion(p.outputs ?? DEFAULT_OUTPUT_AGREEMENT)],
        terms: { deadline: p.deadline ?? Math.floor(Date.now() / 1000) + p.deadlineDays! * 86400, listingDurationSecs: null,
          reviewWindowSecs: p.reviewWindowSecs!, eligibility: { minReputation: p.minReputation!, requiredCapabilities: p.requiredCapabilities! } },
        createdAt: Date.now(), expiresAt: Date.now() + 60_000, price, total, fromMain: total, deposits: sol(9_050_000n),
        refundableDeposit: sol(8_000_000n), fees: sol(1_050_000n), networkFees: sol(900_000n), retainedRent: sol(100_000n), cancellationRent: sol(50_000n),
      };
      wallet.change(q);
      approvals.set(id, q);
      return ok({ approval: q });
    }
    const id = String(params.approvalId);
    const q = approvals.get(id);
    if (!q) return error("NOT_FOUND");
    const job = { id: q.jobId, request: q.request, kind: q.kind, role: "buying", agentId: q.agentId, price: q.price, publicationVerified: funded.has(id),
      status: funded.has(id) ? "waiting" : "needs_approval" };
    if (method === "approvals.outcome") return ok({ approval: q, job, status: funded.has(id) ? "approved" : "pending" });
    if (method !== "approvals.decide" || params.approve !== true) throw Error(method);
    decisions.push(id);
    committed.push(disk.books.get(scope)?.posts?.pending?.id === id);
    const failure = await wallet.beforeAnswer(id);
    if (failure === "NOT_ENOUGH_MONEY") return error(failure);
    funded.add(id);
    if (failure === "unknown") return ok({ job: { ...job, status: "problem" } });
    if (failure === "unverified") return ok({ job: { ...job, status: "waiting" } });
    if (failure === "wrong amount") return ok({ job: { ...job, price: usdc("2000000"), status: "waiting", publicationVerified: true } });
    if (failure === "different") return ok({ job: { ...job, id: "another", status: "waiting", publicationVerified: true } });
    return failure ? error(failure) : ok({ job: { ...job, status: "waiting", publicationVerified: true } });
  });
  return { ...wallet, call, wallet };
}

async function setup() {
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
  const fake = fakeWallet();
  dom.window.agenc = { marketCall: fake.call, timeline: false, marketPrivateProcessing: async () => "Local" };
  const { MarketHire } = await import("../src/renderer/src/components/market/MarketHire.js");
  const { createRoot } = await import("react-dom/client");
  const jobs = vi.fn();
  async function view() {
    const box = dom.document.body.appendChild(create("div"));
    const root = createRoot(box as unknown as Element);
    stop.push(() => root.unmount());
    const render = async (walletScope = scope, shown = true) => {
      await act(async () => root.render(createElement(MarketHire, {
        key: walletScope, walletScope, shown, offline: fake.balance.offline, rpcBusy: fake.wallet.balance.rpcBusy, usdcEnabled: fake.wallet.balance.usdcEnabled, onHired: vi.fn(), onJobs: jobs, refresh() {}, postCost: null,
        agents: [], chatAgentId: null,
        search: { services: [], query: "", filters: {}, fee: null, error: null, hold() {}, readAt: null, total: 0, nextOffset: 0,
          loading: false, loadingMore: false, pending: false, recordsUnavailable: false, setFilters() {}, setQuery() {}, reload() {}, more() {}, refreshShown() {}, refreshNow() {}, attend() {} },
      })));
    };
    const leave = () => act(async () => root.render(null));
    const button = (label: string, index = 0) => {
      const control = box.querySelectorAll("button").filter(b => b.textContent.startsWith(label))[index];
      expect(control, "Missing " + label).toBeDefined();
      return control!;
    };
    const field = (label: string) => box.querySelector('[aria-label="' + label + '"]')!;
    const brief = () => box.querySelector(".market-post")!.querySelector("textarea")!;
    const list = () => field("Ready to post");
    /** The line about what left the list, null without one. */
    const posted = () => box.querySelectorAll("p").find(node => /^\d+ requests? (?:is|are) posted\./.test(node.textContent))?.textContent ?? null;
    const start = async () => {
      if (!box.querySelector(".market-post")) await click(button("Post a request"));
    };
    const fill = async (name: string, amount = "1.00", payUsdc = true) => {
      await start();
      await enter(brief(), name);
      if (payUsdc) await enter(field("Currency"), "USDC");
      await enter(payUsdc ? field("Reward in USDC") : box.querySelector(".market-dollar")!.querySelector("input")!, amount);
      await tick();
    };
    const add = async (...args: Parameters<typeof fill>) => {
      await fill(...args);
      await click(button("Add to list"));
      expect(list()?.textContent).toContain(args[0].trim());
    };
    await render();
    return { box, button, field, brief, list, posted, add, fill, start, render, leave };
  }
  return { ...fake, dom, view, jobs, ...await view() };
}


const warnings = (list: MiniElement) => [...list.querySelectorAll("li")].map(row => ({
  title: row.querySelector("strong")?.textContent ?? "",
  warned: [...row.querySelectorAll(".market-warn")].some(node => node.textContent === "Repeated title"),
  status: row.textContent,
}));

const row = (revision: string, request: string, posted = false): PreparedPost => ({
  revision, posted, fields: { request },
} as PreparedPost);

describe("repeated request titles", () => {
  it("compares the full first line, trimmed and case-insensitive, before display shortening", () => {
    expect(repeatedRequestTitleKey("  Build A Map  \nmore")).toBe("build a map");
    expect(repeatedRequestTitleKey("BUILD A MAP")).toBe("build a map");
    expect(repeatedRequestTitleKey("   \nbody")).toBeNull();
    expect(repeatedRequestTitleKey("")).toBeNull();
    const prefix = "A".repeat(130);
    expect(repeatedRequestTitleKey(prefix + " one")).not.toBe(repeatedRequestTitleKey(prefix + " two"));
  });

  it("flags both waiting matches and ignores posted rows, pending payments and blank titles", () => {
    const rows = [
      row("a", "Same title"),
      row("b", "  same TITLE  "),
      row("c", "Other"),
      row("posted", "Same title", true),
      row("pending", "Same title"),
      row("blank", "   \nlater"),
      row("blank2", "\nagain"),
    ];
    expect([...repeatedWaitingTitleRevisions(rows, "pending")].sort()).toEqual(["a", "b"]);
    expect([...repeatedWaitingTitleRevisions([
      row("only", "Same title"),
      row("posted", "same title", true),
      row("pending", "SAME TITLE"),
    ], "pending")]).toEqual([]);
  });
});

it("flags both waiting rows whose trimmed titles match, ignoring case, and still allows posting", async () => {
  const f = await setup();
  await f.add("Build a map", "1.00");
  await f.add("  build A MAP  ", "2.00");
  await f.add("Write notes", "3.00");
  const shown = warnings(f.list());
  expect(shown.map(item => item.warned)).toEqual([true, true, false]);
  expect(f.list().querySelectorAll("strong").map(title => title.textContent)).toEqual(["Build a map", "build A MAP", "Write notes"]);
  expect(f.list().textContent).toContain("1.00 USDC");
  expect(f.list().textContent).toContain("2.00 USDC");
  expect(f.list().textContent).toContain("3.00 USDC");
  expect(f.button("Edit").hasAttribute("disabled")).toBe(false);
  expect(f.button("Remove").hasAttribute("disabled")).toBe(false);
  const post = f.button("Post all 3");
  expect(post.hasAttribute("disabled")).toBe(false);
  expect(f.decisions).toEqual([]);
});

it("leaves different titles unmarked when only their shortened display prefix matches", async () => {
  const f = await setup();
  const prefix = "Shared visible prefix " + "x".repeat(110);
  await f.add(prefix + " alpha");
  await f.add(prefix + " beta");
  const titles = f.list().querySelectorAll("strong").map(title => title.textContent);
  expect(titles[0]).toBe(titles[1]);
  expect(titles[0]?.endsWith("…")).toBe(true);
  expect(warnings(f.list()).map(item => item.warned)).toEqual([false, false]);
});

it("recomputes the warning when a repeated request is edited or removed", async () => {
  const f = await setup();
  await f.add("Twin request");
  await f.add("twin request");
  await f.add("Unique request");
  expect(warnings(f.list()).map(item => item.warned)).toEqual([true, true, false]);
  await click(f.button("Remove", 1));
  expect(warnings(f.list()).map(item => item.title)).toEqual(["Twin request", "Unique request"]);
  expect(warnings(f.list()).map(item => item.warned)).toEqual([false, false]);

  await f.add("TWIN REQUEST");
  expect(warnings(f.list()).map(item => item.warned)).toEqual([true, false, true]);
  await click(f.button("Edit", 0));
  expect(warnings(f.list()).map(item => item.title)).toEqual(["Unique request", "TWIN REQUEST"]);
  expect(warnings(f.list()).map(item => item.warned)).toEqual([false, false]);
  await enter(f.brief(), "Unique request");
  await tick();
  await click(f.button("Add to list"));
  const afterEdit = warnings(f.list());
  expect(afterEdit.map(item => item.title).sort()).toEqual(["TWIN REQUEST", "Unique request", "Unique request"]);
  expect(afterEdit.filter(item => item.title === "Unique request").every(item => item.warned)).toBe(true);
  expect(afterEdit.find(item => item.title === "TWIN REQUEST")?.warned).toBe(false);
});

it("does not flag a waiting request that only matches a posted row", async () => {
  const f = await setup();
  await f.add("Posted twin");
  await f.add("posted twin");
  expect(warnings(f.list()).map(item => item.warned)).toEqual([true, true]);
  await click(f.button("Post all 2"));
  expect(f.posted()).toMatch(/requests? (?:is|are) posted/);
  await f.add("Posted twin");
  const list = f.list();
  if (list) expect(warnings(list).some(item => item.warned)).toBe(false);
  expect(f.decisions.length).toBeGreaterThan(0);
});
