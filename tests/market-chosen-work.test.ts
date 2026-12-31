import { whenWords } from "../src/renderer/src/components/market/plainWords.js";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import type { AgentView, JobView, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { keepOpenJobs, resetOpenJobsMemoryForTest, type KeptWorkPage } from "../src/renderer/src/components/market/openJobsMemory.js";
import { emptyOpenJobsLine } from "../src/renderer/src/components/market/workPages.js";
import { marketWaitingCount } from "../src/renderer/src/market.js";
import { MarketApprovalToast } from "../src/renderer/src/components/market/MarketApprovalToast.js";
import { MarketWorkerJobs, WorkApproval } from "../src/renderer/src/components/market/MarketWorkerJobs.js";
import { workForChat, workQuoteForChat } from "../src/main/market/marketWork.js";
import type { WorkerSetupCard } from "../src/shared/market.js";

const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const small = money("5000", 0.05);
const quote: WorkerQuote = {
  id: "work_1", agentId: "worker", action: "claim", charge: small, dailyRemaining: money("50000000", 500), expiresAt: 1800000000000,
  flows: [{ label: "Network fee", from: "worker-address", to: "Network", amount: small }],
  balances: [{ account: "worker-address", net: money("-5000", -0.05) }],
  job: { task: "task", title: "A contest", brief: "Complete verified payload", direct: false, selectionDeadline: 1800172800,
    buyer: "buyer-address", worker: "worker-address", treasury: "treasury-address", futureRent: small, contest: true,
    modelBudgetCents: 50, request: "Full description", criteria: ["Final criterion"], deadline: 1800000000, reward: money("50000000", 500),
    payout: money("49000000", 490), deposit: small, rent: small, recordRent: small, feeReserve: small, networkFee: small,
    depositReturns: null, reviewSeconds: 3600, releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null,
    preview: null, canSubmit: false, canRelease: false },
};
it("shows a chosen quote in the sidebar and app-wide card and directs the owner to its terms", () => {
  expect(marketWaitingCount({ approvals: [], offerAsks: [], workAsks: [quote], deliveries: 2 })).toBe(3);
  const toast = renderToStaticMarkup(createElement(MarketApprovalToast, { approvals: [], workAsks: [quote], onDecide: async () => {}, onOpenMarket() {} }));
  expect(toast).toContain("A contest");
  expect(toast).toContain("Review all terms in Market");
});
it("shows the same contest recipients, deadline, contingent payout, cost threshold and full brief in both surfaces", () => {
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote, name: "Agent", refresh() {}, onNotice() {} }));
  for (const words of ["treasury-address", "Winner selection ends", "Prize after fees if selected", "its last step can go a little over",
    "worker-address to Network", "Your agent to Network", 'data-lamports="-5000"', "Full description", "Final criterion", "Complete verified payload"]) expect(card).toContain(words);
  const chat = workForChat(quote.job);
  // The parties are named, never given as raw addresses (rt11-b).
  expect(JSON.stringify(chat)).not.toMatch(/treasury-address|worker-address|buyer-address/);
  expect(chat).toMatchObject({ verified_brief: "Complete verified payload", acceptance: ["Final criterion"],
    selection_deadline: new Date(1800172800000).toISOString() });
  // Agents get dollars only (real test 6 B 3).
  expect(JSON.stringify(chat)).not.toMatch(/lamports/);
  expect(chat.settlement).toMatch(/Without a delivery it goes to the treasury/);
  expect(chat.model_cost_terms).toMatch(/can cost more/);
  expect(chat).not.toHaveProperty("release_deposit_goes_to");
  expect(card).not.toContain("Deposit return window ends");
});
it("tells a chat that the offline room cannot do a job before it proposes the claim", () => {
  const offlineBlocker = "The room is offline and cannot publish a GitHub pull request.";
  expect(workForChat({ ...quote.job, offlineBlocker })).toMatchObject({ task: "task", room_limit: offlineBlocker });
  expect(workQuoteForChat({ ...quote, job: { ...quote.job, offlineBlocker } })).toMatchObject({ job: { room_limit: offlineBlocker } });
  for (const known of [undefined, null]) expect(workForChat({ ...quote.job, offlineBlocker: known })).not.toHaveProperty("room_limit");
});
it("explains when the connected service lacks the picker", () => {
  expect(renderToStaticMarkup(createElement(MarketWorkerJobs, { agents: [], supported: false, refresh() {} }))).toContain("Choosing work needs a Market update.");
});

it("names the open jobs list and options and lets the keyboard change agents or cancel", async () => {
  const { window, document } = installMiniDom();
  window.agenc = { timeline: true, platform: "darwin" };
  vi.stubGlobal("getComputedStyle", () => ({ width: "200px", height: "64px" }));
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  const agent = (name: string, enabled: boolean) => ({
    id: name, name, address: name, balance: small, earn: { enabled, retired: false },
  } as AgentView);
  const key = (name: string) => act(async () => {
    document.activeElement.dispatchEvent(new MiniEvent("keydown", { key: name }));
  });
  try {
    await act(async () => root.render(createElement(MarketWorkerJobs, {
      supported: true, agents: [agent("Writer", true), agent("Editor", false)], refresh() {},
    })));
    const trigger = document.querySelector('[role="combobox"][aria-label="Agent for open jobs"]')!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    trigger.focus();
    await key("ArrowDown");
    const menu = document.querySelector('[role="listbox"][aria-label="Agent for open jobs"]')!;
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(menu.getAttribute("id"));
    const options = menu.querySelectorAll('[role="option"]');
    expect(options.map(o => [o.getAttribute("aria-label"), o.getAttribute("aria-selected")]))
      .toEqual([["Writer", "true"], ["Editor", "false"]]);
    expect(menu.querySelector(".select-check")?.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(options[0]);
    await key("End");
    expect(document.activeElement).toBe(options[1]);
    expect(options[1]!.getAttribute("tabindex")).toBe("0");
    expect(options[1]!.getAttribute("aria-selected")).toBe("false");
    await key("Escape");
    expect(document.activeElement).toBe(trigger);
    expect(trigger.textContent).toContain("Writer");
    await key("ArrowDown");
    await key("ArrowDown");
    await key("Enter");
    expect(document.activeElement).toBe(trigger);
    expect(trigger.textContent).toContain("Editor");
    expect(document.body.textContent).toContain("Set up to take work");
    await key("ArrowUp");
    expect(document.activeElement.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement.getAttribute("aria-label")).toBe("Editor");
    await key("Home");
    await key(" ");
    expect(trigger.textContent).toContain("Writer");
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the agent chosen for open jobs on the way through other lists and chats, and falls back when it is gone", async () => {
  const { window, document } = installMiniDom();
  window.agenc = { timeline: true, platform: "darwin" };
  vi.stubGlobal("getComputedStyle", () => ({ width: "200px", height: "64px" }));
  const { createRoot } = await import("react-dom/client");
  const agent = (name: string, retired = false) => ({ id: name, name, address: name, balance: small, earn: { enabled: false, retired } } as AgentView);
  const all = [agent("Writer"), agent("Editor"), agent("Reader")];
  resetOpenJobsMemoryForTest();
  // Every visit is a new mount: another list or a chat takes this part off the page.
  const visit = async (agents: AgentView[], choose?: string) => {
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    await act(async () => root.render(createElement(MarketWorkerJobs, { supported: true, agents, refresh() {} })));
    const trigger = document.querySelector('[role="combobox"][aria-label="Agent for open jobs"]')!;
    if (choose) {
      await act(async () => { trigger.dispatchEvent(new MiniEvent("click")); });
      const option = document.querySelectorAll('[role="option"]').find(o => o.getAttribute("aria-label") === choose)!;
      await act(async () => { option.dispatchEvent(new MiniEvent("click")); });
    }
    const shown = trigger.textContent;
    await act(async () => root.unmount());
    return shown;
  };
  try {
    expect(await visit(all)).toContain("Writer");
    expect(await visit(all, "Editor")).toContain("Editor");
    expect(await visit(all)).toContain("Editor");
    // The order in which the wallet names the agents does not matter.
    expect(await visit([all[2]!, all[1]!, all[0]!])).toContain("Editor");
    expect(await visit([all[0]!, all[2]!])).toContain("Writer");
    expect(await visit([all[0]!, agent("Editor", true), all[2]!])).toContain("Writer");
    expect(await visit(all, "Reader")).toContain("Reader");
    expect(await visit(all)).toContain("Reader");
  } finally {
    resetOpenJobsMemoryForTest();
    vi.unstubAllGlobals();
  }
});

it("keeps a pending setup and its refusal with the agent that requested it", async () => {
  const { window, document } = installMiniDom();
  const first = Promise.withResolvers<unknown>();
  const calls: string[] = [];
  window.agenc = { timeline: true, marketCall: async (method: string, params: { agentId: string }) => {
    if (method !== "work.setupRequest") throw Error(method);
    calls.push(params.agentId);
    return calls.length === 1 ? first.promise : { ok: true, result: null };
  } };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  const agents = ["Writer", "Editor"].map(id => ({ id, name: id, address: id, balance: small, earn: { enabled: false } } as AgentView));
  const draw = (start: number) => act(async () => root.render(createElement(MarketWorkerJobs, {
    supported: true, agents: agents.slice(start), refresh() {},
  })));
  const setup = () => document.querySelectorAll("button").find(b => b.textContent === "Set up to take work")!;
  resetOpenJobsMemoryForTest();
  try {
    await draw(0);
    await act(async () => { setup().dispatchEvent(new MiniEvent("click")); });
    await draw(1);
    expect(setup().hasAttribute("disabled")).toBe(false);
    await act(async () => { first.resolve({ ok: false, error: { code: "NOT_ALLOWED", message: "Writer cannot start." } }); });
    expect(document.body.textContent).not.toContain("Writer cannot start.");
    await act(async () => { setup().dispatchEvent(new MiniEvent("click")); });
    expect(calls).toEqual(["Writer", "Editor"]);
  } finally {
    await act(async () => root.unmount());
    resetOpenJobsMemoryForTest();
    vi.unstubAllGlobals();
  }
});

it("offers no second setup while the approved one is carried out, only for the agent it belongs to", async () => {
  const { document } = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  const agent = (id: string) => ({ id, name: id, address: id, balance: small, earn: { enabled: false } } as AgentView);
  const card = (preparing?: boolean) => ({ agentId: "Writer", preparing } as unknown as WorkerSetupCard);
  const button = async (id: string, setups: WorkerSetupCard[]) => {
    await act(async () => root.render(createElement(MarketWorkerJobs, { supported: true, agents: [agent(id)], setups, refresh() {} })));
    const found = document.querySelectorAll("button").find(b => /^(Set up to take work|Setting up…)$/.test(b.textContent))!;
    return [found.textContent, found.hasAttribute("disabled")];
  };
  resetOpenJobsMemoryForTest();
  try {
    expect(await button("Writer", [])).toEqual(["Set up to take work", false]);
    expect(await button("Writer", [card()])).toEqual(["Set up to take work", false]);
    expect(await button("Writer", [card(true)])).toEqual(["Setting up…", true]);
    expect(await button("Editor", [card(true)])).toEqual(["Set up to take work", false]);
  } finally {
    await act(async () => root.unmount());
    resetOpenJobsMemoryForTest();
    vi.unstubAllGlobals();
  }
});

it("leaves a job out of the kept list once this person's agent has taken it, until it is given back", async () => {
  const { window, document } = installMiniDom();
  window.agenc = { timeline: true, platform: "darwin" };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  const agent = (id: string) => ({ id, name: id, address: `${id}-address`, balance: small, balanceKnown: true,
    earn: { enabled: true, retired: false, chooseOpenJobs: true } } as unknown as AgentView);
  const row = (task: string, contest: boolean) => ({ ...quote.job, task, title: `Job ${task}`, contest });
  const page = { jobs: [row("single", false), row("contest", true), row("other", false)], next: null, held: null };
  const taken = (task: string, status: string, agentId = "writer") => ({ id: `earn_${agentId}_${task}`, role: "working", agentId, task, status } as JobView);
  resetOpenJobsMemoryForTest();
  for (const id of ["writer", "editor"])
    keepOpenJobs(agent(id), { page: page as unknown as KeptWorkPage, eligibility: "", short: undefined, address: "", balanceRead: null });
  const shown = async (id: string, working: JobView[]) => {
    await act(async () => root.render(createElement(MarketWorkerJobs, { key: id, supported: true, agents: [agent(id)], working, refresh() {} })));
    return document.querySelectorAll("article").map((job) => job.querySelector("strong")!.textContent);
  };
  try {
    expect(await shown("writer", [])).toEqual(["Job single", "Job contest", "Job other"]);
    // Typing in the address field does not change the list or the agent's history.
    let reads = 0;
    const history = Array.from({ length: 500 }, (_, i) => ({
      ...taken("past-" + i, "paid"), get task() { reads++; return "past-" + i; },
    }));
    const before = await shown("writer", history);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    const input = document.querySelector('input[aria-label="Task address"]')!;
    for (const value of ["a", "ab", "abc"]) {
      await act(async () => {
        input.value = value;
        input.dispatchEvent(new MiniEvent("input"));
      });
    }
    expect(reads).toBe(0);
    expect(before).toContain("Job single");
    expect(await shown("writer", [...history, taken("single", "paid")])).toEqual(["Job contest", "Job other"]);
    // Every state in which the claim is this agent's, from the take to the payment.
    for (const status of ["starting", "working", "delivered", "changes_requested", "in_review", "paid", "problem"]) {
      expect(await shown("writer", [taken("single", status), taken("contest", status)]), status).toEqual(["Job other"]);
    }
    // Given back, or never taken: it can be open again, and the list as it was read decides.
    for (const status of ["refunded", "failed", "declined"])
      expect(await shown("writer", [taken("single", status)]), status).toEqual(["Job single", "Job contest", "Job other"]);
    // A job for one worker is gone for the person's other agents too. A contest goes on for them.
    expect(await shown("editor", [taken("single", "working"), taken("contest", "working")])).toEqual(["Job contest", "Job other"]);
    // With nothing left the list says so instead of showing an empty space.
    expect(await shown("writer", ["single", "contest", "other"].map((task) => taken(task, "paid")))).toEqual([]);
    expect(document.querySelectorAll("button").map((button) => button.textContent)).not.toContain("Review claim");
    expect(document.body.textContent).toContain(emptyOpenJobsLine("", agent("writer")));
  } finally {
    await act(async () => root.unmount());
    resetOpenJobsMemoryForTest();
    vi.unstubAllGlobals();
  }
});

it("labels both sets of transfers on the release card and in chat", () => {
  const end = 1800000000;
  const notice = `If the release lands at or before ${new Date(end * 1000).toISOString()}, the worker (worker-address) gets the deposit. If it lands later, the buyer (buyer-address) gets it.`;
  const deposit = money("5000000", 50);
  const flow = { label: "Claim deposit returned or paid", from: "claim-address", to: "worker-address", amount: deposit };
  const release: WorkerQuote = { ...quote, action: "release", flows: [flow], balances: [{ account: flow.to, net: money("7298760", 72.99) }],
    job: { ...quote.job, contest: false, deposit, releaseBy: end, canRelease: true, releaseWindow: {
      phase: "early", pauseAt: end - 600, resumeAt: end + 1, lateRecipient: "buyer-address", notice,
    } }, afterWindow: { flows: [{ ...flow, to: "buyer-address" }], balances: [
      { account: "buyer-address", net: deposit }, { account: flow.to, net: money("2298760", 22.99) },
    ] } };
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote: release, name: "Worker", refresh() {}, onNotice() {} }));
  // Market says the window in local words and the parties as who they are (real test 3); the chat keeps the wallet's exact notice.
  expect(card).not.toContain("at or before");
  expect(card).not.toContain(new Date(end * 1000).toISOString());
  for (const words of ["Give it back by ", "After that the buyer gets it, as if nothing had been delivered.", "Buyer: buyer-address", "<h4>If it is given back in time</h4>", "<h4>If it is given back too late</h4>",
    "claim-address to buyer-address", "claim-address to worker-address", "Job account to Buyer", "Job account to Your agent",
    'data-lamports="2298760"', 'data-lamports="7298760"']) expect(card).toContain(words);
  // The addresses and exact sums stand once, at the end, for both ways it can go.
  expect(card.match(/<summary>Addresses and exact sums<\/summary>/g)).toHaveLength(1);
  const end_ = card.slice(card.indexOf("<summary>Addresses and exact sums</summary>"));
  for (const words of ["If it is given back in time:", "Deposit, 0.005 SOL: claim-address to worker-address", "If it is given back too late:",
    "Deposit, 0.005 SOL: claim-address to buyer-address", "Buyer: buyer-address"]) expect(end_).toContain(words);
  const chat = workQuoteForChat(release);
  expect(chat.job).not.toHaveProperty("release_deposit_goes_to");
  expect(chat).toMatchObject({ job: { release_terms: `If the release lands at or before ${new Date(end * 1000).toISOString()}, the worker gets the deposit. If it lands later, the buyer gets it.` },
    landing_within_return_window: { transfers: [expect.objectContaining({ from: "a job account", to: "your agent" })] },
    landing_after_return_window: { transfers: [expect.objectContaining({ to: "the buyer" })] },
  });
  expect(JSON.stringify(chat)).not.toMatch(/-address/);
});

it("names the overdue job, who gets its deposit and what comes back in Market and chat", () => {
  const cleanup: WorkerQuote = { ...quote, action: "release", job: { ...quote.job,
    cleanup: true, cleanupRecipient: quote.job.treasury, canRelease: true } };
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote: cleanup, name: "Worker", refresh() {}, onNotice() {} }));
  for (const words of ["Close overdue job", "Treasury<details><summary>Details</summary>treasury-address</details>",
    "This job is over for your agent. Its deposit goes to the treasury. Closing it brings back the rest."]) expect(card).toContain(words);
  expect(workForChat(cleanup.job)).toMatchObject({ claim_expired: true, cleanup_action: "release",
    cleanup_rent_goes_to: "your agent", cleanup_deposit_goes_to: "the marketplace treasury" });
});

it("names the network fee and what is held once on the Market work card (rt14-a, rt14-c bug 3)", () => {
  const claim: WorkerQuote = { ...quote, flows: [...quote.flows, { label: "Claim rent", from: "worker-address", to: "claim-address", amount: small }] };
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote: claim, name: "Agent", refresh() {}, onNotice() {} }));
  // Once in the open, and once more beside its addresses at the end.
  const open = card.replace(/<details>.*?<\/details>/gs, "");
  expect(open.match(/network fee(?!s)/gi)).toHaveLength(1);
  expect(open.match(/Held until the job is over/g)).toHaveLength(1);
  expect(card.match(/network fee(?!s)/gi)).toHaveLength(2);
  expect(card.match(/Held until the job is over/g)).toHaveLength(2);
  expect(card).not.toContain("Claim rent");
});

it("shows the signed delivery time in a seller's quote and keeps buyer instructions out of it", () => {
  const deliverable = "Put the complete result in your submission. The buyer reads exactly what you submit. Deliver by 2027-01-15T08:00:00.000Z. The buyer has 3600 seconds to review the submission. The escrow deadline is 3600 seconds after funding.";
  const job = { ...quote.job, contest: false, listing: "service", deadline: 1800000305, brief: JSON.stringify({ deliverables: [deliverable] }) };
  expect(workForChat(job).deliver_by).toBe("2027-01-15T08:00:00.000Z");
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote: { ...quote, job }, name: "Agent", refresh() {}, onNotice() {} }));
  expect(card).toContain(whenWords(1800000000000));
  expect(card).not.toContain(whenWords(1800000305000));
  const limited = deliverable.replace(" The escrow", " Workers need reputation of at least 5000 and capability mask 1. The escrow");
  expect(workForChat({ ...job, brief: JSON.stringify({ deliverable: limited }) }).deliver_by).toBe("2027-01-15T08:00:00.000Z");
  expect(workForChat({ ...job, brief: JSON.stringify({ instructions: deliverable }) }).deliver_by).toBe("2027-01-15T08:05:05.000Z");
});
