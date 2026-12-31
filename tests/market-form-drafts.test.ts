import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import { installDraftDB } from "./helpers/market-draft-db.js";

let disk: ReturnType<typeof installDraftDB>;

const scope = "sandbox:buyer";
const tick = (ms = 300) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const enter = (node: MiniElement, value: string) => act(async () => {
  if (node.localName === "input" && !("type" in node)) Object.assign(node, { type: "text" });
  node.value = value;
  node.dispatchEvent(new MiniEvent(node.localName === "select" ? "change" : "input"));
});
/** As the field for a date and time gives it back: that leaves out seconds that are 0. */
const inADay = () => `${new Date(Date.now() + 86400000).toISOString().slice(0, 16)}:30`;
const dispose: Array<() => void> = [];
beforeEach(() => {
  vi.resetModules();
  disk = installDraftDB();
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(async () => {
  await act(async () => { dispose.splice(0).forEach(stop => stop()); });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function browser() {
  const dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  // Minimal DOM has no browser reflection of option.value or textarea.defaultValue.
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
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const mock = createMockMarket();
  const call = vi.fn(mock.marketCall);
  dom.window.agenc = { ...mock, marketCall: call, timeline: false };
  const { marketCall } = await import("../src/renderer/src/market.js");
  const { MarketHire } = await import("../src/renderer/src/components/market/MarketHire.js");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const services = (await marketCall("market.find", { limit: 3 })).services.slice(0, 2);
  const buyer = (await marketCall("overview", {})).agents[0]!;
  const onHired = vi.fn();
  const root = createRoot(dom.document.body as unknown as Element);
  dispose.push(() => root.unmount());
  const render = (walletScope = scope, shown = true, balance = "1") => {
    root.render(createElement(MarketHire, {
      key: walletScope, walletScope, shown, usdcEnabled: true, onHired, refresh() {}, postCost: null,
      main: { address: "buyer", balanceKnown: true, balance: { lamports: balance, usdCents: 0 }, spent: buyer.balance },
      agents: [buyer, { ...buyer, id: "other", name: "Other" }], chatAgentId: buyer.id,
      search: { services, query: "", filters: {}, fee: null, error: null, hold() {}, readAt: null, total: 2, nextOffset: 2,
        loading: false, loadingMore: false, pending: false, recordsUnavailable: false, setFilters() {}, setQuery() {}, reload() {}, more() {}, refreshShown() {}, refreshNow() {}, attend() {} },
    }));
  };
  const open = (walletScope = scope, shown = true, balance = "1") => act(async () => render(walletScope, shown, balance));
  const showTab = (shown: boolean) => flushSync(() => render(scope, shown));
  const leave = () => act(async () => root.render(null));
  const post = () => dom.document.querySelector(".market-post");
  const openPost = async () => {
    if (!post()) await click(buttonNamed(dom, "Post a request")!);
    return post()!;
  };
  const openSolPost = async () => {
    const group = await openPost();
    const currency = group.querySelector('[aria-label="Currency"]')!;
    if (currency.value !== "SOL") await enter(currency, "SOL");
    return group;
  };
  const hire = async (index: number) => {
    const row = dom.document.querySelectorAll(".market-service")[index]!;
    if (!row.querySelector(".market-hire-form")) await click(row.querySelector(".market-button-primary")!);
    return row.querySelector(".market-hire-form")!;
  };
  const quotes = () => call.mock.calls.filter(([name]) => name.startsWith("wallet.quote"));
  const decisions = () => call.mock.calls.filter(([name]) => name === "approvals.decide");
  await open();
  return { dom, open, showTab, leave, openPost, openSolPost, post, hire, onHired, quotes, decisions, call };
}

it("puts a service back where it stood when its form is cancelled", async () => {
  const f = await browser();
  const panel = f.dom.document.body;
  panel.setAttribute("class", "market-workspace-panel");
  // A row is 100 high, and 1500 more with its form.
  const rows = f.dom.document.querySelectorAll(".market-service");
  const top = (index: number) => index * 100 - panel.scrollTop
    + 1500 * rows.slice(0, index).filter(row => row.querySelector(".market-hire-form")).length;
  rows.forEach((row, index) => Object.assign(row, { getBoundingClientRect: () => ({ top: top(index) }) }));
  const press = (index: number, name: string) => click(rows[index]!.querySelectorAll("button").find(node => node.textContent.trim() === name)!);
  panel.scrollTop = 40;
  await f.hire(1);
  panel.scrollTop = 1400;
  await press(1, "Cancel");
  expect(rows[1]!.querySelector(".market-hire-form")).toBeNull();
  expect([top(1), panel.scrollTop]).toEqual([60, 40]);
  // Opened below another open form, which closes: the row stands at the same height again.
  await f.hire(0);
  panel.scrollTop = 1500;
  expect(top(1)).toBe(100);
  await f.hire(1);
  panel.scrollTop = 1450;
  await press(1, "Cancel");
  expect([top(1), panel.scrollTop]).toEqual([100, 0]);
  // "Close" stands in the row itself, so nothing moves.
  await f.hire(1);
  panel.scrollTop = 90;
  await press(1, "Close");
  expect(panel.scrollTop).toBe(90);
});

it("shows everything that becomes public with a request in its preview", async () => {
  const f = await browser();
  const post = await f.openPost();
  const field = (selector: string, value: string) => enter(post.querySelector(selector)!, value);
  await field("textarea", "Merge two small files.");
  await field('[aria-label="Reward in USDC"]', "1");
  await field('[aria-label="Required files"]', "merged.csv\nnotes.txt");
  await click(buttonNamed(f.dom, "Preview public request")!);
  const rows = () => post.querySelector(".market-privacy-preview")!.querySelectorAll("li").map(row => row.textContent);
  expect(rows()).toEqual(["merged.csv", "notes.txt", "Reward: 1.00 USDC", "Delivery deadline: 7 days after posting",
    "Review after delivery: 24 hours", "Who is paid: one worker", "Your balance's address: buyer"]);
  await field('[aria-label="Required files"]', "");
  await field('[aria-label="Who is paid"]', "3");
  await enter(post.querySelector(".market-dollar")!.querySelector("input")!, "2.50");
  await field('[aria-label="Done within"]', "1");
  await field('[max="10000"]', "3000");
  await field('[maxlength="20"]', "2");
  expect(rows().slice(0, 4)).toEqual(["Reward: $2.50 in SOL", "Delivery deadline: 1 day after posting",
    "Review after delivery: 24 hours", "Who is paid: the best of up to 3 entries"]);
  expect(rows().slice(4).join()).toMatch(/^Reputation: 3000 or more.*,What the worker must be able to do: \S.*,Your balance's address: buyer$/);
  // A code that is not one yet is said under its field and breaks nothing here.
  await field('[maxlength="20"]', "x");
  expect(rows()).toHaveLength(6);
  await field('[step="1"]', inADay());
  expect(rows()[1]).toMatch(/^Delivery deadline: [A-Z][a-z]{2} \d/);
  expect(f.decisions()).toEqual([]);
});

it("restores every public post field, including the review unit, with a new price and no decision", async () => {
  const f = await browser();
  const post = await f.openSolPost();
  const fields = (post: MiniElement) => [
    post.querySelector("textarea")!, post.querySelector(".market-dollar")!.querySelector("input")!,
    post.querySelector('[aria-label="Done within"]')!, post.querySelector('[aria-label="Who is paid"]')!,
    post.querySelectorAll("textarea")[1]!, post.querySelector('[step="1"]')!,
    post.querySelector('[aria-label="Unit"]')!, post.querySelector('[id="market-review-window"]')!,
    post.querySelector('[aria-label="Required files"]')!, post.querySelector('[max="10000"]')!,
    post.querySelector('[maxlength="20"]')!,
  ];
  const values = [" Write a report ", "4.00", "3", "3", "Check A\nCheck B", inADay(),
    "3600", "24", "first.csv\nnext.md", "9500", "9223372036854775809"];
  for (const [i, node] of fields(post).entries()) { expect(node, values[i]).toBeTruthy(); await enter(node, values[i]!); }
  await tick();
  expect(f.quotes(), post.textContent).toHaveLength(1);
  await f.leave();
  await f.open("sandbox:different");
  expect((await f.openPost()).querySelector("textarea")!.value).toBe("");
  await f.open(scope, false);
  const restored = await f.openPost();
  expect(fields(restored).map(node => node.value)).toEqual(values);
  await tick();
  expect(f.quotes()).toHaveLength(1);
  await f.open();
  await tick();
  expect(f.quotes()).toHaveLength(2);
  expect(f.quotes()[1]![1]).toMatchObject({ reviewWindowSecs: 86400, contestEntries: 3, minReputation: 9500 });
  expect(f.quotes()[1]![1]).not.toEqual(f.quotes()[0]![1]);
  expect(f.decisions()).toHaveLength(0);
});

it("keeps a USDC amount as typed and clears it on Cancel and Escape", async () => {
  const f = await browser();
  const group = await f.openPost();
  expect(group.querySelector('[aria-label="Currency"]')!.value).toBe("USDC");
  await enter(group.querySelector('[aria-label="Reward in USDC"]')!, "1.023400");
  await f.leave();
  await f.open();
  expect((await f.openPost()).querySelector('[aria-label="Reward in USDC"]')?.value).toBe("1.023400");
  await click(buttonNamed(f.dom, "Cancel")!);
  await f.leave();
  await f.open();
  const area = (await f.openPost()).querySelector("textarea")!;
  expect(f.post()!.querySelector('[aria-label="Reward in USDC"]')?.value).toBe("2.00");
  await enter(area, "Please discard");
  await act(async () => { area.dispatchEvent(new MiniEvent("keydown", { key: "Escape" })); });
  expect(f.post()).toBeNull();
  expect((await f.openPost()).querySelector("textarea")!.value).toBe("");
});

it("never says that it hires while Cancel keeps the draft", async () => {
  const f = await browser();
  const { flushSync } = await import("react-dom");
  const form = await f.hire(0);
  await enter(form.querySelector("textarea")!, "Check one file");
  await tick();
  const words = () => form.querySelector(".market-purchase-decision")!.textContent;
  const before = words();
  // Cancel first keeps what was typed. The button beside it must not change in that moment.
  flushSync(() => { form.querySelectorAll("button").find(node => node.textContent.trim() === "Cancel")!.dispatchEvent(new MiniEvent("click")); });
  expect(words()).toBe(before);
  await act(async () => {});
  expect(f.dom.document.querySelector(".market-hire-form")).toBeNull();
  expect(f.decisions()).toHaveLength(0);
});

it("keeps the post and each listing separate and consumes only the successful hire", async () => {
  const f = await browser();
  await enter((await f.openPost()).querySelector("textarea")!, "Post later");
  const first = await f.hire(0);
  await enter(first.querySelector("textarea")!, "First service");
  await enter(first.querySelectorAll("textarea")[1]!, "Check it");
  await enter(first.querySelector('[aria-label="Unit"]')!, "3600");
  await enter(first.querySelector('[id="market-review-window"]')!, "48");
  const date = inADay();
  await enter(first.querySelector('[step="1"]')!, date);
  await enter(first.querySelector("select")!, "other");
  await enter((await f.hire(1)).querySelector("textarea")!, "Second service");
  await tick();
  const second = await f.hire(1);
  await click(second.querySelector(".market-button-primary")!);
  expect(f.onHired).toHaveBeenCalledOnce();
  await f.leave();
  await f.open();
  expect((await f.openPost()).querySelector("textarea")!.value).toBe("Post later");
  const back = await f.hire(0);
  expect(back.querySelectorAll("textarea").map(e => e.value)).toEqual(["First service", "Check it"]);
  expect(back.querySelector("select")!.value).toBe("other");
  expect(back.querySelector('[step="1"]')!.value).toBe(date);
  expect(back.querySelector('[aria-label="Unit"]')!.value).toBe("3600");
  expect(back.querySelector('[id="market-review-window"]')!.value).toBe("48");
  await tick();
  expect(f.quotes().at(-1)?.[1]).toMatchObject({ agentId: "other", reviewWindowSecs: 172800 });
  await click(back.querySelectorAll("button").find(button => button.textContent === "Cancel")!);
  expect((await f.hire(0)).querySelector("textarea")!.value).toBe("");
  expect((await f.hire(1)).querySelector("textarea")!.value).toBe("");
  expect(f.decisions()).toHaveLength(1);
});

it("discards a successful post before another mount and never saves approvals or private files", async () => {
  const f = await browser();
  Object.assign(f.dom.window.agenc as object, { marketPrivateProcessing: async () => "Local" });
  const post = await f.openSolPost();
  await enter(post.querySelector("textarea")!, "Only the public brief");
  await enter(post.querySelector(".market-dollar")!.querySelector("input")!, "4");
  const picker = post.querySelector('[aria-label="Add private files"]')!;
  Object.assign(picker, { files: [new File(["private bytes"], "secret.csv")] });
  await act(async () => { picker.dispatchEvent(new MiniEvent("change")); });
  expect(post.textContent).toContain("secret.csv");
  await tick();
  const saved = JSON.stringify(disk.books.get(scope) ?? {});
  expect(saved).toContain("Only the public brief");
  expect(saved).not.toMatch(/secret|bytes|private|commitment|approval|quote|expiresAt|idempotencyKey/i);
  await click(post.querySelector(".market-button-primary")!);
  expect(f.onHired).toHaveBeenCalledOnce();
  await f.leave();
  await f.open();
  const fresh = await f.openPost();
  expect(fresh.querySelector("textarea")!.value).toBe("");
  expect(fresh.querySelector('[aria-label="Reward in USDC"]')?.value).toBe("2.00");
  await tick();
  expect(f.quotes()).toHaveLength(1);
});

async function twoWindows() {
  const { purchaseJournal } = await import("../src/renderer/src/components/market/purchaseJournal.js");
  const dom = installMiniDom();
  const call = vi.fn(async (_method: string, _args: unknown) => ({ ok: true, result: { job: { id: "original" } } }));
  dom.window.agenc = { marketCall: call };
  const first = purchaseJournal(scope);
  const other = purchaseJournal(scope);
  const kept = { revision: "v1", at: Date.now(), fields: { request: "A brief", reward: "2.50", days: "7", slots: "1",
    criteria: "", date: "", reviewText: "1", reviewUnit: "86400", fileNames: "", reputation: "0", mask: "1", usdc: false } };
  await first.save("post", undefined, kept);
  return { first, other, call, kept };
}

it("commits recovery before sending and blocks a restored form if the app stops before the answer", async () => {
  const { first, other, call } = await twoWindows();
  const answer = Promise.withResolvers<{ ok: true; result: { job: { id: string } } }>();
  call.mockImplementationOnce(() => {
    expect(disk.books.get(scope)?.pending).toEqual({ id: "q1", slot: "post" });
    return answer.promise;
  });
  const held = first.confirm("q1", "post", "v1");
  await tick(0);
  expect((await other.read()).pending?.id).toBe("q1");
  await expect(other.confirm("q2", "post", "v1")).rejects.toThrow("previous purchase");
  answer.resolve({ ok: true, result: { job: { id: "original" } } });
  await held;
  expect(call).toHaveBeenCalledOnce();
});

it("keeps an unconfirmed decision in recovery, including after a lost reply and a failed cleanup", async () => {
  const { first, other, call } = await twoWindows();
  call.mockResolvedValueOnce({ ok: false, error: { code: "NETWORK", message: "Not confirmed." } } as never);
  await expect(first.confirm("q1", "post", "v1")).rejects.toThrow("Not confirmed");
  expect((await other.read()).pending?.id).toBe("q1");
  disk.failCommit = true;
  await expect(other.clear("q1")).rejects.toThrow();
  disk.failCommit = false;
  await expect(other.confirm("q2", "post", "v1")).rejects.toThrow("previous purchase");
  await other.clear("q1");
  expect((await first.read()).drafts.post).toBeUndefined();
  expect(call).toHaveBeenCalledOnce();
});

it("cannot reopen a funded form if the success reached the wallet but clearing the draft failed", async () => {
  const { first, other, call } = await twoWindows();
  call.mockImplementationOnce(async () => {
    disk.failCommit = true;
    return { ok: true, result: { job: { id: "original" } } };
  });
  await expect(first.confirm("q1", "post", "v1")).rejects.toThrow();
  disk.failCommit = false;
  expect((await other.read()).pending?.id).toEqual("q1");
  await expect(other.confirm("q2", "post", "v1")).rejects.toThrow();
  await other.clear("q1");
  await expect(first.confirm("q2", "post", "v1")).rejects.toThrow();
  expect(call).toHaveBeenCalledOnce();
});

it("serializes two windows and refuses a late write or second quote after success", async () => {
  const { first, other, call, kept } = await twoWindows();
  const attempts = await Promise.allSettled([first.confirm("q1", "post", "v1"), other.confirm("q2", "post", "v1")]);
  expect(attempts.map(row => row.status).sort()).toEqual(["fulfilled", "rejected"]);
  await expect(other.save("post", "v1", { ...kept, revision: "late" })).rejects.toThrow();
  await expect(other.confirm("q3", "post", "v1")).rejects.toThrow();
  expect(call).toHaveBeenCalledOnce();
  expect((await other.read()).drafts.post).toBeUndefined();
});

it("fails closed on a storage error and retains public fields after a definite refusal", async () => {
  const { first, other, call } = await twoWindows();
  disk.failCommit = true;
  await expect(first.confirm("q1", "post", "v1")).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  disk.failCommit = false;
  call.mockResolvedValueOnce({ ok: false, error: { code: "NOT_ENOUGH_MONEY", message: "Add money." } } as never);
  // A definite refusal also means the wallet did not keep a pending job.
  call.mockResolvedValueOnce({ ok: false, error: { code: "NOT_FOUND", message: "No saved job." } } as never);
  await expect(other.confirm("q2", "post", "v1", undefined, undefined, "original")).rejects.toThrow("Add money");
  expect(call).toHaveBeenLastCalledWith("jobs.get", { jobId: "original" });
  const book = await first.read();
  expect(book.pending).toBeNull();
  expect(book.drafts.post?.fields.request).toBe("A brief");
});

it("limits age and rejects unknown fields, malformed amounts and options without clearing a pending ID", async () => {
  const { first, kept } = await twoWindows();
  const bad = { ...kept, fields: { ...kept.fields, slots: "-1", reward: 20, privateCommitment: "private" } };
  await expect(first.save("post", "v1", bad as never)).rejects.toThrow();
  await expect(first.save("post", "v1", { ...kept, fields: { ...kept.fields, request: "x".repeat(4001) } })).rejects.toThrow();
  localStorage.setItem("market.purchase.v1:" + scope, "legacy");
  vi.setSystemTime(Date.now() + 31 * 86400000);
  const book = await first.read();
  expect(book.drafts.post).toBeUndefined();
  expect(book.pending?.id).toBe("legacy");
});

it("waits for recovery after a lost wallet answer, even across a remount and another expiry", async () => {
  const f = await browser();
  const post = await f.openSolPost();
  await enter(post.querySelector("textarea")!, "Only one job");
  await enter(post.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  const answer = Promise.withResolvers<void>();
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementationOnce(async (method, params) => {
    await send(method, params);
    await answer.promise;
    return { ok: false, error: { code: "NETWORK", message: "Not confirmed." } };
  });
  await click(post.querySelector(".market-button-primary")!);
  expect(f.decisions()).toHaveLength(1);
  vi.setSystemTime(Date.now() + 31 * 60_000);
  await act(async () => { f.dom.window.dispatchEvent(new MiniEvent("focus")); });
  await tick();
  expect(f.quotes()).toHaveLength(1);
  await act(async () => { answer.resolve(); });
  expect(disk.books.get(scope)?.pending?.slot).toBe("post");
  expect(f.post()).toBeNull();
  await f.leave();
  const before = f.call.mock.calls.length;
  await f.open(scope, false);
  await tick();
  expect(f.call.mock.calls).toHaveLength(before);
  await f.open();
  await click(buttonNamed(f.dom, "View job")!);
  await f.leave();
  await f.open();
  expect((await f.openPost()).querySelector("textarea")!.value).toBe("");
  expect(f.quotes()).toHaveLength(1);
  expect(f.decisions()).toHaveLength(1);
  expect(disk.books.get(scope)?.pending).toBeNull();
});

it.each(["expired", "swapped"])("does not approve a recovered quote that was %s", async fault => {
  const f = await browser();
  const post = await f.openSolPost();
  await enter(post.querySelector("textarea")!, "Check the last approval");
  await enter(post.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    if (method === "approvals.decide") return { ok: false, error: { code: "NETWORK", message: "No reply." } };
    const reply = await send(method, params);
    if (reply.ok && method === "approvals.outcome" && fault === "swapped") {
      const { approval } = reply.result as { approval: { id: string } };
      approval.id = "different";
    }
    return reply;
  });
  await click(post.querySelector(".market-button-primary")!);
  expect(f.decisions()).toHaveLength(1);
  expect(buttonNamed(f.dom, "Approve this quote")).toBeUndefined();
  if (fault === "expired") {
    vi.setSystemTime(Date.now() + 31 * 60_000);
  }
  await click(buttonNamed(f.dom, "Check again")!);
  expect(f.decisions()).toHaveLength(1);
  expect(disk.books.get(scope)?.pending?.slot).toBe("post");
  expect(buttonNamed(f.dom, "Check again")).toBeTruthy();
});

it("keeps a definite refusal visible and shows just one price line for a changed debit", async () => {
  const f = await browser();
  const post = await f.openSolPost();
  await enter(post.querySelector("textarea")!, "Quote a report");
  await enter(post.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  f.call.mockResolvedValueOnce({ ok: false, error: { code: "NOT_ENOUGH_MONEY", message: "Add money." } });
  await click(post.querySelector(".market-button-primary")!);
  expect(f.post()?.textContent).toContain("Add money.");
  expect(f.post()?.querySelector("textarea")!.value).toBe("Quote a report");
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    const reply = await send(method, params);
    if (reply.ok && method === "wallet.quotePost") {
      const { approval } = reply.result as { approval: { total: { usdCents: number; lamports: string } } };
      approval.total = { usdCents: 500, lamports: "50000000" };
    }
    return reply;
  });
  vi.setSystemTime(Date.now() + 31 * 60_000);
  await act(async () => { f.dom.window.dispatchEvent(new MiniEvent("focus")); });
  await tick();
  expect(f.post()?.textContent).toContain("The price changed from $4.67 to $4.99.");
  await click(buttonNamed(f.dom, "Refresh quote")!);
  await tick();
  expect(f.post()?.textContent).not.toContain("The price changed");
  expect(f.decisions()).toHaveLength(1);
});

it.each([["post", 500], ["hire", 80]] as const)("requires a fresh press after a %s price changes under the pointer", async (kind, total) => {
  const f = await browser();
  const post = kind === "post";
  const panel = post ? await f.openSolPost() : await f.hire(0);
  const send = f.call.getMockImplementation()!;
  const ids: string[] = [];
  f.call.mockImplementation(async (method, params) => {
    const reply = await send(method, params);
    if (reply.ok && (method.startsWith("wallet.quote") || method === "approvals.outcome")) {
      const { approval } = reply.result as { approval: { id: string; createdAt: number; expiresAt: number; total: { usdCents: number; lamports: string } } };
      if (method.startsWith("wallet.quote")) ids.push(approval.id);
      approval.expiresAt = approval.createdAt + 60_000;
      if (ids.length > 1) approval.total = { usdCents: total, lamports: String(total * 100000) };
    }
    return reply;
  });
  await enter(panel.querySelector("textarea")!, "Only after review");
  if (post) await enter(panel.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  const button = () => panel.querySelector(".market-button-primary")!;
  const pressed = button();
  const price = pressed.textContent;
  await act(async () => { pressed.dispatchEvent(new MiniEvent("pointerdown")); });
  await tick(60_000);
  expect(ids).toHaveLength(2);
  expect(button().textContent).not.toBe(price);
  expect(f.decisions()).toHaveLength(0);
  await click(pressed);
  expect(f.decisions()).toHaveLength(0);
  await click(button());
  expect(f.decisions()).toEqual([["approvals.decide", { approvalId: ids[1], approve: true }]]);
});

it("refuses a second price attached to the old post ID", async () => {
  const f = await browser();
  const panel = await f.openSolPost();
  const send = f.call.getMockImplementation()!;
  await enter(panel.querySelector("textarea")!, "Only one price per approval");
  await enter(panel.querySelector(".market-dollar")!.querySelector("input")!, "4");
  let first = "";
  f.call.mockImplementation(async (method, params) => {
    const reply = await send(method, params);
    if (reply.ok && method === "wallet.quotePost") {
      const { approval } = reply.result as { approval: { id: string; total: unknown } };
      if (!first) first = approval.id;
      else { approval.id = first; approval.total = { usdCents: 50, lamports: "5000000" }; }
    }
    return reply;
  });
  await tick();
  const button = panel.querySelector(".market-button-primary")!;
  await tick(30 * 60_000);
  expect(f.quotes()).toHaveLength(2);
  await click(button);
  await click(panel.querySelector(".market-button-primary")!);
  expect(f.decisions()).toHaveLength(0);
  expect(panel.textContent).toContain("new quote");
});

it("rejects a renewed hire for a different payer even when the seller and amount match", async () => {
  const f = await browser();
  const panel = await f.hire(0);
  await enter(panel.querySelector("textarea")!, "For the selected buyer");
  await tick();
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    const reply = await send(method, params);
    if (reply.ok && (method === "wallet.quoteHire" || method === "approvals.outcome"))
      (reply.result as { approval: { agentId: string } }).approval.agentId = "other";
    return reply;
  });
  await tick(30 * 60_000);
  expect(f.quotes().length).toBeGreaterThan(1);
  await click(panel.querySelector(".market-button-primary")!);
  expect(f.decisions()).toHaveLength(0);
  expect(panel.textContent).toContain("buyer");
});

it("does not turn a held shortcut into a new post after renewal", async () => {
  const f = await browser();
  const panel = await f.openSolPost();
  const brief = panel.querySelector("textarea")!;
  await enter(brief, "Only once");
  await enter(panel.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  await tick(30 * 60_000);
  const shortcut = (repeat: boolean) => act(async () => {
    brief.dispatchEvent(Object.assign(new MiniEvent("keydown", { key: "Enter" }), { ctrlKey: true, repeat }));
  });
  await shortcut(true);
  expect(f.decisions()).toHaveLength(0);
  await shortcut(false);
  expect(f.decisions()).toHaveLength(1);
});

it.each(["expired", "different ID", "changed total", "closed", "declined"])("stops a hire when the listing check comes back %s", async fault => {
  const f = await browser();
  const panel = await f.hire(0);
  await enter(panel.querySelector("textarea")!, "Check before paying");
  await tick();
  const release = Promise.withResolvers<void>();
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementationOnce(async (method, params) => {
    const result = await send(method, params);
    expect(method).toBe("approvals.outcome");
    await release.promise;
    if (!result.ok) throw Error();
    const updated = structuredClone(result.result) as { approval: { id: string; total?: unknown }; status: string };
    if (fault === "different ID") updated.approval.id = "different";
    if (fault === "changed total") updated.approval.total = { lamports: "90000000", usdCents: 900 };
    if (fault === "declined") updated.status = "declined";
    return { ok: true, result: updated };
  });
  await click(panel.querySelector(".market-button-primary")!);
  if (fault === "expired") await tick(31 * 60_000);
  if (fault === "closed") await f.leave();
  expect(f.quotes()).toHaveLength(1);
  await act(async () => { release.resolve(); });
  expect(f.decisions()).toHaveLength(0);
  expect(disk.books.get(scope)?.pending).toBeNull();
  expect(Object.values(disk.books.get(scope)!.drafts)[0]?.fields.request).toBe("Check before paying");
});

it("stops a single hire after leaving and returning to Hire during the listing check", async () => {
  const f = await browser();
  const panel = await f.hire(0);
  await enter(panel.querySelector("textarea")!, "Check before hiring");
  await tick();
  const release = Promise.withResolvers<void>();
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementationOnce(async (method, params) => {
    expect(method).toBe("approvals.outcome");
    await release.promise;
    return send(method, params);
  });
  const button = () => panel.querySelector(".market-button-primary")!;
  await click(button());
  await f.open(scope, false);
  await f.open();
  await act(async () => release.resolve());
  expect(f.quotes()).toHaveLength(1);
  expect(f.decisions()).toHaveLength(0);
  expect(disk.books.get(scope)?.pending).toBeNull();
  expect(Object.values(disk.books.get(scope)!.drafts)[0]?.fields.request).toBe("Check before hiring");
  await click(button());
  expect(f.decisions()).toHaveLength(1);
  expect(f.onHired).toHaveBeenCalledTimes(1);
});

it("stops a single post after leaving and returning to Hire during the purchase commit", async () => {
  const f = await browser();
  const panel = await f.openSolPost();
  await enter(panel.querySelector("textarea")!, "Check before posting");
  await enter(panel.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  disk.beforeCommit = () => {
    disk.beforeCommit = undefined;
    f.showTab(false);
    f.showTab(true);
  };
  const button = () => panel.querySelector(".market-button-primary")!;
  await click(button());
  expect(f.quotes()).toHaveLength(1);
  expect(f.decisions()).toHaveLength(0);
  expect(disk.books.get(scope)?.pending).toBeNull();
  expect(disk.books.get(scope)?.drafts.post?.fields.request).toBe("Check before posting");
  await click(button());
  expect(f.decisions()).toHaveLength(1);
  expect(f.onHired).toHaveBeenCalledTimes(1);
});

it.each(["needs_approval", "declined"])("keeps a single post in recovery when its decision returns %s", async status => {
  const f = await browser();
  const panel = await f.openSolPost();
  const request = "Keep this draft until the result is checked";
  await enter(panel.querySelector("textarea")!, request);
  await enter(panel.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementationOnce(async (method, params) => {
    expect(method).toBe("approvals.decide");
    const { approvalId } = params as { approvalId: string };
    if (status === "declined") {
      // The preview handler returns the recorded decline to a later yes.
      expect(await send("approvals.decide", { approvalId, approve: false })).toMatchObject({ ok: true });
    }
    const reply = status === "declined" ? await send(method, params) : await send("approvals.outcome", { approvalId });
    expect(reply).toMatchObject({ ok: true, result: { job: { status } } });
    return reply;
  });
  await click(panel.querySelector(".market-button-primary")!);
  expect.soft(f.onHired).not.toHaveBeenCalled();
  expect.soft(disk.books.get(scope)?.pending).toMatchObject({ slot: "post" });
  expect.soft(disk.books.get(scope)?.drafts.post?.fields.request).toBe(request);
  expect(f.decisions()).toHaveLength(1);
  const recovery = f.dom.document.querySelector(".market-purchase-check");
  expect(recovery).toBeTruthy();
  if (status === "declined") {
    await click(buttonNamed(f.dom, "Return to services")!);
    expect(disk.books.get(scope)?.pending).toBeNull();
    expect(disk.books.get(scope)?.drafts.post?.fields.request).toBe(request);
  } else {
    await click(buttonNamed(f.dom, "Check again")!);
    expect(disk.books.get(scope)?.pending?.retry).toBeUndefined();
    expect(recovery?.textContent).toContain("It is not known yet whether this went through.");
  }
  expect(f.decisions()).toHaveLength(1);
});

it("rejects a renewed USDC reward even one unit away from the restored input", async () => {
  const f = await browser();
  const post = await f.openPost();
  await enter(post.querySelector("textarea")!, "Review the exact amount");
  expect(post.querySelector('[aria-label="Currency"]')!.value).toBe("USDC");
  await enter(post.querySelector('[aria-label="Reward in USDC"]')!, "1.023400");
  await f.leave();
  const send = f.call.getMockImplementation()!;
  let renew = false;
  f.call.mockImplementation(async (method, params) => {
    if (method !== "wallet.quotePost") return send(method, params);
    const { reward } = params as { reward: { units: string } };
    expect(reward.units).toBe("1023400");
    const result = await send(method, { ...params, reward: { usdCents: 100 } });
    if (!result.ok) throw Error();
    const { approval } = result.result as { approval: { price: unknown } };
    approval.price = { ...reward, lamports: reward.units, units: renew ? "1023401" : reward.units, usdCents: null };
    return result;
  });
  await f.open();
  const restored = await f.openPost();
  await tick();
  const button = () => restored.querySelector(".market-button-primary")!;
  expect(button().textContent).toContain("1.0234 USDC");
  expect(button().hasAttribute("disabled")).toBe(false);
  renew = true;
  await tick(30 * 60_000);
  expect(f.quotes()).toHaveLength(2);
  expect(button().hasAttribute("disabled")).toBe(true);
  await click(button());
  expect(f.decisions()).toHaveLength(0);
});

it("rechecks the expiry after committing recovery, before a post can leave", async () => {
  const f = await browser();
  const panel = await f.openSolPost();
  await enter(panel.querySelector("textarea")!, "The last second");
  await enter(panel.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  disk.beforeCommit = () => {
    disk.beforeCommit = undefined;
    vi.setSystemTime(Date.now() + 31 * 60_000);
  };
  await click(panel.querySelector(".market-button-primary")!);
  expect(f.decisions()).toHaveLength(0);
  expect(disk.books.get(scope)?.pending).toBeNull();
  expect(disk.books.get(scope)?.drafts.post?.fields.request).toBe("The last second");
  await tick();
  expect(f.quotes()).toHaveLength(2);
  expect(f.decisions()).toHaveLength(0);
});

async function review(firstTerms?: Promise<void>) {
  const dom = installMiniDom();
  Object.assign(dom.window, { setInterval, clearInterval });
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const node = create(tag);
    if (tag === "textarea") Object.defineProperty(node, "defaultValue", { set: value => { node.value = value; } });
    return node;
  };
  const { deliveredJob } = await import("./helpers/market-read-counter.js");
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  dispose.push(() => root.unmount());
  const job = { ...deliveredJob(), canAskChanges: true };
  let round = 1, check = 0, fail = false;
  const call = vi.fn(async (method: string, params: unknown) => {
    if (method === "jobs.confirmReview") return fail
      ? { ok: false, error: { code: "NETWORK", message: "No reply." } } : { ok: true, result: {} };
    if (method !== "jobs.reviewRecord") throw Error(method);
    if (check === 1) await firstTerms;
    const quote = { id: "cost-" + check, submissionCount: round, deliveryHash: job.result!.hash,
      claim: "claim", claimGeneration: "4", actions: ["change"], fee: job.price, canPay: true,
      reviewEndsAt: job.autoApproveAt, estimatedResubmitBy: null };
    return { ok: true, result: { quote, termsAvailable: true, historyAvailable: true, entries: [] } };
  });
  dom.window.agenc = { timeline: true, marketCall: call };
  const show = async (id = job.id, submission = 1, address = "buyer", done = false, replace = false) => {
    if (replace) job.result = { ...job.result!, hash: "different-hash", text: "Next draft." };
    else await act(async () => root.render(null));
    round = submission;
    check++;
    const row = { ...job, id, ...(done && { status: "paid", canAskChanges: false, canApprove: false }) };
    await act(async () => root.render(createElement(MarketJobs, {
      data: { overview: { network: "sandbox", main: { address }, agents: [] }, buying: [row], working: [] } as never,
      role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
    })));
    if (!done && !replace) await click(buttonNamed(dom, "Ask for changes")!);
  };
  await show();
  return { show, field: () => dom.document.querySelector("textarea")!, press: (name: string) => click(buttonNamed(dom, name)!),
    fail: (value: boolean) => { fail = value; }, sent: () => call.mock.calls.filter(([m]) => m === "jobs.confirmReview") };
}

it("keeps a change note when the card closes before the costs arrive", async () => {
  const terms = Promise.withResolvers<void>();
  const f = await review(terms.promise);
  await enter(f.field(), "Still reading");
  await f.show();
  await act(async () => terms.resolve());
  expect(f.field().value).toBe("Still reading");
  await f.show(undefined, 2);
  expect(f.field().value).toBe("");
  expect(f.sent()).toEqual([]);
});

it("never moves an early change note to a replacement delivery under the open card", async () => {
  const terms = Promise.withResolvers<void>();
  const f = await review(terms.promise);
  await enter(f.field(), "First delivery only");
  await f.show(undefined, 2, "buyer", false, true);
  await act(async () => terms.resolve());
  expect(f.field()).toBeNull();
  await f.press("Ask for changes");
  expect(f.field().value).toBe("");
  expect(f.sent()).toEqual([]);
});

it("keeps a change note per wallet, job and submission, separate from quote IDs and files", async () => {
  const f = await review();
  await enter(f.field(), "  Please correct  ");
  await f.press("Never mind");
  await f.press("Ask for changes");
  expect(f.field().value).toBe("");
  await enter(f.field(), "  Please correct  ");
  await f.show("another");
  expect(f.field().value).toBe("");
  await enter(f.field(), "Other job");
  await f.show(undefined, 2);
  expect(f.field().value).toBe("");
  await enter(f.field(), "Same bytes, second delivery");
  await f.show(undefined, 1, "other");
  expect(f.field().value).toBe("");
  await f.show();
  expect(f.field().value).toBe("  Please correct  ");
  expect(f.sent()).toEqual([]);
  expect(JSON.stringify(disk.books.get(scope))).not.toMatch(/cost-|attachments|files|approval|quoteId/);
});

it("retains a failed change note and erases just that delivery after Send succeeds", async () => {
  const f = await review();
  await enter(f.field(), " Still missing ");
  f.fail(true);
  await f.press("Send");
  await f.show();
  expect(f.field().value).toBe(" Still missing ");
  f.fail(false);
  await f.press("Send");
  expect(f.sent()).toHaveLength(2);
  expect(f.sent()[1]![1]).toMatchObject({ review: { action: "change", note: "Still missing", quoteId: "cost-2", files: [] } });
  await f.show();
  expect(f.field().value).toBe("");
  expect(JSON.stringify(disk.books.get(scope))).not.toContain("Still missing");
});

it("deletes all change notes for a finished job even with its card closed", async () => {
  const f = await review();
  await enter(f.field(), "First draft");
  await f.show(undefined, 2);
  await enter(f.field(), "Second draft");
  await f.show("another");
  await enter(f.field(), "Leave me");
  expect(JSON.stringify(disk.books.get(scope) ?? {})).toContain("First draft");
  await f.show(undefined, 2, "buyer", true);
  expect(JSON.stringify(disk.books.get(scope))).not.toMatch(/First draft|Second draft/);
  await f.show("another");
  expect(f.field().value).toBe("Leave me");
});

it.each(["post", "hire"])("shows changed %s costs even if the total stays the same", async kind => {
  const f = await browser();
  const post = kind === "post";
  const panel = post ? await f.openSolPost() : await f.hire(0);
  const send = f.call.getMockImplementation()!;
  const ids: string[] = [];
  f.call.mockImplementation(async (method, params) => {
    const reply = await send(method, params);
    if (reply.ok && (method.startsWith("wallet.quote") || method === "approvals.outcome")) {
      const { approval } = reply.result as { approval: import("../src/vendor/agenc-wallet/types.js").ApprovalView };
      if (method.startsWith("wallet.quote")) ids.push(approval.id);
      if (ids.length > 1) {
        approval.networkFees = { usdCents: 6, lamports: "600000" };
        approval.retainedRent = { usdCents: 3, lamports: "300000" };
        approval.terms!.reviewWindowSecs += 3600;
        if (!post) approval.fromMain = { usdCents: 0, lamports: "0" };
      }
    }
    return reply;
  });
  await enter(panel.querySelector("textarea")!, "Review these figures");
  if (post) await enter(panel.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  const button = () => panel.querySelector(".market-button-primary")!;
  const old = button();
  await click(buttonNamed(f.dom, "Refresh quote")!);
  await tick();
  expect(ids).toHaveLength(2);
  expect(panel.querySelector("textarea")!.value).toBe("Review these figures");
  expect(panel.textContent).toMatch(/costs changed/i);
  expect(panel.textContent).toMatch(/deadline changed/i);
  if (!post) expect(panel.textContent).toMatch(/payer changed/i);
  await click(old);
  expect(f.decisions()).toHaveLength(0);
  await click(button());
  expect(f.decisions()).toEqual([["approvals.decide", { approvalId: ids[1], approve: true }]]);
});

it.each(["post", "hire"])("removes a %s shortfall when the quoted balance is funded without buying again", async kind => {
  const f = await browser();
  const post = kind === "post";
  const panel = post ? await f.openSolPost() : await f.hire(0);
  await enter(panel.querySelector("textarea")!, "Wait for funding");
  if (post) await enter(panel.querySelector(".market-dollar")!.querySelector("input")!, "4");
  await tick();
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => method === "approvals.decide"
    ? { ok: false, error: { code: "NOT_ENOUGH_MONEY", message: "Add money." } } : send(method, params));
  await click(panel.querySelector(".market-button-primary")!);
  expect(panel.textContent).toContain("Add money.");
  await f.open(scope, true, "5000000");
  expect(panel.textContent).toContain("Add money.");
  await f.open(scope, true, "80000000");
  expect(panel.textContent).not.toContain("Add money.");
  expect(panel.querySelector("textarea")!.value).toBe("Wait for funding");
  expect(f.decisions()).toHaveLength(1);
});

it("says what is offered before it asks for the brief, also with an empty balance", async () => {
  const f = await browser();
  await f.open(scope, true, "0");
  const form = await f.hire(0);
  const fields = form.children;
  const brief = form.querySelector(".market-textarea")!;
  expect(fields.indexOf(form.querySelector(".market-service-details")!)).toBeGreaterThanOrEqual(0);
  expect(fields.indexOf(form.querySelector(".market-service-details")!)).toBeLessThan(fields.indexOf(form.querySelector(".market-provider")!));
  expect(fields.indexOf(form.querySelector(".market-provider")!)).toBeLessThan(fields.indexOf(brief));
});
