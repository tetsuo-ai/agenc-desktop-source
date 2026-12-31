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

beforeEach(() => {
  vi.resetModules();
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
    const receipt = disk.books.get(scope)?.posts?.pending;
    committed.push(receipt?.id === id || !!receipt?.more?.some(row => row.id === id));
    const failure = await wallet.beforeAnswer(id);
    if (failure === "NOT_ENOUGH_MONEY") return error(failure);
    if (failure === "words") return { ok: false, error: { code: "NOT_AVAILABLE", message: wordFailure } };
    funded.add(id);
    if (failure === "unknown") return ok({ job: { ...job, status: "problem" } });
    if (failure === "unverified") return ok({ job: { ...job, status: "waiting" } });
    if (failure === "wrong amount") return ok({ job: { ...job, price: usdc("2000000"), status: "waiting", publicationVerified: true } });
    if (failure === "different") return ok({ job: { ...job, id: "another", status: "waiting", publicationVerified: true } });
    return failure ? error(failure) : ok({ job: { ...job, status: "waiting", publicationVerified: true } });
  });
  return { ...wallet, call, wallet };
}

async function setup(fake = fakeWallet()) {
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
        main: { ...fake.balance.main, spent: sol(0n) }, agents: [], chatAgentId: null,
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
    const fill = async (name: string, amount = "1.00", token = true) => {
      await start();
      await enter(brief(), name);
      const currency = token ? "USDC" : "SOL";
      if (field("Currency")?.value !== currency) await enter(field("Currency"), currency);
      await enter(token ? field("Reward in USDC") : box.querySelector(".market-dollar")!.querySelector("input")!, amount);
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

it("starts each request in USDC, shows the exact shortfall and edits a saved SOL row in dollars", async () => {
  const f = await setup();
  f.balance.main.usdcBalance = usdc("0");
  await f.render();
  await f.start();
  expect(f.field("Currency").value).toBe("USDC");
  expect(f.field("Reward in USDC")?.value).toBe("2.00");
  expect(f.box.textContent).toContain("Add 2.00 USDC to your main balance.");
  await enter(f.brief(), "Report");
  await tick();
  expect(f.quotes.at(-1)?.reward).toEqual({ mint: USDC_MINT, decimals: 6, units: "2000000" });
  expect(f.decisions).toEqual([]);
  await enter(f.field("Currency"), "SOL");
  const dollars = () => f.box.querySelector(".market-dollar")!.querySelector("input")!;
  expect(dollars().value).toBe("");
  await enter(dollars(), "3.25");
  await tick();
  await click(f.button("Add to list"));
  expect(f.field("Currency").value).toBe("USDC");
  await click(f.button("Edit"));
  expect(f.field("Currency").value).toBe("SOL");
  expect(dollars().value).toBe("3.25");
  await tick();
  expect(f.quotes.at(-1)?.reward).toEqual({ usdCents: 325 });
});

it("follows late availability until the first edit, even if the person clears it", async () => {
  const f = await setup();
  const available = async (enabled: boolean) => {
    f.balance.usdcEnabled = enabled;
    await f.render();
  };
  await available(false);
  await f.start();
  const dollars = () => f.box.querySelector(".market-dollar")!.querySelector("input")!;
  expect(dollars().value).toBe("");
  expect(f.field("Currency")).toBeNull();
  expect(f.box.querySelector(".market-post")!.textContent).not.toContain("USDC");
  await available(true);
  expect(f.field("Reward in USDC")?.value).toBe("2.00");
  await available(false);
  expect(disk.books.get(scope)?.drafts.post).toBeUndefined();
  await enter(f.brief(), "a");
  await enter(f.brief(), "");
  await available(true);
  expect(f.field("Currency").value).toBe("SOL");
  await enter(dollars(), "4");
  await f.leave();
  await f.render();
  await f.start();
  expect(f.field("Currency").value).toBe("SOL");
  expect(dollars().value).toBe("4");
});

it("switches openly to SOL for a contest and drops the previous reward and quote", async () => {
  const f = await setup();
  await f.fill("A contest", "4.50");
  expect(f.field("Who is paid").hasAttribute("disabled")).toBe(false);
  await enter(f.field("Who is paid"), "3");
  expect(f.field("Currency").value).toBe("SOL");
  expect(f.field("Currency").hasAttribute("disabled")).toBe(true);
  expect(f.box.textContent).toContain("Contests use SOL. Enter a new reward in dollars.");
  const dollars = f.box.querySelector(".market-dollar")!.querySelector("input")!;
  expect(dollars.value).toBe("");
  await tick();
  expect(f.quotes).toHaveLength(1);
  expect(f.box.querySelector(".market-purchase-decision")!.hasAttribute("disabled")).toBe(true);
  await enter(dollars, "2");
  await tick();
  expect(f.quotes.at(-1)).toMatchObject({ reward: { usdCents: 200 }, contestEntries: 3 });
  await enter(f.field("Who is paid"), "1");
  expect(f.field("Currency").value).toBe("SOL");
  expect(dollars.value).toBe("2");
  expect(f.decisions).toEqual([]);
});

it("moves just the quoted draft, restores every setting on Edit and removes without posting", async () => {
  const f = await setup();
  await f.start();
  expect(f.button("Add to list").hasAttribute("disabled")).toBe(true);
  await f.fill("Build a map", "1.023400");
  const deadline = new Date(Date.now() + 3 * day).toISOString().slice(0, 19);
  await enter(f.field("Done within"), "3");
  await enter(f.box.querySelector('[step="1"]')!, deadline);
  await enter(f.box.querySelectorAll("textarea")[1]!, "Check A\nCheck B");
  await enter(f.field("Required files"), "map.csv");
  await enter(f.field("Unit"), "3600");
  await enter(f.box.querySelector('[id="market-review-window"]')!, "8");
  await enter(f.box.querySelector('[max="10000"]')!, "600");
  await enter(f.box.querySelector('[maxlength="20"]')!, "9223372036854775809");
  expect(f.button("Add to list").hasAttribute("disabled")).toBe(true);
  await tick();
  await click(f.button("Add to list"));
  expect(f.brief().value).toBe("");
  expect(disk.books.get(scope)?.drafts.post).toBeUndefined();
  expect(f.list().textContent).toContain("1.0234 USDC");
  expect(f.list().textContent).toContain("Check B");
  expect(f.list().textContent).toContain("map.csv");
  expect(f.button("Edit").getAttribute("aria-label")).toContain("Build a map");
  await click(f.button("Edit"));
  expect(f.brief().value).toBe("Build a map");
  expect(f.field("Reward in USDC").value).toBe("1.023400");
  expect(f.field("Unit").value).toBe("3600");
  expect(f.field("Done within").value).toBe("3");
  expect(f.field("Required files").value).toBe("map.csv");
  await tick();
  const { idempotencyKey: _first, ...before } = f.quotes.at(-2)!;
  const { idempotencyKey: _second, ...again } = f.quotes.at(-1)!;
  expect(again).toEqual(before);
  await click(f.button("Add to list"));
  await click(f.button("Remove"));
  await f.leave();
  await f.render();
  expect(f.box.textContent).not.toContain("Build a map");
  expect(f.decisions).toEqual([]);
});

it("gives the next request's text the focus after Add to list, when the form is free again", async () => {
  const f = await setup();
  await f.fill("Build a map");
  // A browser gives a lock a moment later, and React draws in between.
  const request = navigator.locks.request.bind(navigator.locks) as (...args: unknown[]) => Promise<unknown>;
  const locks = { request: async (...args: unknown[]) => { await new Promise(done => setTimeout(done, 20)); return request(...args); } };
  vi.stubGlobal("navigator", { locks });
  const free: boolean[] = [];
  const focus = vi.spyOn(MiniElement.prototype, "focus").mockImplementation(function (this: MiniElement) {
    if (this.localName === "textarea") free.push(this.closest("[inert]") === null);
  });
  await click(f.button("Add to list"));
  await tick();
  expect(f.list().textContent).toContain("Build a map");
  expect(free).toEqual([true]);
  focus.mockRestore();
});

it("lists a deadline on the person's clock and keeps and sends the same second as before", async () => {
  const zone = process.env.TZ;
  try {
    for (const name of ["America/New_York", "Asia/Kolkata"]) {
      process.env.TZ = name;
      const f = await setup();
      await f.fill("Build a map " + name);
      const due = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 3 * day);
      const kept = due.toISOString().slice(0, 16);
      await enter(f.box.querySelector('[step="1"]')!, deadlineToLocal(kept));
      await tick();
      expect(f.quotes.at(-1)).toMatchObject({ deadline: due.getTime() / 1000 });
      await click(f.button("Add to list"));
      expect(f.list().textContent).toContain(`by ${whenWords(due.getTime())}`);
      expect(f.list().textContent).not.toContain("UTC");
      expect(disk.books.get(scope)?.posts?.rows.at(-1)?.fields.date).toBe(kept);
      await click(f.button("Remove"));
      await f.leave();
    }
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

it("keeps contests and unstaged or staged private files out of the list", async () => {
  const f = await setup();
  await f.fill("A contest", "2", false);
  await enter(f.field("Who is paid"), "2");
  expect(f.button("Add to list").hasAttribute("disabled")).toBe(true);
  expect(f.button("Add to list").getAttribute("aria-describedby")).toBeTruthy();
  expect(f.box.textContent).toMatch(/contest.*(list|one at a time|separately)/i);
  await enter(f.field("Who is paid"), "1");
  await tick();
  const picker = f.field("Add private files");
  Object.assign(picker, { files: [new File(["private bytes"], "secret.csv")] });
  await act(async () => { picker.dispatchEvent(new MiniEvent("change")); });
  expect(f.button("Add to list").hasAttribute("disabled")).toBe(true);
  expect(f.box.textContent).toMatch(/(attached|private) files.*(list|one at a time|separately)/i);
  await click(f.button("Add to list"));
  await click(f.button("Approve these files"));
  await act(async () => { await vi.waitFor(() => expect(f.call).toHaveBeenCalledWith("jobs.stageInputs", expect.anything())); });
  await tick();
  expect(f.quotes.at(-1)?.privateCommitment).toBe("only-on-device");
  expect(f.button("Add to list").hasAttribute("disabled")).toBe(true);
  expect(JSON.stringify(disk.books.get(scope))).not.toMatch(/secret|bytes|commitment/i);
  expect(f.decisions).toEqual([]);
});

it("keeps lists by wallet and network for 30 days through tab changes and restarts", async () => {
  const f = await setup();
  await f.add("First map");
  await f.render(scope, false);
  await f.render();
  expect(f.list().textContent).toContain("First map");
  await f.render("sandbox:elsewhere");
  expect(f.box.textContent).not.toContain("First map");
  await f.render("mainnet:buyer");
  expect(f.box.textContent).not.toContain("First map");
  await f.leave();
  vi.setSystemTime(Date.now() + 29 * day);
  await f.render();
  expect(f.list().textContent).toContain("First map");
  await f.add("Recent map");
  await f.leave();
  vi.setSystemTime(Date.now() + day);
  await f.render();
  expect(f.box.textContent).not.toContain("First map");
  expect(f.list().textContent).toContain("Recent map");
  expect(f.decisions).toEqual([]);
});

it("keeps an older dollar row editable without enabling a payment at an unavailable price", async () => {
  const f = await setup();
  await f.add("First", "1.00", false);
  await f.leave();
  delete disk.books.get(scope)!.posts!.rows[0]!.cost.usdCents;
  await f.render();
  expect(f.button("Cost unavailable").hasAttribute("disabled")).toBe(true);
  await click(f.button("Edit"));
  expect(f.brief().value).toBe("First");
  expect(f.decisions).toEqual([]);
});

it("adds dollar debits and stops for a higher dollar total even with unchanged SOL", async () => {
  const f = await setup();
  await f.add("First", "1.00", false);
  await f.add("Second", "2.00", false);
  const button = f.button("Post all 2");
  expect.soft(button.textContent).toBe("Post all 2 for $4.80 from your main balance");
  expect.soft(button.getAttribute("aria-label")).toBe(button.textContent + " (0.048 SOL)");
  f.wallet.change = q => { q.total!.usdCents! += 1; };
  await click(button);
  expect.soft(f.decisions).toEqual([]);
  expect(f.button("Post all 2").textContent).toContain("$4.82");
});

it("quotes all entries first, displays exact mixed totals and posts in order with durable IDs", async () => {
  const f = await setup();
  await f.add("First", "1.000001");
  await f.add("Second", "2.00", false);
  await f.add("Third", "3");
  expect(f.list().textContent).toContain("3 requests, 4.000001 USDC and 0.047 SOL in total. 0.024 SOL of it comes back later.");
  expect(f.list().querySelector('[role="status"]')).toBeTruthy();
  const hold = Promise.withResolvers<void>();
  f.wallet.beforeAnswer = async () => { await hold.promise; return undefined; };
  expect.soft(f.button("Post all 3").hasAttribute("data-market-exact-amount")).toBe(true);
  await click(f.button("Post all 3 for 4.000001 USDC + 0.047 SOL"));
  expect(f.quotes).toHaveLength(6);
  expect(new Set(f.quotes.map(q => q.idempotencyKey)).size).toBe(6);
  expect(f.call).toHaveBeenCalledWith("overview", { fresh: true });
  expect(f.decisions).toEqual(["purchase-4"]);
  expect(f.list().textContent).toContain("Posting");
  expect(f.list().textContent).toContain("Waiting");
  await act(async () => hold.resolve());
  expect(f.decisions).toEqual(["purchase-4", "purchase-5", "purchase-6"]);
  expect(f.committed).toEqual([true, true, true]);
  expect(f.list()).toBeNull();
  expect(f.posted()).toBe("3 requests are posted. See Jobs Close");
  expect(disk.books.get(scope)?.posts).toBeUndefined();
  await f.leave();
  await f.render();
  expect(f.posted()).toBeNull();
  expect(f.box.textContent).not.toContain("Post all");
  expect(f.decisions).toHaveLength(3);
});

it("needs another press for a one unit increase even if the whole list costs less", async () => {
  const f = await setup();
  await f.add("One");
  await f.add("Two");
  f.wallet.change = q => {
    const delta = q.request === "Two" ? 1n : -2n;
    for (const part of [q.deposits, q.total!, q.fees, q.networkFees!]) part.lamports = String(BigInt(part.lamports) + delta);
  };
  const old = f.button("Post all 2");
  await click(old);
  expect(f.decisions).toEqual([]);
  expect(f.quotes).toHaveLength(4);
  expect(f.list().textContent).toMatch(/price|cost/i);
  expect(f.list().textContent).toContain("0.009000001 SOL");
  await click(old);
  expect(f.decisions).toEqual([]);
  await click(f.button("Post all 2 for 2.00 USDC + 0.017999999 SOL"));
  expect(f.decisions).toHaveLength(2);
});

it("shows a higher quoted total even when the itemized costs have not changed", async () => {
  const f = await setup();
  await f.add("Updated price");
  f.wallet.change = q => { q.total = sol(9_050_001n); };
  await click(f.button("Post all 1"));
  expect(f.decisions).toEqual([]);
  await click(f.button("Post all 1 for 1.00 USDC + 0.009000001 SOL"));
  expect(f.decisions).toHaveLength(1);
});

it("stops if more SOL will pay the same dollar reward, even with a lower fee", async () => {
  const f = await setup();
  await f.add("Reward", "1.00", false);
  f.wallet.change = q => {
    q.price.lamports = "10000001";
    for (const part of [q.deposits, q.fees, q.networkFees!]) part.lamports = String(BigInt(part.lamports) - 1n);
  };
  await click(f.button("Post all 1"));
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).toContain("0.010000001 SOL");
  expect(f.list().textContent).toContain("$1.00");
  const button = f.button("Post all 1 for");
  expect.soft(button.textContent).toBe("Post all 1 for $1.90 from your main balance");
  expect.soft(button.getAttribute("title")).toBe(button.textContent + " (0.019 SOL)");
  expect.soft(button.getAttribute("aria-label")).toBe(button.getAttribute("title"));
  expect.soft(button.hasAttribute("data-market-exact-amount")).toBe(false);
  await click(button);
  expect(f.decisions).toHaveLength(1);
});

it.each(["SOL", "USDC", "frozen", "unknown", "offline", "busy", "switched"])("stops the entire list for a short or unusable balance (%s)", async fault => {
  const f = await setup();
  await f.add("First");
  await f.add("Second");
  if (fault === "SOL") f.balance.main.balance = sol(17_999_999n);
  if (fault === "USDC") f.balance.main.usdcBalance = usdc("1999999");
  if (fault === "frozen") f.balance.main.usdcFrozen = true;
  if (fault === "unknown") f.balance.main.balanceKnown = false;
  if (fault === "offline") f.balance.offline = true;
  if (fault === "busy") Object.assign(f.balance, { offline: true, rpcBusy: true });
  if (fault === "switched") f.balance.main.address = "new";
  await click(f.button("Post all 2"));
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).toMatch(/balance|wallet/i);
  if (fault === "busy") expect(f.list().textContent).toContain("The connection is busy.");
  if (fault === "SOL") expect(f.list().textContent).toContain("0.017999999 SOL");
  if (fault === "USDC") expect(f.list().textContent).toContain("1.999999 USDC");
});

it.each(["request", "criteria", "deadline", "review", "abilities", "payer", "units", "stale", "same ID", "old ID",
  "cancellation cost", "amount from wallet"])("rejects a replacement quote with changed %s", async fault => {
  const f = await setup();
  await f.add("One");
  await f.add("Two");
  f.wallet.change = q => {
    if (q.request !== "Two") return;
    if (fault === "request") q.request = "Different";
    if (fault === "criteria") q.acceptance = ["Another check"];
    if (fault === "deadline") q.terms!.deadline -= 86400;
    if (fault === "review") q.terms!.reviewWindowSecs++;
    if (fault === "abilities") q.terms!.eligibility!.requiredCapabilities = "2";
    if (fault === "payer") q.agentId = "different";
    if (fault === "units") q.price.units = "1000001";
    if (fault === "stale") q.expiresAt = Date.now();
    if (fault === "same ID") q.id = "purchase-3";
    if (fault === "old ID") q.id = "purchase-2";
    if (fault === "cancellation cost") q.cancellationRent = sol(1_000_000n);
    if (fault === "amount from wallet") q.fromMain = sol(0n);
  };
  await click(f.button("Post all 2"));
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).toContain("Not posted");
});

it("names an elapsed delivery deadline and lets the person edit the row", async () => {
  const f = await setup();
  await f.fill("Soon");
  await enter(f.box.querySelector('[step="1"]')!, new Date(Date.now() + day).toISOString().slice(0, 19));
  await tick();
  await click(f.button("Add to list"));
  vi.setSystemTime(Date.now() + day);
  await click(f.button("Post all 1"));
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).toMatch(/deadline has passed/i);
  await click(f.button("Edit"));
  expect(f.brief().value).toBe("Soon");
});

// A refused RPC read and the following reads during the wallet's pause all
// come back as NETWORK. The panel cannot tell a 429 from a held-back read.
it.each([[30, 15], [27, 14]])("waits at a busy quote in a list of %i and posts each request once", async (count, blocked) => {
  const f = await setup();
  f.balance.main.usdcBalance = usdc("40000000");
  for (let i = 1; i <= count; i++) await f.add("Request " + i);
  const start = f.quotes.length;
  let resume = 0;
  f.wallet.quoteError = p => {
    if (!resume && p.request === "Request " + blocked) resume = Date.now() + 15_000;
    return Date.now() < resume ? "NETWORK" : undefined;
  };
  await click(f.button("Post all " + count));
  await tick(14_999);
  expect(f.decisions).toEqual([]);
  expect(f.quotes).toHaveLength(start + blocked);
  expect(f.list().textContent).toMatch(/busy/i);
  await tick(1);
  expect(f.quotes).toHaveLength(start + count + 1);
  expect(f.quotes[start + blocked]).toEqual(f.quotes[start + blocked - 1]);
  expect(new Set(f.quotes.slice(start).map(q => q.idempotencyKey)).size).toBe(count);
  expect(f.decisions).toHaveLength(count);
  expect(f.funded.size).toBe(count);
  expect(f.committed.every(Boolean)).toBe(true);
});

it("stops at a persistent busy quote without checking later rows or retrying a payment", async () => {
  const f = await setup();
  for (const name of ["First", "Busy", "Later"]) await f.add(name);
  f.wallet.quoteError = p => p.request === "Busy" ? "BUSY" : undefined;
  await click(f.button("Post all 3"));
  await tick(15_000);
  expect(f.list().textContent).toContain("Retrying quote 2 of 3 in 30 seconds");
  await tick(30_000);
  expect(f.quotes.slice(3).map(p => p.request)).toEqual(["First", "Busy", "Busy", "Busy"]);
  expect(new Set(f.quotes.slice(4).map(p => p.idempotencyKey)).size).toBe(1);
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).toContain("could not get a quote for request 2");
  expect(f.list().textContent.match(/Not posted/g)).toHaveLength(1);
  expect(disk.books.get(scope)?.posts?.pending).toBeUndefined();
  f.wallet.quoteError = () => undefined;
  await click(f.button("Post all 3"));
  expect(f.decisions).toHaveLength(3);
  const repeated = f.quotes.filter(p => p.request === "Busy");
  expect(repeated.at(-1)!.idempotencyKey).not.toBe(repeated.at(-2)!.idempotencyKey);
});

it.each(["tab changed", "price rose", "quote expired", "computer slept"])("does not spend after a pause if the %s", async reason => {
  const f = await setup();
  await f.add("First");
  await f.add("Second");
  let paused = false;
  f.wallet.quoteError = p => {
    if (paused || p.request !== "Second") return;
    paused = true;
    return "NETWORK";
  };
  f.wallet.change = q => {
    if (reason === "price rose" && q.request === "Second") q.total = sol(9_050_001n);
    if (reason === "quote expired" && q.request === "First") q.expiresAt = Date.now() + 10_000;
  };
  await click(f.button("Post all 2"));
  if (reason === "computer slept") vi.setSystemTime(Date.now() + 60 * 60_000);
  if (reason === "tab changed") {
    await f.render(scope, false);
    await f.render();
  }
  await tick(15_000);
  expect(f.decisions).toEqual([]);
  expect(disk.books.get(scope)?.posts?.pending).toBeUndefined();
  if (reason === "tab changed" || reason === "computer slept") expect(f.quotes).toHaveLength(4);
  if (reason === "price rose") expect(f.list().textContent).toContain("The price changed");
  if (reason === "quote expired") expect(f.list().textContent).toMatch(/expired/i);
});

it("shares the pause budget across the first-record refresh without repeating the first decision", async () => {
  const f = await setup();
  for (const name of ["First", "Second", "Third"]) await f.add(name);
  f.wallet.change = q => {
    q.expiresAt = Date.now() + 30 * 60_000;
    if (!f.funded.size) q.firstRecordRent = sol(90_000n);
  };
  let first = 0;
  f.wallet.quoteError = p => {
    if (p.request === "First" && first++ < 2) return "NETWORK";
    if (f.funded.size && p.request === "Second") return "NETWORK";
  };
  await click(f.button("Post all 3"));
  await tick(45_000);
  expect(f.decisions).toEqual(["purchase-6"]);
  expect(f.list().textContent).toContain("Retrying quote 2 of 3");
  await tick(15_000);
  expect(f.decisions).toEqual(["purchase-6"]);
  expect(f.quotes.slice(8).map(p => p.request)).toEqual(["Second", "Second"]);
  expect(f.quotes[8]).toEqual(f.quotes[9]);
  expect(f.list().textContent).toContain("could not get a quote for request 2");
  expect(f.button("Post all 2").hasAttribute("disabled")).toBe(false);
});

it("shows a non-retryable quote failure and sends nothing", async () => {
  const f = await setup();
  await f.add("No quote");
  await f.add("Also waiting");
  f.call.mockResolvedValueOnce({ ok: false, error: { code: "NETWORK", message: "No connection", retryable: false } });
  await click(f.button("Post all 2"));
  expect(f.decisions).toEqual([]);
  expect(f.list().querySelector("li")!.textContent).toMatch(/could not get a quote/i);
  expect(f.quotes.at(-1)?.request).toBe("Also waiting");
});

const wordFailure = "Market couldn't check the wording. Nothing was spent. Try again in a moment.";

it("limits the no-spend message to the failed request after another was funded", async () => {
  const f = await setup();
  await f.add("A");
  await f.add("B");
  f.wallet.beforeAnswer = async id => id === "purchase-4" ? "words" : undefined;
  await click(f.button("Post all 2"));
  expect(f.funded.size).toBe(1);
  expect(f.posted()).toContain("1 request is posted.");
  expect(f.list().querySelector('[role="status"]')!.textContent).toContain("Nothing was spent on this request.");
});

it("keeps the word check explanation and the unposted request", async () => {
  const f = await setup();
  await f.add("A");
  await f.add("B");
  f.wallet.beforeAnswer = async () => "words";
  await click(f.button("Post all 2"));
  expect(f.funded.size).toBe(0);
  expect(f.list().textContent).toContain(wordFailure);
  f.wallet.beforeAnswer = async () => undefined;
  await click(f.button("Post all 2"));
  expect(f.funded.size).toBe(2);
});

it.each(["NETWORK", "unknown", "different", "unverified", "wrong amount", "NOT_ENOUGH_MONEY"])("stops at the second answer (%s) and never sends it again on its own", async fault => {
  const f = await setup();
  for (const name of ["A", "B", "C"]) await f.add(name);
  f.wallet.beforeAnswer = async id => id === "purchase-5" ? fault : undefined;
  await click(f.button("Post all 3"));
  expect(f.decisions).toEqual(["purchase-4", "purchase-5"]);
  expect(f.posted()).toBe("1 request is posted. See Jobs Close");
  expect(f.list().querySelectorAll("strong").map(title => title.textContent)).toEqual(["B", "C"]);
  expect(f.list().textContent).toMatch(/Not posted|not confirmed/i);
  expect(f.list().textContent).toContain("Waiting");
  await f.leave();
  await f.render();
  await tick();
  expect(f.decisions).toHaveLength(2);
  if (fault === "NOT_ENOUGH_MONEY") {
    expect(f.list().textContent).toMatch(/balance|money/i);
    await click(f.button("Post all 2"));
    expect(f.decisions).toHaveLength(4);
  } else {
    expect(JSON.stringify(disk.books.get(scope))).toContain("purchase-5");
    await click(f.button("Check result"));
    expect(f.call).toHaveBeenCalledWith("approvals.outcome", { approvalId: "purchase-5" });
    expect(f.decisions).toHaveLength(2);
    await click(f.button("Post all 1"));
    expect(f.decisions).toEqual(["purchase-4", "purchase-5", "purchase-7"]);
    expect(f.quotes.at(-1)?.request).toBe("C");
  }
});

it("checks each interrupted post once on restart and keeps the button for a missing answer", async () => {
  const fake = fakeWallet();
  const f = await setup(fake);
  await f.add("No reply");
  await f.add("Posted");
  f.wallet.change = q => Object.assign(q, { parallelPosts: 2 });
  f.wallet.beforeAnswer = async () => "unknown";
  await click(f.button("Post all 2"));
  await f.leave();
  f.funded.delete("purchase-3");
  f.call.mockClear();
  vi.resetModules();
  const again = await setup(fake);
  await tick();
  await again.leave();
  await again.render();
  await tick();
  expect(f.call.mock.calls).toEqual([
    ["approvals.outcome", { approvalId: "purchase-3" }],
    ["approvals.outcome", { approvalId: "purchase-4" }],
  ]);
  expect(again.list().querySelectorAll("strong").map(title => title.textContent)).toEqual(["No reply"]);
  expect(again.button("Check result").hasAttribute("disabled")).toBe(false);
  expect(again.box.textContent).not.toContain("Post all");
  f.funded.add("purchase-3");
  await click(again.button("Check result"));
  expect(disk.books.get(scope)?.posts).toBeUndefined();
  expect(f.decisions).toEqual(["purchase-3", "purchase-4"]);
});

it("reopens during the second post with only its saved ID and never continues the old press", async () => {
  const f = await setup();
  for (const name of ["A", "B", "C"]) await f.add(name);
  const wait = Promise.withResolvers<void>();
  f.wallet.beforeAnswer = async id => {
    if (id === "purchase-5") await wait.promise;
    return undefined;
  };
  await click(f.button("Post all 3"));
  expect(f.decisions).toHaveLength(2);
  const saved = structuredClone(disk.books.get(scope)!);
  expect(JSON.stringify(saved)).toContain("purchase-5");
  await f.leave();
  await act(async () => wait.resolve());
  expect(f.decisions).toHaveLength(2);
  // A process exit would have lost even the final database write.
  disk.books.set(scope, saved);
  const again = await f.view();
  await tick();
  expect(f.quotes).toHaveLength(6);
  expect(f.decisions).toHaveLength(2);
  expect(again.list().textContent).toContain("Waiting");
  await click(again.button("Check result"));
  expect(f.decisions).toHaveLength(2);
  await click(again.button("Post all 1"));
  expect(f.decisions).toEqual(["purchase-4", "purchase-5", "purchase-7"]);
});

it("does not reissue an unconfirmed purchase when the wallet still shows it as pending", async () => {
  const f = await setup();
  await f.add("No reply");
  f.wallet.beforeAnswer = async () => "NETWORK";
  await click(f.button("Post all 1"));
  f.funded.clear();
  await click(f.button("Check result"));
  expect(f.list().textContent).toMatch(/not confirmed/i);
  expect(f.box.textContent).not.toContain("Post all");
  expect(f.button("Edit").hasAttribute("disabled")).toBe(true);
  expect(f.button("Remove").hasAttribute("disabled")).toBe(true);
  expect(f.decisions).toHaveLength(1);
});

it("keeps a conflicting answer blocked, then accepts a matching refusal without retrying", async () => {
  const f = await setup();
  await f.add("Check first");
  f.wallet.beforeAnswer = async () => "NETWORK";
  await click(f.button("Post all 1"));
  const id = "purchase-2";
  const job = { id: "job-" + id, role: "buying", kind: "request", agentId: "", request: "Check first", price: usdc("1000000") };
  for (const result of [
    { status: "declined", job: { ...job, status: "waiting", publicationVerified: true } },
    { status: "expired", job: { ...job, status: "needs_approval" }, approval: { id, jobId: "other" } },
  ]) {
    f.call.mockResolvedValueOnce({ ok: true, result });
    await click(f.button("Check result"));
    expect(disk.books.get(scope)?.posts?.pending?.id).toBe(id);
  }
  f.call.mockResolvedValueOnce({ ok: true, result: { status: "declined", job: { ...job, status: "declined" } } });
  await click(f.button("Check result"));
  expect(f.list().textContent).toContain("Not posted");
  expect(f.button("Post all 1")).toBeDefined();
  expect(f.decisions).toEqual([id]);
});

it("lets only one of two windows start, even before the first quote returns", async () => {
  const f = await setup();
  await f.add("Once");
  const other = await f.view();
  const wait = Promise.withResolvers<void>();
  f.wallet.beforeQuote = () => wait.promise;
  await click(f.button("Post all 1"));
  await click(other.button("Post all 1"));
  const count = f.quotes.length;
  await act(async () => wait.resolve());
  expect(count).toBe(2);
  expect(f.decisions).toEqual(["purchase-2"]);
  expect(other.list().textContent).toMatch(/window/i);
});

it("updates both windows and blocks a result check while the other window is posting", async () => {
  const channels = new Set<TestChannel>();
  class TestChannel {
    onmessage?: () => void;
    constructor(readonly name: string) { channels.add(this); }
    close() { channels.delete(this); }
    postMessage() {
      for (const channel of channels) {
        if (channel !== this && channel.name === this.name) queueMicrotask(() => channel.onmessage?.());
      }
    }
  }
  vi.stubGlobal("BroadcastChannel", TestChannel);
  const f = await setup();
  Object.assign(f.dom.window, { BroadcastChannel: TestChannel });
  await f.leave();
  await f.render();
  const other = await f.view();
  await f.add("Synchronize");
  expect(other.list().textContent).toContain("Synchronize");
  const wait = Promise.withResolvers<void>();
  f.wallet.beforeAnswer = async () => { await wait.promise; return undefined; };
  await click(other.button("Post all 1"));
  await click(f.button("Check result"));
  expect(f.call.mock.calls.filter(([name]) => name === "approvals.outcome")).toHaveLength(0);
  expect(f.list().textContent).toContain("Another window");
  await act(async () => wait.resolve());
  expect(f.decisions).toEqual(["purchase-2"]);
  expect(other.posted()).toBe("1 request is posted. See Jobs Close");
  expect(f.box.textContent).not.toContain("Another window");
  for (const window of [f, other]) {
    expect(window.list()).toBeNull();
    expect(window.box.textContent).not.toContain("Synchronize");
  }
});

it("catches an edit to the settings during a slow quote, even with the same title and amount", async () => {
  const f = await setup();
  await f.add("Same");
  const other = await f.view();
  const wait = Promise.withResolvers<void>();
  f.wallet.beforeQuote = () => wait.promise;
  await click(f.button("Post all 1"));
  f.wallet.beforeQuote = async () => {};
  await click(other.button("Edit"));
  await enter(other.field("Done within"), "14");
  await tick();
  await click(other.button("Add to list"));
  await act(async () => wait.resolve());
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).toContain("14 days");
  expect(f.list().textContent).toContain("another window");
});

it.each(["Edit", "Remove"])("refuses an old view after %s in another window even without a notification", async operation => {
  const f = await setup();
  await f.add("One");
  await f.add("Two");
  const other = await f.view();
  await click(other.button(operation, 1));
  if (operation === "Edit") {
    await enter(other.brief(), "New text");
    await tick();
    await click(other.button("Add to list"));
  }
  await click(f.button("Post all 2"));
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).not.toContain("Two");
});

it("rechecks the remaining rows after an answer arrives", async () => {
  const f = await setup();
  await f.add("First");
  await f.add("Second");
  const wait = Promise.withResolvers<void>();
  f.wallet.beforeAnswer = async () => { await wait.promise; return undefined; };
  await click(f.button("Post all 2"));
  const other = await f.view();
  await click(other.button("Remove", 1));
  await act(async () => wait.resolve());
  expect(f.decisions).toEqual(["purchase-3"]);
  expect(f.box.textContent).not.toContain("Second");
});

it("does not clear the form or send on a failed commit", async () => {
  const f = await setup();
  await f.fill("Save this");
  disk.failCommit = true;
  await click(f.button("Add to list"));
  expect(f.brief().value).toBe("Save this");
  expect(f.box.textContent).toMatch(/could not save/i);
  disk.failCommit = false;
  await f.leave();
  await f.render();
  await tick();
  await click(f.button("Add to list"));
  f.wallet.beforeQuote = async () => { disk.failCommit = true; };
  await click(f.button("Post all 1"));
  expect(f.decisions).toEqual([]);
  disk.failCommit = false;
  await f.leave();
  await f.render();
  expect(f.list().textContent).toContain("Save this");
});

it("keeps the ID if the database fails just after a successful decision", async () => {
  const f = await setup();
  await f.add("Once");
  f.wallet.beforeAnswer = async () => { disk.failCommit = true; return undefined; };
  await click(f.button("Post all 1"));
  expect(f.decisions).toEqual(["purchase-2"]);
  disk.failCommit = false;
  await f.leave();
  await f.render();
  await click(f.button("Check result"));
  expect(f.posted()).toBe("1 request is posted. See Jobs Close");
  expect(f.list()).toBeNull();
  expect(f.decisions).toHaveLength(1);
});

it("shows a blocked database and never falls back to a volatile list", async () => {
  const storage = globalThis.indexedDB;
  vi.stubGlobal("indexedDB", { open() {
    const req = { onblocked: null as null | (() => void) };
    queueMicrotask(() => req.onblocked?.());
    return req;
  } });
  const f = await setup();
  await f.start();
  expect(f.box.textContent).toMatch(/could not (read|save)|blocked/i);
  expect(f.button("Add to list").hasAttribute("disabled")).toBe(true);
  vi.stubGlobal("indexedDB", storage);
  await click(f.button("Try again"));
  await f.add("Works after storage recovers");
  expect(f.decisions).toEqual([]);
});

it("expires public text but keeps an unclear purchase blocked until a matching outcome", async () => {
  const f = await setup();
  await f.add("Text to forget");
  f.wallet.beforeAnswer = async () => "NETWORK";
  await click(f.button("Post all 1"));
  await f.leave();
  vi.setSystemTime(Date.now() + 30 * day);
  await f.render();
  expect(JSON.stringify(disk.books.get(scope))).not.toContain("Text to forget");
  expect(f.list().textContent).toMatch(/not confirmed/i);
  await f.fill("Another");
  expect(f.button("Post for").hasAttribute("disabled")).toBe(true);
  f.call.mockResolvedValueOnce({ ok: false, error: { code: "NOT_FOUND", message: "No result" } });
  await click(f.button("Check result"));
  expect(disk.books.get(scope)?.posts?.pending?.id).toBe("purchase-2");
  f.call.mockResolvedValueOnce({ ok: true, result: { status: "declined", job: { id: "different" } } });
  await click(f.button("Check result"));
  expect(disk.books.get(scope)?.posts?.pending?.id).toBe("purchase-2");
  await click(f.button("Check result"));
  expect(disk.books.get(scope)?.posts?.pending).toBeUndefined();
  expect(f.decisions).toHaveLength(1);
});

it("checks expiry again after the durable write", async () => {
  const f = await setup();
  await f.add("Expiring");
  f.wallet.beforeQuote = async () => {
    disk.beforeCommit = () => {
      vi.setSystemTime(Date.now() + 60_000);
      disk.beforeCommit = undefined;
    };
  };
  await click(f.button("Post all 1"));
  expect(f.decisions).toHaveLength(0);
  expect(f.list().textContent).toMatch(/expired/i);
  expect(disk.books.get(scope)?.posts?.pending).toBeUndefined();
});

it("never loses a second window's open draft when moving a row back to the form", async () => {
  const f = await setup();
  await f.add("Ready");
  const b = await f.view();
  await f.fill("Other work");
  await click(b.button("Edit"));
  expect(b.list().textContent).toContain("Ready");
  expect(disk.books.get(scope)?.drafts.post?.fields.request).toBe("Other work");
  expect(f.decisions).toHaveLength(0);
});

it("posts seven only once on a double press and allows a lower fee", async () => {
  const f = await setup();
  for (let i = 1; i <= 7; i++) await f.add("Item " + i);
  f.wallet.change = q => {
    for (const part of [q.deposits, q.total!, q.fees, q.networkFees!]) part.lamports = String(BigInt(part.lamports) - 1n);
  };
  const button = f.button("Post all 7");
  await act(async () => {
    button.dispatchEvent(new MiniEvent("click"));
    button.dispatchEvent(new MiniEvent("click"));
  });
  expect(f.decisions).toHaveLength(7);
  expect(f.quotes).toHaveLength(14);
  expect(new Set(f.decisions).size).toBe(7);
  expect(f.committed.every(Boolean)).toBe(true);
});

it("waits for publication with the app's practice wallet and only reads the result", async () => {
  const f = await setup();
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const { marketCall } = await import("../src/renderer/src/market.js");
  const wallet = createMockMarket();
  const call = vi.fn(wallet.marketCall);
  f.dom.window.agenc = { ...wallet, timeline: false, marketCall: call };
  const { main, network } = await marketCall("overview", {});
  await f.render(network + ":" + main.address);
  await f.add("Public note", "2.00", false);
  await f.add("Public map", "1.50", false);
  await click(f.button("Post all 2"));
  expect(f.list().textContent).toMatch(/not confirmed/i);
  await tick(550);
  await click(f.button("Check result"));
  expect(f.posted()).toBe("1 request is posted. See Jobs Close");
  expect(f.button("Post all 1").hasAttribute("disabled")).toBe(false);
  expect(call.mock.calls.filter(([name]) => name === "approvals.decide")).toHaveLength(1);
});

it("stops a press when the tab changes before dispatch, even if the person returns", async () => {
  const f = await setup();
  await f.add("Check first");
  const wait = Promise.withResolvers<void>();
  f.wallet.beforeQuote = () => wait.promise;
  await click(f.button("Post all 1"));
  await f.render(scope, false);
  await f.render();
  await act(async () => wait.resolve());
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).toContain("Check first");
});

it("does not start if a later quote expires during the first commit", async () => {
  const f = await setup();
  await f.add("First");
  await f.add("Second");
  f.wallet.change = q => {
    if (q.request !== "Second") return;
    q.expiresAt = Date.now() + 100;
    disk.beforeCommit = () => {
      vi.setSystemTime(Date.now() + 101);
      disk.beforeCommit = undefined;
    };
  };
  await click(f.button("Post all 2"));
  expect(f.decisions).toEqual([]);
  expect(f.list().textContent).toMatch(/expired/i);
});

it("says before posting what only the first request pays, and no more after it", async () => {
  const f = await setup();
  const cheaper = Promise.withResolvers<void>();
  f.wallet.change = q => {
    if (!f.funded.size) { q.firstRecordRent = sol(90_000n); return; }
    for (const part of [q.deposits, q.total!, q.fees, q.retainedRent]) part!.lamports = String(BigInt(part!.lamports) - 90_000n);
  };
  await f.add("First");
  expect(f.list().textContent).toContain("The total includes 0.00009 SOL for your marketplace record. You pay it the first time only.");
  await f.add("Second", "2.00", false);
  await f.add("Third");
  const told = "Each total includes 0.00009 SOL for your marketplace record. Only the first request pays it.";
  expect(f.list().textContent).toContain(told);
  f.wallet.beforeAnswer = async id => { if (id !== "purchase-4") await cheaper.promise; return undefined; };
  await click(f.button("Post all 3"));
  // The first one is posted, and the prices of the others were asked for once more.
  expect(f.decisions).toHaveLength(2);
  expect(f.list().textContent).not.toContain("marketplace record");
  await act(async () => cheaper.resolve());
  expect(f.posted()).toBe("3 requests are posted. See Jobs Close");
});

it("stops on an expired quote part way through and leaves the rest ready", async () => {
  const f = await setup();
  for (const name of ["First", "Second", "Third"]) await f.add(name);
  f.wallet.beforeAnswer = async () => {
    vi.setSystemTime(Date.now() + 61_000);
    return undefined;
  };
  await click(f.button("Post all 3"));
  expect(f.decisions).toHaveLength(1);
  expect(f.list().textContent).toMatch(/Not posted.*expired/i);
  expect(f.button("Post all 2")).toBeDefined();
});

it.each(["lower", "higher", "wrong request"])("checks the next price after paying for the first posting record (%s)", async next => {
  const f = await setup();
  f.wallet.change = q => {
    if (!f.funded.size) q.firstRecordRent = sol(90_000n);
    else {
      const delta = next === "higher" ? 1n : -90_000n;
      for (const part of [q.deposits, q.total!, q.fees, q.retainedRent]) part!.lamports = String(BigInt(part!.lamports) + delta);
      if (next === "wrong request") q.request = "Different work";
    }
  };
  await f.add("First job");
  await f.add("Second job", "2.00", false);
  const last = Promise.withResolvers<void>();
  f.wallet.beforeAnswer = async id => { if (id === "purchase-5") await last.promise; return undefined; };
  await click(f.button("Post all 2"));
  expect(f.decisions).toEqual(next === "lower" ? ["purchase-3", "purchase-5"] : ["purchase-3"]);
  expect(f.posted()).toMatch(/^1 request is posted\./);
  if (next === "lower") {
    expect(f.list().textContent).toContain("0.02891 SOL");
    await act(async () => last.resolve());
    expect(f.posted()).toBe("2 requests are posted. See Jobs Close");
    expect(f.list()).toBeNull();
  } else {
    expect(f.list().textContent).toMatch(next === "higher" ? /price changed/i : /does not match/i);
    expect(f.button("Post all 1")).toBeDefined();
  }
});

it("names the main balance beside the exact mixed list debit", async () => {
  const f = await setup();
  await f.add("First job");
  await f.add("Second job", "2.00", false);
  expect(f.button("Post all 2").textContent).toContain("1.00 USDC + 0.038 SOL from your main balance");
});

it.each(["offline", "rpcBusy"] as const)("keeps a pending list purchase locally when %s", async state => {
  const f = await setup();
  await f.add("Check separately");
  await f.add("Next request");
  f.wallet.beforeAnswer = async () => "NETWORK";
  await click(f.button("Post all 2"));
  f.balance[state] = true;
  await f.render();
  f.call.mockClear();
  expect(f.button("Check result").hasAttribute("disabled")).toBe(true);
  expect(f.button("Check later").hasAttribute("disabled")).toBe(false);
  await click(f.button("Check later"));
  expect(disk.books.get(scope)?.checks).toMatchObject([{ id: "purchase-3", slot: "post" }]);
  expect(f.button("Post all 1").hasAttribute("disabled")).toBe(true);
  expect(f.call).not.toHaveBeenCalled();
  expect(f.decisions).toEqual(["purchase-3"]);
});

it.each(["pending", "missing", "failed"])("keeps a %s purchase for checking without blocking the next item", async state => {
  const f = await setup();
  await f.add("Check this separately");
  await f.add("Fresh work");
  f.wallet.beforeAnswer = async () => "NETWORK";
  await click(f.button("Post all 2"));
  f.funded.clear();
  await f.leave();
  await f.render();
  if (state === "missing") f.call.mockResolvedValueOnce({ ok: false, error: { code: "NOT_FOUND", message: "No quote" } });
  if (state === "failed") f.call.mockResolvedValueOnce({ ok: true, result: { status: "approved",
    job: { id: "job-purchase-3", kind: "request", role: "buying", agentId: "", price: usdc("1000000"),
      request: "Check this separately", status: "failed" } } });
  await click(f.button("Check result"));
  if (state === "failed") expect(f.list().textContent).toMatch(/fail/i);
  const later = f.button("Check later");
  disk.failCommit = true;
  await click(later);
  expect(disk.books.get(scope)?.posts?.pending?.id).toBe("purchase-3");
  disk.failCommit = false;
  await click(f.button("Check later"));
  await f.leave();
  await f.render();
  expect(f.decisions).toEqual(["purchase-3"]);
  expect(f.box.textContent).toContain("Check this separately");
  expect(f.list().textContent).not.toContain("Check this separately");
  expect(f.box.textContent).toMatch(/unconfirmed/i);
  f.wallet.beforeAnswer = async () => undefined;
  await click(f.button("Post all 1"));
  expect(f.decisions).toEqual(["purchase-3", "purchase-5"]);
  expect(f.quotes.at(-1)?.request).toBe("Fresh work");
  f.funded.add("purchase-3");
  await click(f.button("Check result"));
  await click(f.button("View job"));
  expect(JSON.stringify(disk.books.get(scope))).not.toContain("purchase-3");
  expect(f.decisions).toHaveLength(2);
});

it("keeps an older wallet's pending approval out of the next press after a SOL shortfall", async () => {
  const f = await setup();
  await f.add("Only once");
  f.wallet.beforeAnswer = async () => "NOT_ENOUGH_MONEY";
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => method === "jobs.get"
    ? { ok: true, result: { job: { id: params.jobId, status: "needs_approval" } } } : send(method, params));
  await click(f.button("Post all 1"));
  expect(f.list().textContent).toContain("Check Notifications");
  expect(f.list().textContent).not.toContain("Post all");
  expect(disk.books.get(scope)?.posts?.pending?.id).toBe("purchase-2");
  f.funded.add("purchase-2");
  await click(f.button("Check result"));
  expect(f.posted()).toBe("1 request is posted. See Jobs Close");
  expect(f.list()).toBeNull();
  expect(f.decisions).toHaveLength(1);
});

it("keeps a quoted USDC post editable during a pause and quotes the edited draft on recovery", async () => {
  const f = await setup();
  await f.fill("A short brief", "1.25");
  expect(f.button("Post for").hasAttribute("disabled")).toBe(false);
  Object.assign(f.balance, { offline: true, rpcBusy: true, usdcEnabled: false });
  await f.render();
  expect(f.field("Currency").value).toBe("USDC");
  expect(f.field("Reward in USDC").value).toBe("1.25");
  expect(f.brief().value).toBe("A short brief");
  expect(f.box.textContent).toContain("The connection is busy.");
  expect(f.box.textContent).not.toContain("Switch to SOL");
  await enter(f.brief(), "A longer brief");
  await tick();
  expect(f.quotes).toHaveLength(1);
  expect(f.box.querySelector(".market-purchase-decision")!.hasAttribute("disabled")).toBe(true);
  Object.assign(f.balance, { offline: false, rpcBusy: false, usdcEnabled: true });
  await f.render();
  await tick();
  expect(f.quotes).toHaveLength(2);
  expect(f.quotes[1]).toMatchObject({ request: "A longer brief", reward: { units: "1250000" } });
  expect(f.button("Post for").hasAttribute("disabled")).toBe(false);
  expect(f.decisions).toEqual([]);
});

it("explains an unavailable saved currency and clears the amount when choosing SOL", async () => {
  const f = await setup();
  await f.fill("A saved USDC brief", "1.25");
  expect.soft(f.button("Post for").hasAttribute("data-market-exact-amount")).toBe(true);
  expect.soft(f.button("Post for").textContent).toContain("1.25 USDC + 0.009 SOL from your main balance");
  await f.leave();
  f.wallet.balance.usdcEnabled = false;
  await f.render();
  await tick();
  expect(f.brief().value).toBe("A saved USDC brief");
  expect(f.field("Reward in USDC").value).toBe("1.25");
  expect.soft(f.box.textContent).toMatch(/USDC is unavailable.*SOL/);
  await enter(f.field("Currency"), "SOL");
  expect(f.box.querySelector(".market-dollar")!.querySelector("input")!.value).toBe("");
  expect(f.decisions).toEqual([]);
});

it("keeps a refreshed approval out of the list even when the previous ID is expired", async () => {
  const f = await setup();
  await f.add("No second quote");
  f.wallet.beforeAnswer = async () => "NETWORK";
  await click(f.button("Post all 1"));
  const id = "purchase-2";
  const job = { id: "job-" + id, role: "buying", kind: "request", agentId: "", status: "needs_approval",
    request: "No second quote", price: usdc("1000000") };
  f.call.mockResolvedValueOnce({ ok: true, result: { status: "expired", job, approval: { id, jobId: job.id } } });
  await click(f.button("Check result"));
  expect(disk.books.get(scope)?.posts?.pending?.id).toBe(id);
  expect(f.list().textContent).not.toContain("Post all");
  expect(f.list().textContent).toContain("Check Notifications");
  f.call.mockResolvedValueOnce({ ok: true, result: { status: "expired", approval: { id, jobId: job.id },
    job: { ...job, status: "waiting", publicationVerified: true } } });
  await click(f.button("Check result"));
  expect(f.posted()).toBe("1 request is posted. See Jobs Close");
  expect(f.box.textContent).toContain("Posted on a new quote. Check Jobs for the amount.");
  expect(f.box.textContent).not.toContain("Post all");
  expect(disk.books.get(scope)?.posts?.pending).toBeUndefined();
  expect(f.decisions).toEqual([id]);
});

it("holds an individual post if the quoted main debit names a different payer", async () => {
  const f = await setup();
  f.wallet.change = q => { q.fromMain = sol(0n); };
  await f.fill("A short essay", "2.50", false);
  await click(f.button("Post"));
  expect(f.decisions).toEqual([]);
  expect(f.box.textContent).toMatch(/payer|buyer|main balance/i);
});

// About 30 rows that all said "Posted" stood above the services, with Edit and Remove greyed out (0.1.39). A posted request
// belongs in Jobs.
describe("requests that are posted", () => {
  /** A saved list as 0.1.39 left it: `states` in their order, "posted", "waiting" or "held" (the unconfirmed one). */
  function saved(states: readonly ("posted" | "waiting" | "held")[]) {
    const rows = states.map((state, index) => ({ revision: "row-" + index, at: Date.now(), fields: { request: "Job " + index, criteria: "", date: "", reviewText: "1", reviewUnit: "86400",
      reward: "1.00", usdc: true, days: "7", slots: "1", reputation: "0", mask: "1", fileNames: "" },
      cost: { sol: "9050000", usdc: "1000000", reward: "1000000", back: "8000000" }, last: { id: "quote-" + index, jobId: "job-quote-" + index }, ...(state === "posted" && { posted: true as const }) }));
    const held = states.indexOf("held");
    const posts = { rows, ...(held >= 0 && { pending: { id: "quote-" + held, jobId: "job-quote-" + held, revision: "row-" + held } }) };
    disk.books.set(scope, { drafts: {}, pending: null, posts });
    return posts;
  }
  /** Hire opened for the first time with this list. */
  async function open(states: Parameters<typeof saved>[0]) {
    const f = await setup();
    await f.leave();
    const posts = saved(states);
    f.call.mockClear();
    await f.render();
    return { ...f, posts, stored: () => disk.books.get(scope)?.posts };
  }
  const titles = (f: Awaited<ReturnType<typeof open>>) => f.list()?.querySelectorAll("strong").map(title => title.textContent);

  it("leave the list, however many there are, and one line says so until it is closed", async () => {
    const f = await open(Array(30).fill("posted"));
    expect(f.posted()).toBe("30 requests are posted. See Jobs Close");
    expect(f.list()).toBeNull();
    expect(f.box.querySelector(".market-post")).toBeNull(); // The form does not open for a list with nothing left to post.
    expect(f.stored()).toBeUndefined();
    await click(f.button("See Jobs"));
    expect(f.jobs).toHaveBeenCalledOnce();
    await click(f.button("Close"));
    expect(f.posted()).toBeNull();
    expect(f.call.mock.calls.filter(([method]) => method !== "overview")).toEqual([]);
  });

  it("are named until Hire is opened again", async () => {
    const f = await open(["posted"]);
    expect(f.posted()).toBe("1 request is posted. See Jobs Close");
    await f.render(scope, false);
    await f.render();
    expect(f.posted()).toBeNull();
  });

  it("leave every other row as it was, in its place", async () => {
    const f = await open(["posted", "waiting", "posted", "waiting"]);
    expect(f.posted()).toBe("2 requests are posted. See Jobs Close");
    expect(titles(f)).toEqual(["Job 1", "Job 3"]);
    expect(f.stored()?.rows).toEqual([f.posts.rows[1], f.posts.rows[3]]);
    expect(f.button("Post all 2 for 2.00 USDC + 0.0181 SOL from your main balance")).toBeDefined();
    await click(f.button("Edit", 1));
    expect(f.brief().value).toBe("Job 3");
    expect(titles(f)).toEqual(["Job 1"]);
    expect(f.decisions).toEqual([]);
  });

  it("leave the unconfirmed one where it is, and it is asked about with the same key only", async () => {
    const f = await open(["posted", "held", "posted", "waiting"]);
    expect(f.posted()).toBe("2 requests are posted. See Jobs Close");
    expect(titles(f)).toEqual(["Job 1", "Job 3"]);
    expect(f.stored()).toEqual({ rows: [f.posts.rows[1], f.posts.rows[3]], pending: f.posts.pending });
    expect(f.list().textContent).toContain("Posting not confirmed.");
    expect(f.box.textContent).not.toContain("Post all");
    await click(f.button("Check result")); // No answer yet: it stays.
    expect(f.call.mock.calls.filter(([method]) => method.startsWith("approvals."))).toEqual([["approvals.outcome", { approvalId: "quote-1" }]]);
    expect(f.stored()?.pending).toEqual(f.posts.pending);
    f.call.mockResolvedValueOnce({ ok: true, result: { status: "approved", job: { id: "job-quote-1", role: "buying", kind: "request", agentId: "", request: "Job 1",
      price: usdc("1000000"), status: "working" } } });
    await click(f.button("Check result"));
    expect(f.posted()).toBe("3 requests are posted. See Jobs Close");
    expect(titles(f)).toEqual(["Job 3"]);
    expect(f.decisions).toEqual([]);
    expect(f.quotes).toEqual([]);
  });

  it("stay in the store with every other row while nothing can be saved", async () => {
    await setup();
    const posts = saved(["posted", "waiting"]);
    const { takePosted } = await import("../src/renderer/src/components/market/postList.js");
    disk.failCommit = true;
    await expect(takePosted(scope)).rejects.toThrow("Market could not save the list.");
    expect(disk.books.get(scope)?.posts).toEqual(posts);
    disk.failCommit = false;
    expect(await takePosted(scope)).toEqual({ list: { rows: [posts.rows[1]] }, posted: 1 });
  });

  it("wait in the list while another window posts it", async () => {
    const f = await setup();
    await f.leave();
    const posts = saved(["posted", "waiting"]), done = Promise.withResolvers<void>();
    const other = navigator.locks.request("market.post:" + scope, () => done.promise);
    await f.render();
    expect(f.posted()).toMatch(/^1 request is posted\./);
    expect(disk.books.get(scope)?.posts).toEqual(posts);
    done.resolve();
    await other;
  });

  it("are named on return when Hire was left in the middle of the list", async () => {
    const f = await setup();
    for (const name of ["A", "B"]) await f.add(name);
    const answer = Promise.withResolvers<void>();
    f.wallet.beforeAnswer = async () => { await answer.promise; return undefined; };
    await click(f.button("Post all 2"));
    await f.render(scope, false);
    await act(async () => answer.resolve());
    await f.render();
    expect(f.posted()).toBe("1 request is posted. See Jobs Close");
    expect(f.list().querySelectorAll("strong").map(title => title.textContent)).toEqual(["B"]);
    expect(f.decisions).toHaveLength(1);
  });
});

it("links a bad reward to its hint, names the review unit and keeps a result across the form reset", async () => {
  const f = await setup();
  await f.fill("First", "-1", false);
  const input = f.box.querySelector(".market-dollar")!.querySelector("input")!;
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(f.box.querySelector('[id="' + input.getAttribute("aria-describedby") + '"]')!.textContent).toContain("positive reward");
  expect(f.box.querySelector('[id="market-review-window"]')!.getAttribute("aria-label")).toContain("days");
  const line = f.box.querySelector('.market-sr[role="status"]')!;
  await enter(input, "1");
  await tick();
  expect(input.hasAttribute("aria-invalid")).toBe(false);
  await click(f.button("Add to list"));
  expect(f.box.contains(line)).toBe(true);
  expect(line.textContent).toContain("Request added.");
  await click(f.button("Remove"));
  expect(line.textContent).toContain("Request removed");
});

it("leaves a replacement price on the list heading and never presses it again", async () => {
  const f = await setup();
  await f.add("First", "1.00", false);
  f.wallet.change = q => { q.total!.usdCents! += 1; };
  const pay = f.button("Post all");
  pay.focus();
  await click(pay);
  expect(f.decisions).toEqual([]);
  expect(f.dom.document.activeElement === f.list().querySelector("h3")).toBe(true);
  expect(f.button("Post all") !== pay).toBe(true);
});

it("never takes focus from the search while Add to list finishes", async () => {
  const f = await setup();
  await f.fill("Build a map");
  const first = f.brief();
  const search = f.field("Search what is on offer");
  await act(async () => {
    f.button("Add to list").dispatchEvent(new MiniEvent("click"));
    search.focus();
  });
  await tick();
  expect(f.brief() !== first).toBe(true);
  expect(f.list().textContent).toContain("Build a map");
  expect(f.dom.document.activeElement === search).toBe(true);
});

it("saves all IDs before sending two at once and checks each lost answer separately", async () => {
  const f = await setup();
  await f.add("First");
  await f.add("Second");
  await f.add("Third");
  f.wallet.change = q => { Object.assign(q, { parallelPosts: 2 }); };
  const hold = Promise.withResolvers<void>();
  f.wallet.beforeAnswer = async () => { await hold.promise; return "unknown"; };
  await click(f.button("Post all 3"));
  expect.soft(f.decisions).toEqual(["purchase-4", "purchase-5"]);
  expect.soft(f.committed).toEqual([true, true]);
  // Both are on their way. Nothing is in doubt before an answer is missing.
  expect.soft(f.list().textContent!.split("Posting").length - 1).toBeGreaterThanOrEqual(3);
  expect.soft(f.list().textContent).not.toContain("not confirmed");
  await act(async () => hold.resolve());
  expect.soft(f.list().textContent).toContain("Posting not confirmed.");
  const pending = () => disk.books.get(scope)?.posts?.pending;
  expect.soft(pending()?.more?.[0]?.id).toBe("purchase-5");
  await click(f.button("Check result"));
  expect.soft(pending()?.id).toBe("purchase-5");
  await click(f.button("Check result"));
  expect(pending()).toBeUndefined();
  expect(f.decisions).toHaveLength(2);
});

it("keeps every parallel post out of the editable rows of 0.1.45 before the first call", async () => {
  const f = await setup();
  for (const name of ["First", "Second", "Third", "Later"]) await f.add(name);
  f.wallet.change = q => { Object.assign(q, { parallelPosts: 3 }); };
  let first: ReturnType<typeof disk.books.get>;
  f.wallet.beforeAnswer = async () => {
    first ??= structuredClone(disk.books.get(scope));
    return "unknown";
  };
  await click(f.button("Post all 4"));
  expect(f.decisions).toEqual(["purchase-5", "purchase-6", "purchase-7"]);
  expect(first?.posts?.pending?.id).toBe("purchase-5");
  expect(first?.posts?.rows.map(row => row.fields.request)).toEqual(["First", "Later"]);
  expect(first?.checks).toMatchObject([
    { id: "purchase-6", jobId: "job-purchase-6", slot: "post", draft: { fields: { request: "Second" } } },
    { id: "purchase-7", jobId: "job-purchase-7", slot: "post", draft: { fields: { request: "Third" } } },
  ]);
  const { readPosts } = await import("../src/renderer/src/components/market/postList.js");
  expect((await readPosts(scope)).rows.map(row => row.fields.request)).toEqual(["First", "Second", "Third", "Later"]);
  for (let i = 0; i < 3; i++) await click(f.button("Check result"));
  expect(disk.books.get(scope)?.checks ?? []).toHaveLength(0);
  expect(f.decisions).toHaveLength(3);
});

it("releases the posting lock after two minutes and matches late answers by purchase and job", async () => {
  const f = await setup();
  await f.add("First");
  await f.add("Second");
  const other = await f.view();
  f.wallet.change = q => { Object.assign(q, { parallelPosts: 2 }); };
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
  let listeners = 0;
  Object.assign(f.dom.window.agenc, { onMarketEvent() { listeners++; return () => { listeners--; }; } });
  f.wallet.beforeAnswer = async id => { await (id === "purchase-3" ? first : second).promise; return undefined; };
  await click(f.button("Post all 2"));
  const lockFree = () => navigator.locks.request("market.post:" + scope, { ifAvailable: true }, lock => !!lock);
  const pending = () => disk.books.get(scope)?.posts?.pending;
  await act(async () => vi.advanceTimersByTimeAsync(119_999));
  expect(await lockFree()).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(await lockFree()).toBe(true);
  expect(listeners).toBe(0);
  expect(f.button("Check result")).toBeDefined();
  expect(pending()?.more?.[0]?.id).toBe("purchase-4");
  await other.leave();
  await other.render();
  await click(other.button("Check result"));
  expect(other.list().textContent).toMatch(/not confirmed/i);
  await act(async () => second.resolve());
  expect(pending()?.id).toBe("purchase-3");
  expect(pending()?.more).toBeUndefined();
  expect(disk.books.get(scope)?.posts?.rows.find(r => r.last.id === "purchase-4")?.posted).toBe(true);
  await act(async () => first.resolve());
  expect(pending()).toBeUndefined();
  expect(f.decisions).toEqual(["purchase-3", "purchase-4"]);
  expect(f.box.textContent).not.toContain("Check result");
});

it("limits waits for the first posting record and Check result without repeating either post", async () => {
  const f = await setup();
  await f.add("First");
  await f.add("Second");
  f.wallet.change = q => { Object.assign(q, { firstRecordRent: sol(1n) }); };
  const hang = Promise.withResolvers<void>();
  f.wallet.beforeAnswer = async () => { await hang.promise; return "different"; };
  await click(f.button("Post all 2"));
  await act(async () => vi.advanceTimersByTimeAsync(120_000));
  const lockFree = () => navigator.locks.request("market.post:" + scope, { ifAvailable: true }, lock => !!lock);
  expect(await lockFree()).toBe(true);
  expect(f.decisions).toEqual(["purchase-3"]);
  f.call.mockImplementationOnce(() => new Promise(() => {}));
  await click(f.button("Check result"));
  await act(async () => vi.advanceTimersByTimeAsync(120_000));
  expect(await lockFree()).toBe(true);
  await act(async () => hang.resolve());
  expect(disk.books.get(scope)?.posts?.pending?.id).toBe("purchase-3");
  expect(f.decisions).toEqual(["purchase-3"]);
});

it("accepts a matching late Check result after releasing the list", async () => {
  const f = await setup();
  await f.add("First");
  f.wallet.beforeAnswer = async () => "unknown";
  await click(f.button("Post all 1"));
  const hold = Promise.withResolvers<void>();
  const call = f.call.getMockImplementation()!;
  f.call.mockImplementationOnce(async (method, params) => { await hold.promise; return call(method, params); });
  await click(f.button("Check result"));
  await act(async () => vi.advanceTimersByTimeAsync(120_000));
  expect(disk.books.get(scope)?.posts?.pending?.id).toBe("purchase-2");
  expect(await navigator.locks.request("market.post:" + scope, { ifAvailable: true }, lock => !!lock)).toBe(true);
  await act(async () => hold.resolve());
  expect(disk.books.get(scope)?.posts?.pending).toBeUndefined();
  expect(f.box.textContent).not.toContain("Check result");
  expect(f.decisions).toEqual(["purchase-2"]);
});

const warnings = (list: MiniElement) => [...list.querySelectorAll("li")].map(row => ({
  title: row.querySelector("strong")?.textContent ?? "",
  warned: [...row.querySelectorAll(".market-warn")].some(node => node.textContent === "Repeated title"),
}));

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
  await f.add(prefix + " ALPHA");
  expect(warnings(f.list()).map(item => item.warned)).toEqual([true, false, true]);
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
  expect(warnings(list).some(item => item.warned)).toBe(false);
  expect(f.decisions).toHaveLength(2);
});

it("previews public text locally and keeps private inputs, the draft and the quoted purchase separate", async () => {
  const f = await setup();
  const request = "  Email pat@example.test about /Users/pat/demo.txt  ";
  await f.fill(request, "1.00");
  const checks = f.box.querySelectorAll("textarea")[1]!;
  await enter(checks, "See /home/lee/report.txt\nUse headings");
  const picker = f.field("Add private files");
  Object.assign(picker, { files: [new File(["hidden@example.test"], "private.csv")] });
  await act(async () => { picker.dispatchEvent(new MiniEvent("change")); });
  await tick();
  const calls = f.call.mock.calls.length;
  const before = JSON.stringify(disk.books.get(scope));
  await click(f.button("Preview public request"));
  const preview = () => f.box.querySelector(".market-privacy-preview");
  expect(preview()!.querySelectorAll("mark").map(mark => mark.textContent)).toEqual([
    "pat@example.test", "/Users/pat/demo.txt", "/home/lee/report.txt",
  ]);
  expect(preview()!.textContent).not.toMatch(/hidden@|private.csv/);
  expect(preview()!.textContent).toContain("Use headings");
  await click(f.button("Return to edit"));
  expect(preview()).toBeNull();
  expect(f.brief().value).toBe(request);
  expect(checks.value).toBe("See /home/lee/report.txt\nUse headings");
  expect(f.call.mock.calls).toHaveLength(calls);
  expect(JSON.stringify(disk.books.get(scope))).toBe(before);
  await enter(f.brief(), "Prepare a report");
  await enter(checks, "Use headings");
  await tick();
  await click(f.button("Preview public request"));
  expect(preview()!.querySelectorAll("mark")).toHaveLength(0);
  expect(preview()!.textContent).toContain("Prepare a report");
  expect(f.quotes.at(-1)).toMatchObject({ request: "Prepare a report", acceptance: ["Use headings"] });
  expect(f.decisions).toEqual([]);
});

it.each([1, 2])("keeps the Check later explanation only with the remaining list (started with %i)", async count => {
  const f = await setup();
  await f.add("Check separately");
  if (count === 2) await f.add("Next request");
  f.wallet.beforeAnswer = async () => "NETWORK";
  await click(f.button("Post all " + count));
  await click(f.button("Check later"));
  expect(disk.books.get(scope)?.checks).toHaveLength(1);
  expect(f.decisions).toHaveLength(1);
  expect(!!f.box.querySelector(".market-post-list")).toBe(count === 2);
  expect(f.box.textContent.includes("Kept for checking. Only other requests can be posted.")).toBe(count === 2);
});

it("shows a short review time in list details and keeps the original entry for editing", async () => {
  const f = await setup();
  await f.fill("Tiny review");
  await enter(f.box.querySelector('[id="market-review-window"]')!, "0.000011");
  await tick();
  await click(f.button("Add to list"));
  expect(f.list().textContent).toContain("Time to review · less than a minute");
  await click(f.button("Edit"));
  expect(f.box.querySelector('[id="market-review-window"]')!.value).toBe("0.000011");
});

it("distinguishes a list being posted from a missing confirmation", async () => {
  const f = await setup();
  const { purchaseJournal } = await import("../src/renderer/src/components/market/purchaseJournal.js");
  const attempt = () => purchaseJournal(scope).confirm("hire", "hire:editing", "draft");
  await f.add("A poster");
  const reply = Promise.withResolvers<string>();
  f.wallet.beforeAnswer = () => reply.promise;
  await click(f.button("Post all 1"));
  expect.soft(f.list().textContent).toContain("You can hire once Market finishes posting your list.");
  await expect.soft(attempt()).rejects.toThrow("You can hire once Market finishes posting your list.");
  await act(async () => reply.resolve("NETWORK"));
  await expect(attempt()).rejects.toThrow("Check the previous purchase first.");
  expect(f.decisions).toHaveLength(1);
});

it("says that the rest waits here when the person leaves Hire while several are posted", async () => {
  const f = await setup();
  await f.add("A poster");
  await f.add("A flyer");
  const reply = Promise.withResolvers<string>();
  f.wallet.beforeAnswer = () => reply.promise;
  await click(f.button("Post all 2"));
  expect(f.list().textContent).toContain("Stay on Hire until all are posted. If you leave, the rest waits here. You can hire once Market finishes posting your list.");
  await act(async () => reply.resolve("NETWORK"));
});
