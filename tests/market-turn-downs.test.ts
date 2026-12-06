import * as reviewPane from "../src/renderer/src/components/market/JobReview.js";
import { ReviewHistory, reviewAmount } from "../src/renderer/src/components/market/JobReview.js";
/**
 * Market after revision 9 of the marketplace program.
 *
 * A turn-down of delivered work freezes the job: the provider has 72 hours to
 * dispute it, and if it does not the buyer gets the price back. A turned-down
 * job is live, not failed, and its end is a refund, never a payment. The
 * provider's person may dispute it for a bond, only after saying yes on the
 * job itself. A buyer's first cancel or turn-down starts their marketplace
 * record, and the wallet names what that costs. The network fee is the
 * wallet's figure, never one written here. A tidied job is compacted on the
 * marketplace and still reads as the finished job it was. An agent the
 * marketplace suspended cannot dispute, and the wallet signs nothing while the
 * marketplace is not on the revision it signs for.
 */
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApprovalView, JobView, Money, WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import {
  MARKET_NEEDS_UPDATE,
  MARKET_UNREACHABLE,
  MARKET_UPDATING,
  MarketError,
  jobsWaitingForPerson,
  marketCall,
  revisionGateText,
  type MarketData,
} from "../src/renderer/src/market.js";
import {
  DisputeOffer,
  MarketJobs,
  TurnDownWarning,
  isOpenJob,
  sendDispute,
  sendRefund,
  statusLabel,
  statusTone,
} from "../src/renderer/src/components/market/MarketJobs.js";
import { MarketHire, type ServiceSearch } from "../src/renderer/src/components/market/MarketHire.js";
import { CLAIM_DEPOSIT_NOTE } from "../src/renderer/src/components/market/MarketHome.js";
import { NeedsYou } from "../src/renderer/src/components/market/MarketPane.js";
import { ActionError, ApprovalCard } from "../src/renderer/src/components/market/parts.js";
import {
  deadlineText,
  disputeWarning,
  jobStatusText,
  justTurnedDown,
  moneyShortText,
  turnDownStage,
  turnDownWarning,
} from "../src/renderer/src/components/market/turnDown.js";

const NOW = Date.UTC(2026, 10, 21, 12, 0, 0);
const HOUR = 3_600_000;
/** Practice money: a dollar is 0.01 SOL. */
const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const TASK = "Task1111111111111111111111111111111111111111";
const FORBIDDEN = /\b(escrow|lamports?|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair)\b/i;

function job(overrides: Partial<JobView>): JobView {
  return {
    id: "job_1",
    role: "buying",
    kind: "hire",
    agentId: "agent_1",
    title: "Plain English Summary",
    request: "Sum this up.",
    price: usd(50),
    status: "delivered",
    statusText: "Delivered. Approve it to pay the provider.",
    createdAt: NOW - HOUR,
    updatedAt: NOW,
    task: TASK,
    listing: "PlainSummary111111111111111111111111111111",
    provider: "Provider11111111111111111111111111111111111",
    result: { text: "Three short points.", uri: null, hash: "958ae81c", verified: true, files: [] },
    autoApproveAt: NOW + 23 * HOUR,
    autoRefundAt: null,
    reviewEndsAt: null,
    turnDown: null,
    canDispute: false,
    canApprove: true,
    canAskChanges: false,
    canRefund: true,
    canRate: false,
    rating: null,
    ratingCost: null,
    turnDownRecorded: true,
    firstRecordCost: null,
    receiptUrl: null,
    error: null,
    ...overrides,
  };
}

/** A revision 9 turn-down as the wallet sends it, while the provider may still dispute it. */
const OPEN_TURN_DOWN = {
  disputable: true,
  disputeEndsAt: NOW + 72 * HOUR,
  disputed: false,
  bond: usd(100),
  ifNobodyActs: "buyer_refunded" as const,
  providerSuspended: false,
};

function heldForBuyer(overrides: Partial<JobView> = {}): JobView {
  return job({
    status: "in_review",
    statusText: "You turned this down. The time to dispute it ends in 3 days. If nobody disputes it, the price comes back then.",
    reviewEndsAt: OPEN_TURN_DOWN.disputeEndsAt,
    autoApproveAt: null,
    turnDown: OPEN_TURN_DOWN,
    canApprove: false,
    canRefund: false,
    ...overrides,
  });
}

function heldForProvider(overrides: Partial<JobView> = {}): JobView {
  return job({
    id: `earn_agent_1_${TASK}`,
    role: "working",
    title: "Job from the marketplace",
    request: "",
    status: "in_review",
    statusText: "The buyer turned this down. You can dispute that for a bond of $1.00. The time to dispute it ends in 3 days. If you do not dispute it, the price goes back to the buyer.",
    reviewEndsAt: OPEN_TURN_DOWN.disputeEndsAt,
    autoApproveAt: null,
    turnDown: OPEN_TURN_DOWN,
    canDispute: true,
    canApprove: false,
    canRefund: false,
    turnDownRecorded: false,
    listing: null,
    provider: null,
    result: { text: null, uri: null, hash: "3b1d5f7a", verified: false, files: [] },
    ...overrides,
  });
}

function overview(agents: Partial<WalletOverview["agents"][number]>[] = [{}]): WalletOverview {
  return {
    network: "sandbox",
    main: { address: "Main1111111111111111111111111111111111111111", balance: usd(5_000), balanceKnown: true, spent: usd(0) },
    held: usd(0),
    agents: agents.map((agent, index) => ({
      id: `agent_${index + 1}`,
      name: index === 0 ? "My assistant" : `Agent ${index + 1}`,
      scope: null,
      budgetCents: 0,
      address: `Agent${index + 1}`.padEnd(44, "1"),
      balance: usd(300),
      balanceKnown: true,
      held: usd(0),
      spent: usd(0),
      earned: usd(0),
      policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
      earn: {
        enabled: true, state: "watching", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(100),
        offers: [], offer: null, offerCost: null, wordsCost: null, retired: false, retire: null,
      },
      createdAt: NOW - 30 * 24 * HOUR,
      ...agent,
    })) as WalletOverview["agents"],
    solUsd: 100,
    pendingApprovals: 0,
    offline: false,
    earning: "open",
    backup: { at: null, upToDate: false },
    postCost: null,
  };
}

function data(parts: Partial<MarketData>): MarketData {
  return { overview: overview(), approvals: [], buying: [], working: [], activity: [], ...parts };
}

/** The text a person reads in some markup: tags gone, entities read, spaces as one. */
function shown(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function jobsMarkup(role: "buying" | "working", jobs: JobView[], agents?: Partial<WalletOverview["agents"][number]>[]): string {
  return renderToStaticMarkup(
    createElement(MarketJobs, {
      data: data({ overview: overview(agents), [role]: jobs }),
      role,
      onRole: () => {},
      focusJobId: jobs[0]?.id ?? null,
      onFocused: () => {},
      onFindSomeone: () => {},
      refresh: () => {},
    }),
  );
}

/** Every button in an element tree a hook-free component returned, by its words. */
function buttons(node: ReactNode): Map<string, { onClick?: () => void; disabled?: boolean }> {
  const found = new Map<string, { onClick?: () => void; disabled?: boolean }>();
  const words = (child: ReactNode): string =>
    typeof child === "string" ? child : Array.isArray(child) ? child.map(words).join("") : "";
  const walk = (child: ReactNode): void => {
    if (Array.isArray(child)) return child.forEach(walk);
    if (child === null || typeof child !== "object" || !("props" in child)) return;
    const element = child as ReactElement<{ children?: ReactNode; onClick?: () => void; disabled?: boolean }>;
    if (element.type === "button") found.set(words(element.props.children).trim(), element.props);
    walk(element.props.children);
  };
  walk(node);
  return found;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a turned-down delivery is live, and ends in a refund unless a ruling pays the provider", () => {
  it("reads as where it stands: turned down, then disputed, and in review only for an older turn-down", () => {
    const buyer = heldForBuyer();
    expect(turnDownStage(buyer, NOW)).toBe("dispute_open");
    expect(statusLabel(buyer, NOW)).toBe("turned down");
    expect(turnDownStage(buyer, NOW + 73 * HOUR)).toBe("refund_due");
    expect(statusLabel(heldForBuyer({ turnDown: { ...OPEN_TURN_DOWN, disputed: true } }), NOW)).toBe("disputed");
    // Made before revision 9, or told by a wallet that predates it: the old rule, and its old word.
    expect(statusLabel(heldForBuyer({ turnDown: { ...OPEN_TURN_DOWN, disputable: false, ifNobodyActs: "provider_paid" } }), NOW)).toBe("in review");
    expect(statusLabel(heldForBuyer({ turnDown: null }), NOW)).toBe("in review");
    // The provider's side may still act on it: that waits for the person.
    expect(statusTone(heldForProvider(), NOW)).toBe("act");
    expect(statusTone(buyer, NOW)).toBe("wait");
  });

  it("reads a turn-down the person just made as one, before the wallet has read its clock back", () => {
    // The wallet reads the freeze back before it answers. When that read lags,
    // it says what it knows: the revision 9 rule, with no clock yet.
    const fresh = heldForBuyer({
      reviewEndsAt: null,
      statusText: "You turned this down. If the provider does not dispute it in time, the price comes back.",
      turnDown: { disputable: true, disputeEndsAt: null, disputed: false, bond: null, ifNobodyActs: "buyer_refunded", providerSuspended: false },
    });
    expect(justTurnedDown(fresh)).toBe(true);
    expect(turnDownStage(fresh, NOW)).toBe("dispute_open");
    expect(statusLabel(fresh, NOW)).toBe("turned down");
    expect(statusTone(fresh, NOW)).toBe("wait");
    // Its sentence is right as it is.
    expect(jobStatusText(fresh)).toBe(fresh.statusText);
    const text = shown(jobsMarkup("buying", [fresh]));
    expect(text).toContain("If the provider does not dispute it in time, the price comes back.");
    expect(text).not.toMatch(/while it is reviewed|provider is paid|can dispute it until/);
    // A wallet build before that answered first, in the old rule's shape and
    // words, for up to 15 seconds: the panel says only what is sure.
    const early = heldForBuyer({
      reviewEndsAt: null,
      statusText: "You turned this down, so the price is on hold while it is reviewed.",
      turnDown: { disputable: false, disputeEndsAt: null, disputed: false, bond: null, ifNobodyActs: "provider_paid", providerSuspended: false },
    });
    expect(justTurnedDown(early)).toBe(true);
    expect(statusLabel(early, NOW)).toBe("turned down");
    expect(jobStatusText(early)).toBe("You turned this down. The price is on hold.");
    expect(jobStatusText({ ...early, kind: "request" })).toBe("You turned this down. The reward is on hold.");
    expect(shown(jobsMarkup("buying", [early]))).not.toMatch(/while it is reviewed|provider is paid|can dispute it until/);
    // One made before revision 9 and read back has its review time: the old rule, and its words.
    const older = heldForBuyer({
      reviewEndsAt: NOW + 20 * HOUR,
      statusText: "You turned this down, so the price is on hold while it is reviewed. If the reviewer agrees with you it comes back. If nobody rules, the provider is paid in 20 hours.",
      turnDown: { disputable: false, disputeEndsAt: NOW + 20 * HOUR, disputed: false, bond: null, ifNobodyActs: "provider_paid", providerSuspended: false },
    });
    expect(justTurnedDown(older)).toBe(false);
    expect(statusLabel(older, NOW)).toBe("in review");
    expect(jobStatusText(older)).toBe(older.statusText);
    expect(shown(jobsMarkup("buying", [older]))).toContain(`Under review until ${deadlineText(NOW + 20 * HOUR, NOW)}`);
  });

  it("stays among the open jobs and is never marked as having gone wrong", () => {
    for (const held of [heldForBuyer(), heldForProvider(), heldForBuyer({ turnDown: { ...OPEN_TURN_DOWN, disputed: true } })]) {
      expect(isOpenJob(held)).toBe(true);
      expect(statusTone(held, NOW)).not.toBe("bad");
    }
  });

  it("calls its end a refund for the buyer and not paid for the provider, never paid", () => {
    expect(statusLabel(heldForBuyer({ status: "refunded", turnDown: null }), NOW)).toBe("refunded");
    expect(statusLabel(heldForProvider({ status: "refunded", turnDown: null, canDispute: false }), NOW)).toBe("not paid");
    // A job nobody started that came back keeps its old word.
    expect(statusLabel(job({ status: "refunded", result: null }), NOW)).toBe("cancelled");
  });

  it("says before the yes that the provider has 72 hours to dispute, and that the price comes back otherwise", () => {
    const text = turnDownWarning(job({})).join(" ");
    expect(text).toBe(
      "The price stays on hold. The provider has 72 hours to dispute the turn-down. If it does not, the price comes back to you. " +
        "If it is disputed, the marketplace's reviewers decide. If they do not rule in time, the price comes back to you. " +
        "It also goes on the provider's record.",
    );
    expect(text).not.toMatch(/provider is paid|\u2014/);
    // A request the person posted: the reward, and whoever did it.
    expect(turnDownWarning(job({ kind: "request", turnDownRecorded: false })).join(" ")).toMatch(
      /^The reward stays on hold\. Whoever did it has 72 hours to dispute the turn-down\. If they do not, the reward comes back to you\./,
    );
    const html = renderToStaticMarkup(createElement(TurnDownWarning, { job: job({ canAskChanges: true }) }));
    expect(html).toContain('class="market-warn-box"');
    expect(shown(html)).toMatch(/^Turn this delivery down\? The price stays on hold\..*ask for changes instead\.$/);
  });

  it("names what a first turn-down or cancel costs, as the wallet gives it", () => {
    const first = job({ firstRecordCost: usd(13) });
    expect(turnDownWarning(first)).toContain(
      "Your first turn-down also starts your marketplace record, which costs $0.13 once and does not come back.",
    );
    // Once the buyer has a record, nothing more is said.
    expect(turnDownWarning(job({})).join(" ")).not.toMatch(/marketplace record/);
    // A job that can still be cancelled, by the person or by itself, says it too.
    const waiting = job({ status: "waiting", result: null, firstRecordCost: usd(13), statusText: "Waiting for the provider to start." });
    expect(shown(jobsMarkup("buying", [waiting]))).toContain(
      "Your first cancel or turn-down also starts your marketplace record, which costs $0.13 once and does not come back.",
    );
    expect(shown(jobsMarkup("buying", [job({ status: "waiting", result: null })]))).not.toMatch(/marketplace record/);
  });

  it("shows the buyer when the time to dispute ends, and the job's address only behind Details", () => {
    const html = jobsMarkup("buying", [heldForBuyer()]);
    const text = shown(html);
    expect(text).toContain("turned down");
    expect(text).toContain(`The provider can dispute it until ${deadlineText(NOW + 72 * HOUR, NOW)}`);
    expect(deadlineText(NOW + 72 * HOUR, NOW)).toMatch(/^[A-Z][a-z]{2} \d{1,2}(, \d{4})?, \d{1,2}:\d{2} [AP]M, in 3 days$/);
    expect(html).toMatch(/<li class="market-step market-step-now" aria-current="step"><span class="market-step-dot" aria-hidden="true"><\/span><span>Turned down<\/span>/);
    expect(html).toMatch(new RegExp(`<details class="market-details"><summary>Details</summary>.*${TASK}`));
    // Nothing offers the buyer a dispute: only the provider can file one.
    expect(text).not.toMatch(/Dispute this turn-down/);
    expect(text).not.toMatch(FORBIDDEN);
    // Disputed: the reviewers' time to rule and the provider's bond.
    const disputed = shown(jobsMarkup("buying", [heldForBuyer({ reviewEndsAt: NOW + 70 * HOUR, turnDown: { ...OPEN_TURN_DOWN, disputed: true } })]));
    expect(disputed).toContain(`The reviewers rule by ${deadlineText(NOW + 70 * HOUR, NOW)}`);
    expect(disputed).toContain("The provider's bond $1.00");
  });
});

describe("the provider's dispute of a turn-down", () => {
  it("is offered on the job with its bond and its time, and asks nothing yet", () => {
    const text = shown(jobsMarkup("working", [heldForProvider()]));
    expect(text).toContain(`You can dispute it until ${deadlineText(NOW + 72 * HOUR, NOW)}`);
    expect(text).toContain("Bond to dispute it $1.00");
    expect(text).toContain("Dispute this turn-down");
    expect(text).not.toContain("Yes, dispute it");
    expect(text).not.toMatch(FORBIDDEN);
  });

  it("is offered to a provider that is busy with another job or not taking jobs", () => {
    const busy = { earn: { ...overview().agents[0]!.earn, state: "working" as const } };
    const resting = { earn: { ...overview().agents[0]!.earn, enabled: false, state: "off" as const } };
    for (const agent of [busy, resting]) {
      expect(shown(jobsMarkup("working", [heldForProvider()], [agent]))).toContain("Dispute this turn-down");
    }
  });

  it("is not offered where the wallet says it cannot be filed", () => {
    for (const held of [
      heldForProvider({ canDispute: false }),
      heldForProvider({ canDispute: false, turnDown: { ...OPEN_TURN_DOWN, disputed: true } }),
      heldForProvider({ canDispute: false, turnDown: { ...OPEN_TURN_DOWN, disputable: false, ifNobodyActs: "provider_paid" } }),
    ]) {
      expect(DisputeOffer({ job: held, agentName: "My assistant", now: NOW, confirming: false, busy: false, onAsk: () => {}, onConfirm: () => {}, onCancel: () => {} })).toBeNull();
      expect(shown(jobsMarkup("working", [held]))).not.toContain("Dispute this turn-down");
    }
  });

  it("only asks on the first press, and only the yes sends it", () => {
    const onAsk = vi.fn();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const offer = buttons(DisputeOffer({ job: heldForProvider(), agentName: "My assistant", now: NOW, confirming: false, busy: false, onAsk, onConfirm, onCancel }));
    expect([...offer.keys()]).toEqual(["Dispute this turn-down"]);
    offer.get("Dispute this turn-down")!.onClick!();
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    const asked = DisputeOffer({ job: heldForProvider(), agentName: "My assistant", now: NOW, confirming: true, busy: false, onAsk, onConfirm, onCancel });
    const choices = buttons(asked);
    expect([...choices.keys()]).toEqual(["Yes, dispute it", "Never mind"]);
    choices.get("Never mind")!.onClick!();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    choices.get("Yes, dispute it")!.onClick!();
    expect(onConfirm).toHaveBeenCalledTimes(1);

    // The question sits on the job, in the panel's own box and buttons.
    const html = renderToStaticMarkup(asked as ReactElement);
    expect(html).toContain('<div class="market-warn-box" role="group" aria-label="Dispute this turn-down"><strong>Dispute this turn-down?</strong>');
    expect(html).toContain('class="market-button market-button-danger"');
    expect(shown(html)).toContain(
      "My assistant's own money puts up a bond of $1.00, with a small deposit that comes back. The marketplace's reviewers then rule within 72 hours. " +
        "If they rule for your agent, it is paid and the bond comes back. If they rule for the buyer, the buyer gets the bond. " +
        "If nobody rules, the price goes back to the buyer and the bond comes back.",
    );
  });

  it("says it is at work on the ticker line, with both answers held while it is", () => {
    const busy = DisputeOffer({ job: heldForProvider(), agentName: "My assistant", now: NOW, confirming: true, busy: true, onAsk: () => {}, onConfirm: () => {}, onCancel: () => {} });
    const choices = buttons(busy);
    expect(choices.get("Yes, dispute it")?.disabled).toBe(true);
    expect(choices.get("Never mind")?.disabled).toBe(true);
    const html = renderToStaticMarkup(busy as ReactElement);
    expect(html).toContain('aria-label="disputing"');
    expect(html).not.toMatch(/spinner/);
  });

  it("asks the wallet as the owner, once, for this job", async () => {
    const marketCall = vi.fn(async () => ({ ok: true, result: { job: heldForProvider({ turnDown: { ...OPEN_TURN_DOWN, disputed: true }, canDispute: false }) } }));
    vi.stubGlobal("window", { agenc: { marketCall } });
    await sendDispute(heldForProvider(), "My assistant");
    expect(marketCall).toHaveBeenCalledTimes(1);
    expect(marketCall).toHaveBeenCalledWith("jobs.dispute", { jobId: `earn_agent_1_${TASK}` });
  });

  it("says in dollars what is missing when the agent's money cannot cover the bond", async () => {
    vi.stubGlobal("window", {
      agenc: {
        marketCall: async () => ({
          ok: false,
          error: {
            code: "NOT_ENOUGH_MONEY",
            message: "Disputing this turn-down needs 0.0118 SOL: the bond of 0.01 SOL, a deposit of 0.0016 SOL that comes back, and network fees. Add at least 0.005 SOL and try again. Nothing changed.",
          },
        }),
      },
    });
    await expect(sendDispute(heldForProvider(), "My assistant")).rejects.toThrow(
      "There is not enough in My assistant's own money to dispute this. It needs the bond of $1.00, a small deposit that comes back and the network fees. Give it more and try again. Nothing changed.",
    );
  });
});

describe("a turn-down the agent cannot dispute, because the marketplace suspended it", () => {
  const SUSPENDED = { ...OPEN_TURN_DOWN, providerSuspended: true };
  const suspended = (overrides: Partial<JobView> = {}): JobView =>
    heldForProvider({
      canDispute: false,
      turnDown: SUSPENDED,
      statusText:
        "The buyer turned this down. The marketplace has suspended your agent, and a suspended agent cannot dispute. When the time to dispute ends in 3 days, the price goes back to the buyer.",
      ...overrides,
    });
  const answers = { onAsk: () => {}, onConfirm: () => {}, onCancel: () => {} };

  it("offers no dispute, says why where the button would be, and waits for nobody", () => {
    const held = suspended();
    expect(turnDownStage(held, NOW)).toBe("refund_due");
    expect(statusLabel(held, NOW)).toBe("turned down");
    expect(statusTone(held, NOW)).toBe("wait");
    const offer = DisputeOffer({ job: held, agentName: "My assistant", now: NOW, confirming: false, busy: false, ...answers });
    expect(buttons(offer).size).toBe(0);
    expect(renderToStaticMarkup(offer as ReactElement)).toBe(
      '<p class="market-muted">Your agent cannot dispute this: the marketplace has suspended it.</p>',
    );
    const text = shown(jobsMarkup("working", [held]));
    expect(text).toContain("The marketplace has suspended your agent, and a suspended agent cannot dispute.");
    expect(text).toContain(`The time to dispute ends ${deadlineText(NOW + 72 * HOUR, NOW)}`);
    expect(text).toContain("Your agent cannot dispute this: the marketplace has suspended it.");
    expect(text).not.toMatch(/Dispute this turn-down|You can dispute it until|Bond to dispute it/);
    expect(text).not.toMatch(FORBIDDEN);
    // Nothing waits for the person: not above the places, not on the sidebar.
    expect(renderToStaticMarkup(createElement(NeedsYou, { data: data({ working: [held] }), onDecide: async () => {}, onLook: () => {} }))).toBe("");
    expect(jobsWaitingForPerson([], [held])).toBe(0);
  });

  it("says nothing more about it once the time to dispute is over", () => {
    const over = suspended({
      turnDown: { ...SUSPENDED, disputeEndsAt: NOW - HOUR },
      reviewEndsAt: NOW - HOUR,
      statusText: "The buyer turned this down and nobody disputed it in time, so the price goes back to the buyer.",
    });
    expect(DisputeOffer({ job: over, agentName: null, now: NOW, confirming: false, busy: false, ...answers })).toBeNull();
    expect(shown(jobsMarkup("working", [over]))).not.toMatch(/cannot dispute this|The time to dispute ends/);
  });

  it("tells the buyer when the time to dispute ends, never that the provider can still dispute", () => {
    const buyer = heldForBuyer({ turnDown: SUSPENDED });
    expect(turnDownStage(buyer, NOW)).toBe("dispute_open");
    const text = shown(jobsMarkup("buying", [buyer]));
    expect(text).toContain(`The time to dispute ends ${deadlineText(NOW + 72 * HOUR, NOW)}`);
    expect(text).not.toMatch(/can dispute it until|can be disputed until|cannot dispute this/);
  });
});

describe("what money the wallet names", () => {
  it("turns a turn-down or cancel the money could not pay for into dollars, and leaves any other failure as the wallet said it", async () => {
    const short = (message: string) => ({ ok: false, error: { code: "NOT_ENOUGH_MONEY", message } });
    vi.stubGlobal("window", {
      agenc: {
        marketCall: async () =>
          short("Turning this down starts your marketplace record, which costs 0.00130556 SOL once and does not come back. Add at least 0.0015 SOL and try again. Nothing changed."),
      },
    });
    await expect(sendRefund(job({ firstRecordCost: usd(13) }), "My assistant")).rejects.toThrow(
      "There is not enough money to turn this down. Your first turn-down also starts your marketplace record, which costs $0.13 once and does not come back. Add money and try again. Nothing changed.",
    );
    // Said in full already: shown as it is.
    const whole = new MarketError("NOT_ENOUGH_MONEY", "There is not enough money to turn this down. Nothing changed.", false);
    expect(moneyShortText(whole, job({}), "turn-down", null)).toBe(whole);
    const other = new MarketError("NOT_ALLOWED", "This turn-down cannot be disputed right now. Nothing changed.", false);
    expect(moneyShortText(other, heldForProvider(), "dispute", "My assistant")).toBe(other);
  });

  it("preserves the publication and decision outcome when converting a shortfall to dollars", () => {
    const outcome = "The verified evidence is public. The rejection was not sent.";
    const shortfall = new MarketError("NOT_ENOUGH_MONEY", outcome, true);
    const message = (moneyShortText(shortfall, job({ firstRecordCost: usd(13) }), "turn-down", null) as MarketError).message;
    expect(message).toContain("$0.13");
    expect(message).toContain(outcome);
    expect(message).not.toContain("Nothing changed");
  });

  it("says in dollars why a refund that is due waits, where the wallet names SOL", () => {
    for (const statusText of [
      // Without a rate the wallet names the exact SOL.
      "This job is due for its refund, which needs 0.0015 SOL more: a first cancel starts your marketplace record. Add it and the price comes back.",
      // An older wallet build's words.
      "This job is due for its refund, which needs 0.0015 SOL more in this wallet: a first cancel starts the wallet's marketplace record. Add it and the price comes back.",
    ]) {
      const blocked = job({ status: "waiting", result: null, firstRecordCost: usd(13), statusText });
      expect(jobStatusText(blocked)).toBe(
        "This job is due for its refund. Its first cancel starts your marketplace record, which costs $0.13 once, and there is not enough money for that yet. Add money and the price comes back.",
      );
    }
    // With a rate the wallet says it in dollars: shown as it is.
    const inDollars = job({
      status: "waiting",
      result: null,
      firstRecordCost: usd(13),
      statusText: "This job is due for its refund, which needs $0.16 more: a first cancel starts your marketplace record. Add it and the price comes back.",
    });
    expect(jobStatusText(inDollars)).toBe(inDollars.statusText);
    // Any other sentence of the wallet's is shown as before, its SOL amounts left out.
    expect(jobStatusText(job({ statusText: "Done. 0.5 SOL was paid to the provider." }))).toBe("Done.");
  });

  it("shows the network fee the wallet reads, whatever it is", () => {
    // Revision 9 at mainnet rent: the marker's deposit and the fees, 964,720 of a SOL's billion parts.
    const kept = (lamports: number, cents: number): Money => ({ lamports: String(lamports), usdCents: cents });
    const approval = (fees: Money): ApprovalView => ({
      id: "ap_1", jobId: "job_1", agentId: "agent_1", agentName: "My assistant", kind: "hire",
      service: null, request: "Sum this up.", price: usd(50), deposits: usd(85), fees, fromMain: usd(0),
      createdAt: NOW, expiresAt: NOW + HOUR,
    } as unknown as ApprovalView);
    const card = (fees: Money) => shown(renderToStaticMarkup(createElement(ApprovalCard, { approval: approval(fees), onDecide: async () => {} })));
    expect(card({ ...kept(964_720, 7), quotedUsd: "0.070019" })).toContain("Fees and retained rent $0.07 ");
    expect(card(kept(964_720, 7))).toMatch(/Fees and retained rent \$0\.07 Deposit, returned when the job ends \$0\.78/);
    expect(card(kept(4_886_480, 36))).toMatch(/Fees and retained rent \$0\.36 Deposit, returned when the job ends \$0\.49/);

    const search = (fee: Money | null): ServiceSearch => ({
      filters: {}, setFilters: () => {}, pending: false, recordsUnavailable: false, nextOffset: 0,
      query: "", setQuery: () => {}, services: [], total: 0, fee, loading: false, loadingMore: false, error: null,
      reload: () => {}, more: () => {}, refreshShown: () => {}, readAt: null, refreshNow: () => {}, hold: () => {}, attend: () => {},
    });
    const hire = (fee: Money | null) =>
      shown(renderToStaticMarkup(createElement(MarketHire, { walletScope: "test", postCost: null, search: search(fee), agents: [], chatAgentId: null, onHired: () => {}, refresh: () => {} })));
    expect(hire(kept(964_720, 7))).toContain("Job costs start at about $0.07 on top of the price.");
    expect(hire(kept(1_310_640, 13))).toContain("Job costs start at about $0.13 on top of the price.");
    expect(hire(null)).not.toMatch(/network fees/);
  });
});

describe("the marketplace not on the revision this build signs for", () => {
  const LATER =
    "The marketplace program is still on revision 8, and this version of the service signs only for revision 9. Nothing was signed. Try again once the marketplace moves to revision 9.";
  const PAST =
    "The marketplace program is on revision 10, and this version of the service signs only for revision 9. Nothing was signed. Update it to keep using the marketplace.";
  const UNREAD = "The marketplace program's revision could not be read, so nothing was signed. Try again in a moment.";
  const answer = (error: { code: string; message: string; retryable?: boolean }): void => {
    vi.stubGlobal("window", { agenc: { marketCall: async () => ({ ok: false, error }) } });
  };

  it("says it in short, plain words, with the wallet's own kept for Details", async () => {
    answer({ code: "NOT_AVAILABLE", message: LATER, retryable: true });
    const updating = await marketCall("jobs.approve", { jobId: "job_1" }).catch((error: unknown) => error);
    expect(updating).toBeInstanceOf(MarketError);
    expect(updating).toMatchObject({ code: "NOT_AVAILABLE", message: MARKET_UPDATING, retryable: true, detail: LATER, cut: false });
    expect(MARKET_UPDATING).toBe("The marketplace is updating. Try again soon.");
    answer({ code: "NOT_AVAILABLE", message: PAST, retryable: false });
    await expect(marketCall("jobs.approve", { jobId: "job_1" })).rejects.toMatchObject({ message: MARKET_NEEDS_UPDATE, retryable: false, detail: PAST });
    expect(MARKET_NEEDS_UPDATE).toBe("This version of AgenC no longer works with the marketplace. Update AgenC to keep using it.");
    // It could not read which revision the marketplace is on: nothing was sent.
    answer({ code: "NETWORK", message: UNREAD, retryable: true });
    await expect(marketCall("jobs.approve", { jobId: "job_1" })).rejects.toMatchObject({ message: MARKET_UNREACHABLE, detail: UNREAD });
  });

  it("leaves every other refusal as it was", async () => {
    // This build's own: Market is not running. It does not say whether waiting helps.
    answer({ code: "NOT_AVAILABLE", message: "Market is not running." });
    await expect(marketCall("jobs.approve", { jobId: "job_1" })).rejects.toMatchObject({ message: "Market is not running.", detail: null, retryable: undefined });
    answer({ code: "NOT_ALLOWED", message: "This job can no longer be cancelled." });
    await expect(marketCall("jobs.refund", { jobId: "job_1" })).rejects.toMatchObject({ message: "This job can no longer be cancelled.", detail: null });
    expect(revisionGateText({ code: "NOT_AVAILABLE" })).toBeNull();
    expect(revisionGateText({ code: "NOT_ALLOWED", retryable: true })).toBeNull();
    expect(revisionGateText({ code: "NETWORK", retryable: false })).toBeNull();
  });

  it("shows the plain sentence under the buttons, and the wallet's behind Details, closed", () => {
    const html = renderToStaticMarkup(createElement(ActionError, { error: MARKET_UPDATING, detail: LATER }));
    expect(html).toBe(
      `<p class="market-error" role="alert">The marketplace is updating. Try again soon.</p><details class="market-details"><summary>Details</summary><p class="market-muted">${LATER}</p></details>`,
    );
    expect(renderToStaticMarkup(createElement(ActionError, { error: "This job can no longer be cancelled.", detail: null }))).toBe(
      '<p class="market-error" role="alert">This job can no longer be cancelled.</p>',
    );
    expect(renderToStaticMarkup(createElement(ActionError, { error: null }))).toBe("");
  });

  it("writes the plain sentences without a long dash and without the machinery's words", () => {
    for (const sentence of [MARKET_UPDATING, MARKET_NEEDS_UPDATE, MARKET_UNREACHABLE]) {
      expect(sentence).not.toMatch(/\u2014|\u2013/);
      expect(sentence).not.toMatch(FORBIDDEN);
      expect(sentence).not.toMatch(/revision|program|\bsign|\bSOL\b|\bthe wallet\b/i);
    }
  });
});

describe("what waits for the person", () => {
  it("puts a turn-down of an agent's work it may still dispute above every place, with its bond and time", () => {
    const html = renderToStaticMarkup(
      createElement(NeedsYou, { data: data({ working: [heldForProvider()] }), onDecide: async () => {}, onLook: () => {} }),
    );
    const text = shown(html);
    expect(text).toContain("Waiting for you 1");
    expect(text).toContain("A buyer turned down My assistant's work");
    expect(text).toContain(
      `You can dispute it for a bond of $1.00 until ${deadlineText(NOW + 72 * HOUR, NOW)}. If you do not, the price goes back to the buyer.`,
    );
    expect(text).toContain("Look at it");
    // Disputed already, or its time over: nothing waits for the person.
    for (const held of [heldForProvider({ canDispute: false }), heldForProvider({ canDispute: false, turnDown: { ...OPEN_TURN_DOWN, disputed: true } })]) {
      expect(renderToStaticMarkup(createElement(NeedsYou, { data: data({ working: [held] }), onDecide: async () => {}, onLook: () => {} }))).toBe("");
    }
  });

  it("counts it on the sidebar like a delivery to look at, until the wallet says it can no longer be disputed", () => {
    const delivered = job({});
    expect(jobsWaitingForPerson([delivered, heldForBuyer()], [heldForProvider()])).toBe(2);
    expect(jobsWaitingForPerson([], [heldForProvider({ canDispute: false })])).toBe(0);
    expect(jobsWaitingForPerson([heldForBuyer({ turnDown: { ...OPEN_TURN_DOWN, disputed: true } })], [])).toBe(0);
  });

  it("says what a job an agent takes holds while it works", () => {
    expect(CLAIM_DEPOSIT_NOTE).toBe(
      "Each job it takes holds a deposit from its money: a tenth of the pay, or a fixed minimum on small jobs. It comes back when the work is delivered. If the work never comes, the buyer gets it.",
    );
  });

  it("writes every new sentence without a long dash and without words a person does not know", () => {
    const sentences = [
      ...turnDownWarning(job({ firstRecordCost: usd(13), canAskChanges: true })),
      ...turnDownWarning(job({ kind: "request" })),
      ...disputeWarning(heldForProvider(), "My assistant"),
      ...disputeWarning(heldForProvider(), null),
      CLAIM_DEPOSIT_NOTE,
      jobStatusText(job({ status: "waiting", firstRecordCost: usd(13), statusText: "This job is due for its refund, which needs 1 SOL." })),
    ];
    for (const sentence of sentences) {
      expect(sentence).not.toMatch(/\u2014|\u2013/);
      expect(sentence).not.toMatch(FORBIDDEN);
      expect(sentence).not.toMatch(/\bSOL\b|\bthe wallet\b/i);
    }
  });
});

describe("a tidied job, compacted on the marketplace", () => {
  it("reads as the finished job it was: its delivery, its rating and its receipt, with nothing left to do", () => {
    const paid = job({
      status: "paid",
      statusText: "Done. $0.50 was paid to the provider.",
      autoApproveAt: null,
      canApprove: false,
      canRefund: false,
      rating: 5,
      receiptUrl: "https://agenc.ag/receipt/5xYz",
      turnDownRecorded: false,
    });
    expect(isOpenJob(paid)).toBe(false);
    expect(statusLabel(paid, NOW)).toBe("paid");
    const html = jobsMarkup("buying", [paid]);
    const text = shown(html);
    expect(text).toContain("Three short points.");
    expect(text).toContain("Your rating");
    expect(text).toContain("View the receipt");
    expect(text).not.toMatch(/Turn it down|Cancel and get|Dispute this turn-down|Approve and pay/);
    // A turned-down job the buyer got back reads as that, after its record is compacted too.
    const back = jobsMarkup("buying", [heldForBuyer({ status: "refunded", turnDown: null, reviewEndsAt: null, statusText: "The provider did not dispute your turn-down in time, so the price came back." })]);
    expect(shown(back)).toContain("refunded");
    expect(shown(back)).toContain("The provider did not dispute your turn-down in time, so the price came back.");
    expect(shown(back)).not.toMatch(/\bpaid\b/);
  });
});

it("says a sub-cent review fee in cents, never lamports (real test 3)", () => {
  expect(reviewAmount({ lamports: "5000", usdCents: 0.05 })).toBe("less than $0.01");
  expect(reviewAmount({ lamports: "1", usdCents: null })).not.toMatch(/lamport/);
});

it("shows both deliveries when a historical payment receipt records a mismatch", () => {
  const message = "The buyer reviewed delivery 1, but the confirmed payment applied to a different delivery (round 2).";
  const html = renderToStaticMarkup(createElement(ReviewHistory, { jobId: "paid", retry() {}, record: {
    termsAvailable: true, historyAvailable: true, quote: null, resubmitBy: null, draft: null,
    entries: [{ action: "approve", at: NOW, signature: "payment", note: null, attachments: [], hash: "a".repeat(64),
      fee: null, rent: null, bond: null, deadline: null, deliveryNotice: message,
      intendedDelivery: { submissionCount: 1, deliveryHash: "a".repeat(64) },
      appliedDelivery: { submissionCount: 2, deliveryHash: "b".repeat(64) } }],
  } }));
  expect(shown(html)).toContain(message);
  expect(shown(html)).toContain("Reviewed delivery 1 · " + "a".repeat(64));
  expect(shown(html)).toContain("Affected delivery 2 · " + "b".repeat(64));
  expect(shown(html)).not.toContain("original note");
});

it("shows one confirmed round and fingerprint for a bound decision", () => {
  const delivery = { submissionCount: 2, deliveryHash: "a".repeat(64) };
  const html = renderToStaticMarkup(createElement(ReviewHistory, { jobId: "paid", retry() {}, record: {
    termsAvailable: true, historyAvailable: true, quote: null, resubmitBy: null, draft: null,
    entries: [{ action: "approve", at: NOW, signature: "payment", note: null, attachments: [], hash: delivery.deliveryHash,
      fee: null, rent: null, bond: null, deadline: null, intendedDelivery: delivery, appliedDelivery: delivery }],
  } }));
  expect(shown(html)).toContain("Confirmed delivery 2 · " + delivery.deliveryHash);
  expect(html).not.toContain('role="alert"');
});

it("shows verified public evidence and the unconfirmed decision in the review record", () => {
  const hash = "c".repeat(64);
  const html = renderToStaticMarkup(createElement(ReviewHistory, { jobId: "delivered", retry() {}, record: {
    termsAvailable: true, historyAvailable: true, quote: null, resubmitBy: null, draft: null, entries: [],
    publication: { hashes: [hash], published: [hash], confirmed: false },
  } }));
  expect(shown(html)).toContain("Evidence is public.");
  expect(shown(html)).toContain("The decision has not been confirmed.");
});

it("shows only changes when the wallet quotes a token delivery", () => {
  const token = job({ canApprove: false, canRefund: false, autoApproveAt: null, statusText: "Delivered. This wallet cannot pay token rewards." });
  const summary = shown(renderToStaticMarkup(createElement(NeedsYou, {
    data: data({ buying: [token] }), onDecide: async () => {}, onDecideOffer: async () => {}, onLook: () => {},
  })));
  expect(summary).not.toMatch(/approve it to pay/i);
  expect(summary).toContain(token.statusText);
  const hook = vi.spyOn(reviewPane, "useReviewRecord").mockReturnValue({ retry() {}, record: {
    termsAvailable: true, historyAvailable: true, resubmitBy: null, draft: null, entries: [],
    quote: { id: "token-review", actions: ["change"], canPay: false, submissionCount: 1, deliveryHash: "a".repeat(64),
      reviewEndsAt: NOW + HOUR, reviewWindowSeconds: 3600, estimatedResubmitBy: NOW + 24 * HOUR,
      fee: usd(1), bond: usd(0), rejectionRent: usd(0), rejectionTotal: usd(0), disputeRent: usd(0), disputeTotal: usd(0) },
  } });
  try {
    const text = shown(jobsMarkup("buying", [job({ status: "delivered", canApprove: true, canAskChanges: true, canRefund: true })]));
    expect(text).toContain("Ask for changes");
    expect(text).not.toMatch(/Approve and pay|Turn it down/);
  } finally { hook.mockRestore(); }
});
