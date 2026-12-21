import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { JobAction } from "../../../../vendor/agenc-wallet/business.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import {
  UPCOMING_REFUND_SOON_MS,
  UpcomingRefundsList,
  WaitingList,
  isUpcomingRefundReminder,
  splitWaitingInbox,
  upcomingRefundRows,
  waitingCount,
  waitingRows,
  type WaitingData,
} from "./WaitingForYou.js";

const NOW = Date.UTC(2026, 11, 21, 18, 0, 0);

function makeJob(overrides: Partial<JobView> & { id: string; status: JobView["status"] }): JobView {
  return {
    kind: "request",
    agentId: "agent-1",
    title: `Job ${overrides.id}`,
    request: "Do the work",
    price: null,
    createdAt: NOW - 3_600_000,
    autoApproveAt: null,
    canApprove: true,
    ...overrides,
  } as JobView;
}

function makeAction(overrides: Partial<JobAction> & { id: string; jobId: string }): JobAction {
  return {
    id: overrides.id,
    jobId: overrides.jobId,
    role: overrides.role ?? "buying",
    agentId: overrides.agentId ?? "agent-1",
    event: overrides.event ?? "refund",
    title: overrides.title ?? `Reminder ${overrides.jobId}`,
    dueAt: overrides.dueAt === undefined ? NOW + 4 * 60 * 60 * 1000 : overrides.dueAt,
    stage: overrides.stage ?? "new",
  };
}

function makeWaitingData(partial: Partial<WaitingData>): WaitingData {
  return {
    approvals: [],
    buying: [],
    working: [],
    inbox: [],
    recovery: null,
    workerSetup: [],
    workAsks: [],
    offerAsks: [],
    earnsNotBack: [],
    ...partial,
  };
}

describe("Upcoming refunds separation", () => {
  it("separates eight future buyer refunds from a delivery, keeps Jobs total intact, excludes upcoming from badge, and keeps Open job + Dismiss", () => {
    const buyingJobs: JobView[] = [
      ...Array.from({ length: 8 }, (_, index) =>
        makeJob({ id: `refund-${index + 1}`, status: "in_review", title: `In review job ${index + 1}` }),
      ),
      makeJob({ id: "delivered-1", status: "delivered", title: "Ready delivery" }),
    ];
    const inbox: JobAction[] = [
      ...Array.from({ length: 8 }, (_, index) =>
        makeAction({
          id: `act-${index + 1}`,
          jobId: `refund-${index + 1}`,
          title: `Refund check ${index + 1}`,
          dueAt: NOW + (index + 2) * 60 * 60 * 1000,
          stage: "new",
        }),
      ),
      // Duplicate reminder for refund-1 must never create duplicate rows
      makeAction({
        id: "act-1-dup",
        jobId: "refund-1",
        title: "Refund check 1",
        dueAt: NOW + 2 * 60 * 60 * 1000,
        stage: "new",
      }),
    ];

    const data = makeWaitingData({ buying: buyingJobs, inbox });
    const open = vi.fn();
    const refresh = vi.fn();

    // Badge count excludes all 8 upcoming refunds, leaving only the 1 delivery
    expect(waitingCount(data, NOW)).toBe(1);
    // Jobs total remains intact (8 in-review + 1 delivered = 9)
    expect(data.buying).toHaveLength(9);

    const actionRows = waitingRows({
      data,
      names: new Map([["agent-1", "Helper"]]),
      now: NOW,
      onDecide: async () => {},
      onDecideOffer: async () => {},
      onLook: () => {},
      open,
      refresh,
      onNotice: () => {},
    });
    const upcoming = upcomingRefundRows({ data, now: NOW, open, refresh });

    expect(actionRows.map((row) => row.key)).toEqual(["delivery:delivered-1"]);
    expect(upcoming).toHaveLength(8);
    expect(new Set(upcoming.map((row) => row.key)).size).toBe(8);

    // Every upcoming row keeps Open job and Dismiss reminder available (no automatic dismissals)
    const markup = renderToStaticMarkup(
      createElement("div", null,
        createElement(WaitingList, { rows: actionRows, now: NOW }),
        createElement(UpcomingRefundsList, { rows: upcoming }),
      ),
    );
    expect(markup).toContain("Waiting for you");
    expect(markup).toContain("Upcoming refunds");
    expect(markup).toContain("Open job");
    expect(markup).toContain("Dismiss reminder");
    expect(markup).toContain("Show all 8");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps unknown deadline, soon, and due buyer refund reminders in Waiting for you", () => {
    const buyingJobs: JobView[] = [
      makeJob({ id: "unknown-dl", status: "in_review" }),
      makeJob({ id: "soon-dl", status: "in_review" }),
      makeJob({ id: "due-dl", status: "in_review" }),
      makeJob({ id: "future-dl", status: "in_review" }),
    ];
    const inbox: JobAction[] = [
      makeAction({ id: "a-unknown", jobId: "unknown-dl", dueAt: null, stage: "new" }),
      makeAction({ id: "a-soon", jobId: "soon-dl", dueAt: NOW + 3 * 60 * 60 * 1000, stage: "soon" }),
      makeAction({ id: "a-due", jobId: "due-dl", dueAt: NOW + 3 * 60 * 60 * 1000, stage: "due" }),
      makeAction({ id: "a-future", jobId: "future-dl", dueAt: NOW + 3 * 60 * 60 * 1000, stage: "new" }),
    ];

    const split = splitWaitingInbox(inbox, buyingJobs, [], NOW);
    expect(split.action.map((row) => row.jobId)).toEqual(["unknown-dl", "soon-dl", "due-dl"]);
    expect(split.upcomingRefunds.map((row) => row.jobId)).toEqual(["future-dl"]);
    expect(waitingCount(makeWaitingData({ buying: buyingJobs, inbox }), NOW)).toBe(3);
  });

  it("moves a future refund reminder back into Waiting for you on clock transition when due soon without duplicates", () => {
    const dueAt = NOW + 2 * 60 * 60 * 1000;
    const job = makeJob({ id: "clock-job", status: "in_review" });
    const reminder = makeAction({ id: "a-clock", jobId: "clock-job", dueAt, stage: "new" });
    const data = makeWaitingData({ buying: [job], inbox: [reminder] });

    // Before the 1-hour threshold: stays in Upcoming refunds
    expect(isUpcomingRefundReminder(reminder, job, NOW)).toBe(true);
    expect(waitingCount(data, NOW)).toBe(0);
    expect(splitWaitingInbox([reminder], [job], [], NOW).upcomingRefunds).toHaveLength(1);

    // At exactly 1 hour left: transitions to Waiting for you
    const atThreshold = dueAt - UPCOMING_REFUND_SOON_MS;
    expect(isUpcomingRefundReminder(reminder, job, atThreshold)).toBe(false);
    expect(waitingCount(data, atThreshold)).toBe(1);
    const afterTransition = splitWaitingInbox([reminder], [job], [], atThreshold);
    expect(afterTransition.action.map((row) => row.id)).toEqual(["a-clock"]);
    expect(afterTransition.upcomingRefunds).toHaveLength(0);
  });

  it("keeps a provider dispute in Waiting for you and never places it in Upcoming refunds", () => {
    const workingJob = makeJob({ id: "provider-1", status: "problem" });
    const disputeReminder = makeAction({
      id: "a-dispute",
      jobId: "provider-1",
      role: "working",
      event: "dispute",
      dueAt: NOW + 5 * 60 * 60 * 1000,
      stage: "new",
    });
    const data = makeWaitingData({ working: [workingJob], inbox: [disputeReminder] });
    const split = splitWaitingInbox([disputeReminder], [], [workingJob], NOW);
    expect(split.upcomingRefunds).toHaveLength(0);
    expect(split.action.map((row) => row.id)).toEqual(["a-dispute"]);
    expect(waitingCount(data, NOW)).toBe(1);
  });
});
