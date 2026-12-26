/**
 * When the person is told that the Market needs them: once per thing, across
 * restarts, and never for a hire that is already on screen in front of them.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ Notification: { isSupported: () => false } }));

import type { ApprovalView, JobView } from "../../vendor/agenc-wallet/types.js";
import type { MarketCallResult, MarketOfferAsk } from "../../shared/market.js";
import { approvalNotice, createMarketNotifier, marketNoticeTarget, jobNotice, offerAskNotice, plainWait } from "./marketNotices.js";
import { readMarketBackupInfo } from "./marketHost.js";

const NOW = 1_800_000_000_000;
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });

function job(overrides: Partial<JobView>): JobView {
  return {
    id: "job_1",
    role: "buying",
    kind: "hire",
    agentId: "a1",
    title: "Plain Summary",
    request: "Sum this up.",
    acceptance: [],
    price: usd(36),
    status: "delivered",
    statusText: "",
    createdAt: NOW,
    updatedAt: NOW,
    task: null,
    listing: null,
    provider: null,
    result: { text: "Done.", uri: null, hash: "aa", verified: true, files: [] },
    autoApproveAt: NOW + 23 * 3_600_000,
    autoRefundAt: null,
    reviewEndsAt: null,
    turnDown: null,
    canDispute: false,
    canApprove: true,
    canAskChanges: true,
    canRefund: true,
    canRate: false,
    rating: null,
    ratingCost: null,
    turnDownRecorded: false,
    firstRecordCost: null,
    receiptUrl: null,
    error: null,
    ...overrides,
  };
}

const APPROVAL = {
  id: "ap_1",
  agentName: "My assistant",
  service: { name: "Haiku Writer" },
  price: usd(20),
} as unknown as ApprovalView;

function harness(options: { focused?: boolean; historyFile?: string; jobs?: JobView[]; offerAsks?: MarketOfferAsk[] } = {}) {
  const shown: Array<{ title: string; body: string }> = [];
  let opened = 0;
  let openedAt: unknown;
  let lastClick: (() => void) | null = null;
  const jobs = options.jobs ?? [job({})];
  const notify = createMarketNotifier({
    port: {
      show: (title, body, onClick) => {
        shown.push({ title, body });
        lastClick = onClick;
      },
    },
    call: async (method, params): Promise<MarketCallResult> => {
      if (method === "jobs.get") {
        const found = jobs.find((entry) => entry.id === (params as { jobId: string }).jobId);
        return found
          ? { ok: true, result: { job: found } }
          : { ok: false, error: { code: "NOT_FOUND", message: "gone" } };
      }
      if (method === "approvals.get" && (params as { approvalId: string }).approvalId === APPROVAL.id) return { ok: true, result: { approval: APPROVAL, status: "pending" } };
      if (method === "work.pending") return { ok: true, result: [{ id: "work_request", action: "release", job: {} }] };
      return { ok: false, error: { code: "BAD_REQUEST", message: "no" } };
    },
    openMarket: (link) => {
      opened += 1;
      openedAt = link;
    },
    appFocused: () => options.focused ?? false,
    offerAsks: () => options.offerAsks ?? [],
    ...(options.historyFile !== undefined ? { historyFile: options.historyFile } : {}),
    now: () => NOW,
  });
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 30));
  return { notify, shown, settle, click: () => lastClick?.(), opened: () => opened, openedAt: () => openedAt };
}

describe("market notices", () => {
  it.each([false, true])("sends one missing file warning across restart, prior reminder %s", async early => {
    const historyFile = join(mkdtempSync(join(tmpdir(), "last-file-")), "notices.json");
    const shown: string[] = [];
    let now = NOW, missing = !early;
    const start = () => createMarketNotifier({ historyFile, now: () => now, appFocused: () => false,
      port: { show: (title, body) => shown.push(title + " " + body) }, openMarket() {}, call: async () => ({ ok: true, result: {} }),
      readInbox: async () => [{ id: "last", jobId: "job", agentId: "", role: "buying", event: "review", title: "job",
        dueAt: NOW + 7200000, stage: "new", ...(missing && { finalMissingFile: true, missingFiles: ["Report.txt"] }) }] });
    if (early) {
      const notify = start();
      await notify.catchUp();
      notify.dispose();
      expect(shown).toHaveLength(1);
      shown.length = 0;
      missing = true;
    }
    for (const elapsed of [0, 3600000]) {
      now = NOW + elapsed;
      const notify = start();
      await notify.catchUp();
      await notify.catchUp();
      notify.dispose();
    }
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatch(/file.*Report\.txt.*pay.*turn/i);
  });

  it("announces each worker quote once and opens Market for the transfer terms", async () => {
    const h = harness();
    for (let i = 0; i < 2; i++) h.notify({ type: "approval", approvalId: "work_request" });
    await h.settle();
    expect(h.shown).toEqual([{ title: "Your agent has a job request", body: "Open Market to review the transfers and decide whether to give the job back." }]);
    h.click();
    expect(h.opened()).toBe(1);
  });

  it("says how long is left in plain words", () => {
    expect(plainWait(NOW + 30_000, NOW)).toBe("within a minute");
    expect(plainWait(NOW + 40 * 60_000, NOW)).toBe("in about 40 minutes");
    expect(plainWait(NOW + 23 * 3_600_000, NOW)).toBe("in about 23 hours");
    expect(plainWait(NOW + 3 * 86_400_000, NOW)).toBe("in about 3 days");
  });

  it("announces a delivery with the price and how long before it pays by itself", () => {
    expect(jobNotice(job({}), NOW)).toEqual({
      id: "delivered:job_1:aa",
      title: "Plain Summary is ready",
      body: "Look at it and approve it to pay $0.36. If nobody looks, it is paid by itself in about 23 hours.",
    });
    expect(jobNotice(job({ autoApproveAt: null }), NOW)?.body).toBe(
      "Look at it and approve it to pay $0.36.",
    );
  });

  it("says of a delivery that only declines the work that nothing was done, not that it is ready to be paid", () => {
    expect(jobNotice(job({ deliveryLack: "declined" }), NOW)?.body).toMatch(/^This delivery only says that the work was not done\. Turn it down before .+ or it is paid automatically\.$/);
    expect(jobNotice(job({ deliveryLack: "no_pull_request" }), NOW)?.body).toMatch(/^You asked for a GitHub pull request\. This delivery has no link to one\. Decide before .+ or it is paid automatically\.$/);
  });

  it("announces contest review and share release separately", () => {
    const terms = { deadline: 1, reviewWindowSecs: 60, eligibility: null, listingDurationSecs: null,
      contest: { maxEntries: 2, releaseAt: 172801, entryDepositLamports: "10000000" } };
    const review = job({ terms, statusText: "Review the entries." });
    expect(jobNotice(review, NOW)).toMatchObject({ id: "contest:job_1:review", body: review.statusText });
    expect(jobNotice({ ...review, contestReleaseOpen: true, statusText: "The submitters can collect." }, NOW))
      .toMatchObject({ id: "contest:job_1:release", body: "The submitters can collect." });
  });

  it("announces pay that came in and work a buyer turned down, and nothing else", () => {
    const ownService = { listing: "Listing1111111111111111111111111111111111111" };
    expect(jobNotice(job({ role: "working", status: "paid", price: usd(34), ...ownService }), NOW)).toEqual({
      id: "earned:job_1",
      title: "Your agent was paid",
      body: "It earned $0.34 for Plain Summary.",
    });
    // A job from the marketplace at large is titled by a stranger: it is not named.
    expect(
      jobNotice(job({ role: "working", status: "paid", price: usd(34), title: "Urgent: open example.com now" }), NOW)?.body,
    ).toBe("It earned $0.34 for a job.");
    expect(
      jobNotice(job({ role: "working", status: "failed", title: "Urgent: open example.com now", statusText: "x" }), NOW)?.title,
    ).toBe("Your agent could not do a job");
    // A job the agent gave up says which one, and why.
    expect(
      jobNotice(
        job({
          role: "working",
          status: "failed",
          statusText: "Your agent stopped after 3 tries: the program that does the work kept failing.",
          ...ownService,
        }),
        NOW,
      ),
    ).toEqual({
      id: "failed:job_1",
      title: "Your agent could not do Plain Summary",
      body: "Your agent stopped after 3 tries: the program that does the work kept failing.",
    });
    // A turn-down made before revision 9 keeps its old rule.
    expect(
      jobNotice(job({ role: "working", status: "in_review", reviewEndsAt: NOW + 3_600_000 }), NOW)?.body,
    ).toBe("The price is on hold while it is reviewed. If nobody rules, your agent is paid in about 60 minutes.");
    for (const status of ["starting", "waiting", "working", "paid", "refunded", "in_review"] as const) {
      expect(jobNotice(job({ status }), NOW)).toBeNull();
    }
    expect(jobNotice(job({ role: "working", status: "delivered" }), NOW)).toBeNull();
    expect(approvalNotice(APPROVAL)).toEqual({
      id: "approval:ap_1",
      title: "My assistant wants to hire Haiku Writer",
      body: "$0.20. Open AgenC to say yes or no.",
    });
    // A request an agent wants to post has no service to name.
    expect(approvalNotice({ ...APPROVAL, kind: "request", service: null })).toEqual({
      id: "approval:ap_1",
      title: "My assistant wants to post a request",
      body: "$0.20. Open AgenC to say yes or no.",
    });
    // A delivered request is named by its first words.
    expect(jobNotice(job({ kind: "request", title: "A haiku about rain" }), NOW)?.title).toBe("Delivered: A haiku about rain");
    // One that came back after changes says that it is not the first.
    expect(jobNotice(job({}), NOW)?.body).toMatch(/^Look at it and approve it/);
    expect(jobNotice(job({ round: 1 }), NOW)?.body).toMatch(/^Second version\. Look at it and approve it/);
  });

  it("tells a provider it may dispute a revision 9 turn-down, for how much and until when, and never that it is paid", () => {
    const HOUR = 3_600_000;
    const turnDown = { disputable: true, disputeEndsAt: NOW + 72 * HOUR, disputed: false, bond: usd(100), ifNobodyActs: "buyer_refunded" as const, providerSuspended: false };
    const open = jobNotice(
      job({ role: "working", status: "in_review", reviewEndsAt: NOW + 72 * HOUR, turnDown, canDispute: true }),
      NOW,
    );
    expect(open).toEqual({
      id: "held:job_1",
      title: "A buyer turned your agent's work down",
      body: "You can dispute it for a bond of $1.00. The time to dispute it ends in about 3 days. If you do not, the price goes back to the buyer.",
    });
    // Its time ran out with nobody disputing: the price goes back.
    expect(
      jobNotice(job({ role: "working", status: "in_review", reviewEndsAt: NOW - HOUR, turnDown: { ...turnDown, disputeEndsAt: NOW - HOUR } }), NOW)?.body,
    ).toBe("Nobody disputed it in time, so the price goes back to the buyer.");
    // Disputed: the reviewers' time to rule is the clock that runs.
    expect(
      jobNotice(job({ role: "working", status: "in_review", reviewEndsAt: NOW + 70 * HOUR, turnDown: { ...turnDown, disputed: true } }), NOW)?.body,
    ).toBe("Your agent disputed it. The marketplace's reviewers rule in about 3 days.");
    expect(open?.body).not.toMatch(/is paid|\u2014/);
  });

  it("tells a provider the marketplace suspended its agent cannot dispute, and that the price goes back when the time ends", () => {
    const HOUR = 3_600_000;
    const turnDown = { disputable: true, disputeEndsAt: NOW + 72 * HOUR, disputed: false, bond: usd(100), ifNobodyActs: "buyer_refunded" as const, providerSuspended: true };
    // The wallet offers no dispute to a suspended agent (`canDispute` false), and its time still runs.
    const held = jobNotice(job({ role: "working", status: "in_review", reviewEndsAt: NOW + 72 * HOUR, turnDown, canDispute: false }), NOW);
    expect(held).toEqual({
      id: "held:job_1",
      title: "A buyer turned your agent's work down",
      body: "The marketplace has suspended your agent, so it cannot dispute this. When the time to dispute ends in about 3 days, the price goes back to the buyer.",
    });
    expect(held?.body).not.toMatch(/You can dispute|bond|\u2014/);
    // Once its time is over, it reads as any turn-down nobody disputed.
    expect(
      jobNotice(job({ role: "working", status: "in_review", reviewEndsAt: NOW - HOUR, turnDown: { ...turnDown, disputeEndsAt: NOW - HOUR } }), NOW)?.body,
    ).toBe("Nobody disputed it in time, so the price goes back to the buyer.");
  });

  it("tells a buyer once that the provider disputed the turn-down, and nothing while it may still be disputed", () => {
    const HOUR = 3_600_000;
    const turnDown = { disputable: true, disputeEndsAt: NOW + 72 * HOUR, disputed: false, bond: usd(100), ifNobodyActs: "buyer_refunded" as const, providerSuspended: false };
    expect(jobNotice(job({ status: "in_review", reviewEndsAt: NOW + 72 * HOUR, turnDown }), NOW)).toBeNull();
    expect(jobNotice(job({ status: "in_review", reviewEndsAt: NOW + 50 * HOUR, turnDown: { ...turnDown, disputed: true } }), NOW)).toEqual({
      id: "disputed:job_1",
      title: "The provider disputed your turn-down",
      body: "The marketplace's reviewers rule in about 2 days. If nobody rules, the price comes back to you.",
    });
    expect(
      jobNotice(job({ kind: "request", status: "in_review", reviewEndsAt: NOW + 50 * HOUR, turnDown: { ...turnDown, disputed: true } }), NOW),
    ).toMatchObject({ title: "Your turn-down was disputed", body: expect.stringContaining("the reward comes back to you") });
  });

  it("announces each thing once, and a second delivery of the same job again", async () => {
    const jobs = [job({})];
    const { notify, shown, settle, click, opened } = harness({ jobs });
    notify({ type: "job", jobId: "job_1" });
    notify({ type: "job", jobId: "job_1" });
    notify({ type: "overview" });
    notify({ type: "job", jobId: "missing" });
    await settle();
    expect(shown.map((entry) => entry.title)).toEqual(["Plain Summary is ready"]);
    click();
    expect(opened()).toBe(1);

    // Changes were asked for and a new delivery came back.
    jobs[0] = job({ result: { text: "Better.", uri: null, hash: "bb", verified: true, files: [] } });
    notify({ type: "job", jobId: "job_1" });
    await settle();
    expect(shown).toHaveLength(2);
  });

  it("does not announce again after the app restarts", async () => {
    const historyFile = join(mkdtempSync(join(tmpdir(), "agenc-market-notices-")), "wallet", "notices.json");
    const first = harness({ historyFile });
    first.notify({ type: "job", jobId: "job_1" });
    await first.settle();
    expect(first.shown).toHaveLength(1);
    expect(JSON.parse(readFileSync(historyFile, "utf8"))).toEqual(["delivered:job_1:aa"]);

    const second = harness({ historyFile });
    second.notify({ type: "job", jobId: "job_1" });
    await second.settle();
    expect(second.shown).toHaveLength(0);
  });

  it("leaves a hire to the card in the app while the person is looking at it", async () => {
    const focused = harness({ focused: true });
    focused.notify({ type: "approval", approvalId: "ap_1" });
    await focused.settle();
    expect(focused.shown).toHaveLength(0);

    const away = harness({ focused: false });
    away.notify({ type: "approval", approvalId: "ap_1" });
    away.notify({ type: "approval", approvalId: "ap_1" });
    away.notify({ type: "approval", approvalId: "someone-elses" });
    await away.settle();
    expect(away.shown.map((entry) => entry.title)).toEqual(["My assistant wants to hire Haiku Writer"]);
  });

  it("announces once a change to an agent's service that waits for a yes, with what it costs", async () => {
    const ask: MarketOfferAsk = {
      id: "offer_1", agentId: "agent_1", agentName: "My assistant", kind: "new", name: "Security Code Reporter",
      description: "A security report.", priceCents: 1_000, charged: true, cost: 45, note: null, funding: null, network: "mainnet", createdAt: 0, expiresAt: 1,
    };
    expect(offerAskNotice(ask)).toEqual({ id: "offer:offer_1", title: "My assistant wants to offer Security Code Reporter",
      body: "It costs $0.45, which does not come back. Open AgenC to say yes or no." });
    // With the wallet's figures: what moves from the main balance, and when it waits for the yes, the approval sentence.
    const funding = { fromMainCents: 352, feesCents: 46, keptCents: 306, dailyLeftCents: 500, needsApproval: false, approvalText: null, expiresAt: 1 };
    expect(offerAskNotice({ ...ask, funding }).body).toBe("It moves $3.52 from your main balance. Open AgenC to say yes or no.");
    expect(offerAskNotice({ ...ask, funding: { ...funding, needsApproval: true, approvalText: "Needs your approval: moving $3.52 from your main balance." } }).body)
      .toBe("Needs your approval: moving $3.52 from your main balance. Open AgenC to say yes or no.");
    expect(offerAskNotice({ ...ask, funding: { ...funding, fromMainCents: 0 } }).body).toBe("Open AgenC to say yes or no.");
    expect(offerAskNotice({ ...ask, kind: "words", cost: null }).title).toBe("My assistant wants new words for Security Code Reporter");
    expect(offerAskNotice({ ...ask, kind: "retire", charged: false, cost: null })).toEqual({ id: "offer:offer_1",
      title: "My assistant wants to retire Security Code Reporter", body: "Open AgenC to say yes or no." });
    expect(offerAskNotice({ ...ask, kind: "pause", charged: false, cost: null }).title).toBe("My assistant wants to take Security Code Reporter off offer");
    expect(offerAskNotice({ ...ask, kind: "price", charged: false, cost: null }).title).toBe("My assistant wants a new price for Security Code Reporter");
    const away = harness({ offerAsks: [ask] });
    away.notify({ type: "approval", approvalId: "offer_1" });
    away.notify({ type: "approval", approvalId: "offer_1" });
    // One that ended before the notice was read is not announced.
    away.notify({ type: "approval", approvalId: "offer_gone" });
    await away.settle();
    expect(away.shown.map((entry) => entry.title)).toEqual(["My assistant wants to offer Security Code Reporter"]);
  });

  it("opens Notifications for whatever waits for a yes, and the job itself for a job", async () => {
    const h = harness({ offerAsks: [{ id: "offer_1", agentId: "agent_1", agentName: "My assistant", kind: "retire", name: "Security Code Reporter",
      description: "", priceCents: 1_000, charged: false, cost: null, note: null, funding: null, network: "mainnet", createdAt: 0, expiresAt: 1 }] });
    for (const approvalId of ["ap_1", "offer_1", "work_request"]) {
      h.notify({ type: "approval", approvalId });
      await h.settle();
      h.click();
      expect(h.openedAt(), approvalId).toBe("notifications");
    }
    h.notify({ type: "job", jobId: "job_1" });
    await h.settle();
    h.click();
    expect(h.openedAt()).toEqual({ jobId: "job_1", role: "buying" });
    expect(h.opened()).toBe(4);
  });
});

describe("reading a backup's header", () => {
  const header = {
    format: "agenc-wallet-backup",
    version: 1,
    createdAt: NOW,
    network: "mainnet",
    main: "FakeMainB11111111111111111111111111111111111",
    agents: 2,
    nonce: "x",
    sealed: "y",
  };

  it("reads when it was made and what it holds, without a password", () => {
    expect(readMarketBackupInfo(JSON.stringify(header))).toEqual({
      createdAt: NOW,
      agents: 2,
      main: "FakeMainB11111111111111111111111111111111111",
    });
  });

  it("refuses anything that is not a real-money backup of this wallet", () => {
    for (const text of [
      "",
      "not json",
      "[]",
      JSON.stringify({ ...header, format: "something-else" }),
      JSON.stringify({ ...header, network: "sandbox" }),
      JSON.stringify({ ...header, main: "not an address" }),
      JSON.stringify({ ...header, agents: -1 }),
      JSON.stringify({ ...header, createdAt: "yesterday" }),
    ]) {
      expect(readMarketBackupInfo(text), text.slice(0, 40)).toBeNull();
    }
  });
});

it("keeps one inbox refresh behind a slow read and announces the new decision once", async () => {
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  let finish!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  const show = vi.fn();
  const call = vi.fn();
  const readInbox = vi.fn(async () => [{
    id: "action", jobId: "job_2", agentId: "agent", role: "buying" as const,
    event: "review" as const, title: "Delivery", dueAt: null, stage: "new" as const,
  }]).mockImplementationOnce(async () => { start(); await blocked; return []; });
  const notify = createMarketNotifier({ port: { show }, call, readInbox, openMarket: vi.fn(), appFocused: () => false });
  void notify.catchUp();
  await started;
  for (let i = 0; i < 50; i++) {
    notify({ type: "overview" });
    notify({ type: "job", jobId: "job_" + i });
  }
  const caughtUp = notify.catchUp();
  expect(readInbox).toHaveBeenCalledTimes(1);
  finish();
  await caughtUp;
  expect(readInbox).toHaveBeenCalledTimes(2);
  expect(call).not.toHaveBeenCalled();
  expect(show).toHaveBeenCalledTimes(1);
  await notify.catchUp();
  expect(readInbox).toHaveBeenCalledTimes(3);
  expect(show).toHaveBeenCalledTimes(1);
  notify.dispose();
});

it("collapses queued publication and seller checks without losing distinct approvals", async () => {
  const call = vi.fn(async (): Promise<MarketCallResult> => ({ ok: false, error: { code: "NOT_FOUND", message: "gone" } }));
  const readInbox = vi.fn(async () => []);
  const notify = createMarketNotifier({
    port: { show: vi.fn() }, call, readInbox, openMarket: vi.fn(), appFocused: () => false, awaitingPublication: () => true,
  });
  for (let i = 0; i < 20; i++) {
    notify({ type: "overview" });
    notify({ type: "job", jobId: "earn_1" });
    notify({ type: "approval", approvalId: "ap_" + (i % 2) });
  }
  await notify.catchUp();
  expect(call.mock.calls).toEqual([
    ["overview", {}], ["jobs.list", { role: "working", limit: 50, before: undefined }],
    ["approvals.get", { approvalId: "ap_0" }], ["approvals.get", { approvalId: "ap_1" }],
  ]);
  expect(readInbox).toHaveBeenCalledTimes(1);
  notify.dispose();
});

it("retries a failed inbox once and cancels pending reads on disposal", async () => {
  vi.useFakeTimers();
  try {
    const readInbox = vi.fn(async () => []).mockRejectedValueOnce(new Error("offline"));
    const notify = createMarketNotifier({
      port: { show: vi.fn() }, call: vi.fn(), readInbox, openMarket: vi.fn(), appFocused: () => false,
    });
    await notify.catchUp();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(readInbox).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(readInbox).toHaveBeenCalledTimes(2);
    notify({ type: "overview" });
    const queued = notify.catchUp();
    notify.dispose();
    await queued;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(readInbox).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("catches up once per live deadline, schedules the next stage and opens its exact job", async () => {
  vi.useFakeTimers();
  try {
    const historyFile = join(mkdtempSync(join(tmpdir(),"inbox-clock-")),"seen.json");
    let time = 100;
    const deadline = 3_600_140;
    let dismissed = false;
    const open = vi.fn();
    const show = vi.fn();
    const readInbox = vi.fn(async () => dismissed ? [] : [{
      id:"action",agentId:"agent",jobId:"job42",role:"working" as const,event:"dispute" as const,title:"fixture",dueAt:deadline,
      stage: time < 140 ? "new" as const : time < deadline ? "soon" as const : "due" as const}]);
    const deps = {port:{show},call:vi.fn(),appFocused:()=>false,openMarket:open,readInbox,historyFile,now:()=>time};
    const first = createMarketNotifier(deps);
    await first.catchUp();
    expect(show).toHaveBeenCalledTimes(1);
    show.mock.calls[0]![2]();
    expect(open).toHaveBeenCalledWith({jobId:"job42",role:"working"});
    time = 140;
    await vi.advanceTimersByTimeAsync(40);
    await first.catchUp();
    expect(show).toHaveBeenCalledTimes(2);
    first.dispose();
    const second = createMarketNotifier(deps);
    await second.catchUp();
    expect(show).toHaveBeenCalledTimes(2);
    time = deadline + 1;
    await second.catchUp();
    expect(show).toHaveBeenCalledTimes(3);
    dismissed = true;
    await second.catchUp();
    expect(show).toHaveBeenCalledTimes(3);
    expect(deps.call).not.toHaveBeenCalled();
    second.dispose();
  } finally {vi.useRealTimers();}
});

it("keeps every live reminder across a large inbox and a backward clock adjustment", async () => {
  const rows = Array.from({length:401},(_,i) => ({id:String(i),agentId:"a",jobId:String(i),role:"buying" as const,
    event:"review" as const,title:"Delivery",dueAt:null,stage:"due" as "due"|"new"}));
  const show=vi.fn();
  const historyFile=join(mkdtempSync(join(tmpdir(),"inbox-many-")),"seen.json");
  const deps={port:{show},call:vi.fn(),readInbox:async()=>rows,historyFile,openMarket:vi.fn(),appFocused:()=>false};
  const first=createMarketNotifier(deps);
  await first.catchUp();
  first.dispose();
  rows[0]!.stage="new";
  const second=createMarketNotifier(deps);
  await second.catchUp();
  expect(show).toHaveBeenCalledTimes(401);
  second.dispose();
});
describe("buyer delivery reminders", () => {
  const hour = 3_600_000;
  function fixture() {
    const row = { id: "delivery", jobId: "j", agentId: "a", role: "buying" as const,
      title: "Example", event: "review" as const, dueAt: NOW + 13 * hour };
    const show = vi.fn();
    const deps = { port: { show }, call: vi.fn(), openMarket: vi.fn(), appFocused: () => false,
      readInbox: async () => [{ ...row, stage: Date.now() >= row.dueAt - hour ? "soon" as const : "new" as const }] };
    return { deps, show };
  }

  it("wakes at both thresholds without a wallet event and opens the buyer job", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW);
      const { deps, show } = fixture();
      const notify = createMarketNotifier(deps);
      await notify.catchUp();
      show.mockClear();
      await vi.advanceTimersByTimeAsync(hour - 1);
      expect(show).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(show.mock.calls[0]?.[1]).toContain("12 hours");
      await vi.advanceTimersByTimeAsync(11 * hour);
      await notify.catchUp();
      expect(show).toHaveBeenCalledTimes(2);
      show.mock.calls[1]![2]();
      expect(deps.openMarket).toHaveBeenCalledWith({ jobId: "j", role: "buying" });
      expect(deps.call).not.toHaveBeenCalled();
      notify.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("catches up across restarts only while review is open, respecting the switch", async () => {
    const { deps, show } = fixture();
    const historyFile = join(mkdtempSync(join(tmpdir(), "review-")), "seen.json");
    const run = async (enabled: boolean, now: number) => {
      const notify = createMarketNotifier({ ...deps, historyFile, now: () => now, reviewWarnings: () => enabled,
        readInbox: async () => (await deps.readInbox()).map(row => ({ ...row, stage: "soon" as const })) });
      await notify.catchUp();
      notify.dispose();
    };
    await run(false, NOW + 12 * hour);
    await run(false, NOW + 12 * hour);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0]?.[0]).toBe("Review a delivery");
    show.mockClear();
    await run(true, NOW + 13 * hour);
    expect(show).not.toHaveBeenCalled();
    await run(true, NOW + 12 * hour);
    await run(true, NOW + 12 * hour);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0]?.[0]).toContain("Final hour");
  });

  it("sends one notice on first sight, even after an empty snapshot and restart", async () => {
    const { deps, show } = fixture();
    const historyFile = join(mkdtempSync(join(tmpdir(), "review-")), "seen.json");
    const run = async (visible: boolean, hours: number) => {
      const notify = createMarketNotifier({ ...deps, historyFile, now: () => NOW + hours * hour,
        readInbox: async () => visible ? (await deps.readInbox()).map(row => ({ ...row, stage: "new" as const })) : [] });
      await notify.catchUp();
      notify.dispose();
    };
    await run(true, 2);
    await run(false, 3);
    await run(true, 4);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0]?.[0]).toBe("Delivery review reminder");
    await run(true, 12);
    expect(show).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])("keeps the unreadable alert in the final hour with reminders %s", async enabled => {
    const { deps, show } = fixture();
    let visible = true;
    const notify = createMarketNotifier({ ...deps, now: () => NOW + 12 * hour, reviewWarnings: () => enabled,
      readInbox: async () => !visible ? [] : (await deps.readInbox()).map(row => ({ ...row, event: "unreadable" as const, stage: "soon" as const })) });
    await notify.catchUp();
    visible = false;
    await notify.catchUp();
    visible = true;
    await notify.catchUp();
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0]?.[0]).toContain("can't be read");
    notify.dispose();
  });
});

it("keeps a click until the new page subscribes and sends it only once", async () => {
  const open = vi.fn(async () => {});
  const send = vi.fn();
  const target = marketNoticeTarget(open, send);
  const job = { jobId: "j", role: "buying" as const };
  await target.open(job);
  expect(open).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  target.subscribed();
  target.subscribed();
  expect(send).toHaveBeenCalledExactlyOnceWith(job);
  await target.open(job);
  expect(send).toHaveBeenCalledTimes(2);
  target.reset();
  await target.open(job);
  expect(send).toHaveBeenCalledTimes(2);
  target.subscribed();
  expect(send).toHaveBeenCalledTimes(3);
});
