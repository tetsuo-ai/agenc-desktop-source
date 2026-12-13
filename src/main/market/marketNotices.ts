/**
 * Tells the person when the Market needs them, even with the window in the
 * background: a delivery to look at, a hire waiting for a yes, pay that came
 * in, a job their agent could not do, a turn-down of their agent's work they
 * may dispute, and a dispute of a turn-down of theirs.
 *
 * A delivery is the one that matters most. It pays the provider by itself
 * when nobody looks at it in time, so the person is told the moment it
 * arrives, with how long they have.
 *
 * Each thing is announced once, across restarts: the wallet reports the same
 * job again every time the app starts, and that is not news.
 */

import { jobTitle } from "../../shared/jobTitle.js";
import type { JobAction, JobLink } from "../../vendor/agenc-wallet/business.js";
import { Notification } from "electron";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { formatMoney, formatUsd } from "../../vendor/agenc-wallet/format.js";
import type { WalletEvent, WalletMethod } from "../../vendor/agenc-wallet/protocol.js";
import { unreadableDeliveryWords, type ApprovalView, type JobView, type WorkerQuote } from "../../vendor/agenc-wallet/types.js";
import type { MarketCallResult, MarketOfferAsk } from "../../shared/market.js";
import { REVIEW_WARN_EARLY_MS, REVIEW_WARN_LATE_MS, reviewWarningMark, reviewWarningNotice } from "../../shared/reviewWarnings.js";

/** Small port so the policy is unit tested without Electron. */
export interface MarketNoticePort {
  show(title: string, body: string, onClick: () => void): void;
}

export function electronMarketNoticePort(): MarketNoticePort | null {
  if (!Notification.isSupported()) return null;
  return {
    show: (title, body, onClick) => {
      const notification = new Notification({ title, body });
      notification.on("click", onClick);
      notification.show();
    },
  };
}

export interface MarketNotifierDeps {
  readonly port: MarketNoticePort | null;
  /** Ask the wallet, as its owner. */
  readonly call: (method: WalletMethod, params: unknown) => Promise<MarketCallResult>;
  /** Bring the app forward on the Market view. */
  readonly openMarket: (job?: JobLink) => void;
  readonly readInbox?: () => Promise<readonly JobAction[]>;
  /** True while the person is looking at the app, where a hire already shows a card. */
  readonly appFocused: () => boolean;
  /** Changes to agents' services waiting for a yes, kept by the app (`MarketOffers.asks`). */
  readonly offerAsks?: () => readonly MarketOfferAsk[];
  readonly offerOutcome?: (id: string) => { title: string; body: string } | undefined;
  /** Where the list of things already announced is kept. */
  readonly historyFile?: string;
  readonly awaitingPublication?: () => boolean;
  /**
   * Settings > Market: warn before a delivery's review time ends, with 12 hours
   * and with 1 hour left (reviewWarnings.ts). On when not given.
   */
  readonly reviewWarnings?: () => boolean;
  readonly now?: () => number;
}

const HISTORY_LIMIT = 400;

/** "in about 23 hours", "in about 40 minutes", "within a minute". */
export function plainWait(untilMs: number, nowMs: number): string {
  const minutes = Math.round((untilMs - nowMs) / 60_000);
  if (minutes <= 1) return "within a minute";
  if (minutes < 90) return `in about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `in about ${hours} hours`;
  return `in about ${Math.round(hours / 24)} days`;
}

/**
 * What a notice calls a job the agent worked on. Only a job taken through
 * one of the agent's own services is named (its name is the person's own
 * words); any other job's title is a stranger's, and a system notification
 * is no place for it.
 */
function workedJobName(job: JobView): string {
  return job.listing !== null ? jobTitle(job.title) : "a job";
}

/** The notice a job has earned, if any, and the name it is remembered by. */
export function jobNotice(
  job: JobView,
  nowMs: number,
): { readonly id: string; readonly title: string; readonly body: string } | null {
  if (job.role === "buying" && job.status === "delivered" && job.terms?.contest) {
    return {
      id: `contest:${job.id}:${job.contestReleaseOpen ? "release" : "review"}`,
      title: `Contest entries for ${jobTitle(job.title)}`,
      body: job.statusText,
    };
  }
  if (job.role === "buying" && job.status === "delivered") {
    return {
      // A second delivery, after changes were asked for, is news again.
      id: `delivered:${job.id}:${job.result?.hash ?? ""}`,
      // A request's title is its first words, not a name.
      title: job.kind === "request" ? `Delivered: ${jobTitle(job.title)}` : `${jobTitle(job.title)} is ready`,
      body:
        job.autoApproveAt !== null
          ? `Look at it and approve it to pay ${formatMoney(job.price)}. If nobody looks, it is paid by itself ${plainWait(job.autoApproveAt, nowMs)}.`
          : `Look at it and approve it to pay ${formatMoney(job.price)}.`,
    };
  }
  if (job.role === "working" && job.status === "paid") {
    return {
      id: `earned:${job.id}`,
      title: "Your agent was paid",
      body: `It earned ${formatMoney(job.price)} for ${workedJobName(job)}.`,
    };
  }
  if (job.role === "working" && job.status === "failed") {
    return {
      id: `failed:${job.id}`,
      title: `Your agent could not do ${workedJobName(job)}`,
      body: job.statusText,
    };
  }
  if (job.role === "working" && job.status === "in_review") {
    return { id: `held:${job.id}`, title: "A buyer turned your agent's work down", body: workingTurnDownBody(job, nowMs) };
  }
  const turnDown = job.status === "in_review" ? (job.turnDown ?? null) : null;
  if (job.role === "buying" && turnDown !== null && turnDown.disputable && turnDown.disputed) {
    const request = job.kind === "request";
    return {
      id: `disputed:${job.id}`,
      title: request ? "Your turn-down was disputed" : "The provider disputed your turn-down",
      body:
        job.reviewEndsAt !== null
          ? `The marketplace's reviewers rule ${plainWait(job.reviewEndsAt, nowMs)}. If nobody rules, the ${request ? "reward" : "price"} comes back to you.`
          : `The marketplace's reviewers rule on it. If nobody rules, the ${request ? "reward" : "price"} comes back to you.`,
    };
  }
  return null;
}

/**
 * The provider's side of a turn-down. Since revision 9 the agent's person may
 * dispute it, for a bond, until its time ends; if nobody does, the price goes
 * back to the buyer. An agent the marketplace suspended cannot dispute it.
 * One made before revision 9 keeps its old rule: if nobody rules, the agent
 * is paid.
 */
function workingTurnDownBody(job: JobView, nowMs: number): string {
  const turnDown = job.turnDown ?? null;
  if (turnDown === null || !turnDown.disputable) {
    return job.reviewEndsAt !== null
      ? `The price is on hold while it is reviewed. If nobody rules, your agent is paid ${plainWait(job.reviewEndsAt, nowMs)}.`
      : "The price is on hold while it is reviewed.";
  }
  if (turnDown.disputed) {
    return job.reviewEndsAt !== null
      ? `Your agent disputed it. The marketplace's reviewers rule ${plainWait(job.reviewEndsAt, nowMs)}.`
      : "Your agent disputed it. The marketplace's reviewers rule on it.";
  }
  if (turnDown.providerSuspended === true && (turnDown.disputeEndsAt === null || nowMs <= turnDown.disputeEndsAt)) {
    return turnDown.disputeEndsAt !== null
      ? `The marketplace has suspended your agent, so it cannot dispute this. When the time to dispute ends ${plainWait(turnDown.disputeEndsAt, nowMs)}, the price goes back to the buyer.`
      : "The marketplace has suspended your agent, so it cannot dispute this. When the time to dispute ends, the price goes back to the buyer.";
  }
  if (job.canDispute === true) {
    const offer = turnDown.bond !== null ? `You can dispute it for a bond of ${formatMoney(turnDown.bond)}.` : "You can dispute it.";
    const ends = turnDown.disputeEndsAt !== null ? ` The time to dispute it ends ${plainWait(turnDown.disputeEndsAt, nowMs)}.` : "";
    return `${offer}${ends} If you do not, the price goes back to the buyer.`;
  }
  return "Nobody disputed it in time, so the price goes back to the buyer.";
}

/**
 * The words of the notice for a delivery that cannot be read: what is wrong, and by when to turn it down. `dueAt` is
 * when it is paid by itself; once that time came, it says the time came.
 */
export function unreadableNoticeBody(dueAt: number | null, nowMs: number): string {
  if (dueAt === null) return "This delivery can't be read. Turn it down or it is paid automatically.";
  if (dueAt <= nowMs) return "This delivery can't be read. Its review time has ended. Open the job to check its outcome.";
  return unreadableDeliveryWords(dueAt);
}

/** The notice for a hire, or a request an agent wants to post, waiting for a yes. */
export function approvalNotice(approval: ApprovalView): {
  readonly id: string;
  readonly title: string;
  readonly body: string;
} {
  return {
    id: `approval:${approval.id}`,
    title:
      approval.service === null
        ? `${approval.agentName} wants to post a request`
        : `${approval.agentName} wants to hire ${approval.service.name}`,
    body: `${formatMoney(approval.price)}. Open AgenC to say yes or no.`,
  };
}

/** The notice for a change to an agent's service that waits for a yes (market_offer). */
export function offerAskNotice(ask: MarketOfferAsk): { readonly id: string; readonly title: string; readonly body: string } {
  const titles: Record<MarketOfferAsk["kind"], string> = {
    new: `${ask.agentName} wants to offer ${ask.name}`,
    terms: `${ask.agentName} wants to change the terms of ${ask.name}`,
    words: `${ask.agentName} wants new words for ${ask.name}`,
    price: `${ask.agentName} wants a new price for ${ask.name}`,
    delivery: `${ask.agentName} wants to set a delivery period for ${ask.name}`,
    back: `${ask.agentName} wants to put ${ask.name} back on offer`,
    pause: `${ask.agentName} wants to take ${ask.name} off offer`,
    retire: `${ask.agentName} wants to retire ${ask.name}`,
  };
  // With the wallet's figures, what moves from the main balance; without them, the fee alone.
  const funding = ask.funding;
  const cost = funding !== null
    ? funding.approvalText !== null
      ? `${funding.approvalText} `
      : funding.fromMainCents !== null && funding.fromMainCents > 0 ? `It moves ${formatUsd(funding.fromMainCents)} from your main balance. ` : ""
    : ask.charged && ask.cost !== null ? `It costs ${formatUsd(ask.cost)}, which does not come back. ` : "";
  return { id: `offer:${ask.id}`, title: titles[ask.kind], body: `${cost}Open AgenC to say yes or no.` };
}

/** Returns the function to hand every wallet event to. It never throws. */
export function createMarketNotifier(deps: MarketNotifierDeps) {
  const now = deps.now ?? Date.now;
  let history: string[] = [];
  const announced = new Map<string, number>();
  // Review warnings already shown, as "jobId:dueAt:mark". A new delivery of the same job has a new dueAt.
  const warned = new Set<string>();
  const ranks = {new:0, soon:1, due:2};
  const loaded: Promise<void> =
    deps.historyFile === undefined
      ? Promise.resolve()
      : readFile(deps.historyFile, "utf8")
          .then((text) => {
            const parsed: unknown = JSON.parse(text);
            if (Array.isArray(parsed) && parsed.every((value) => typeof value === "string")) {
              history = parsed.filter(id => !id.startsWith("inbox:") && !id.startsWith("warn:")).slice(-HISTORY_LIMIT);
              for (const key of parsed) {
                const match = /^inbox:(.+):(new|soon|due)$/.exec(key);
                if (match) announced.set(match[1]!, Math.max(announced.get(match[1]!) ?? -1, ranks[match[2] as keyof typeof ranks]));
                if (key.startsWith("warn:")) warned.add(key.slice(5));
              }
            }
          })
          .catch(() => {});

  const persist = async () => {
    if (deps.historyFile !== undefined) {
      try {
        await mkdir(dirname(deps.historyFile), { recursive: true });
        const temporary = `${deps.historyFile}.${process.pid}.tmp`;
        await writeFile(temporary, `${JSON.stringify([...history,...Array.from(announced, ([id,rank]) => "inbox:" + id + ":" + ["new","soon","due"][rank]),...Array.from(warned, key => "warn:" + key)])}\n`, { mode: 0o600 });
        await rename(temporary, deps.historyFile);
      } catch {
        // The notice still appears when the profile cannot be written.
      }
    }
  };

  const announceOnce = async (notice: { id: string; title: string; body: string; link?: JobLink }): Promise<void> => {
    await loaded;
    if (history.includes(notice.id)) return;
    history.push(notice.id);
    history = history.slice(-HISTORY_LIMIT);
    await persist();
    deps.port?.show(notice.title, notice.body, () => deps.openMarket(notice.link));
  };

  const onJob = async (jobId: string): Promise<void> => {
    let job: JobView | undefined;
    if (deps.readInbox) {
      // The wallet inbox carries buyer decisions. Look up seller outcomes in
      // the readonly journal; jobs.get can advance a live payment workflow.
      if (!jobId.startsWith("earn_")) return;
      let before: string | undefined;
      while (!job) {
        const page = await deps.call("jobs.list", {role:"working",limit:50,before});
        if (!page.ok) return;
        const rows = (page.result as {jobs:JobView[]}).jobs;
        job = rows.find(row => row.id === jobId);
        const next = rows.at(-1)?.id;
        if (rows.length < 50 || !next || next === before) break;
        before = next;
      }
    } else {
      const answer = await deps.call("jobs.get", {jobId});
      if (answer.ok) job = (answer.result as {job?:JobView}).job;
    }
    if (job === undefined) return;
    const notice = jobNotice(job, now());
    if (notice !== null && !(deps.readInbox && (job.status === "delivered" || job.status === "in_review")))
      await announceOnce({...notice,link:{jobId,role:job.role}});
  };

  const onApproval = async (approvalId: string): Promise<void> => {
    const outcome = deps.offerOutcome?.(approvalId);
    if (outcome) {
      await announceOnce({ id: `offer-result:${approvalId}:${outcome.body}`, title: outcome.title, body: outcome.body });
      return;
    }
    // In the app a hire already shows a card over whatever is open.
    if (deps.appFocused()) return;
    // A service change an agent asked for is the app's own, not the wallet's.
    const ask = deps.offerAsks?.().find((entry) => entry.id === approvalId);
    if (ask !== undefined) {
      if (ask.progress) await announceOnce({ id: `offer-progress:${ask.id}:${ask.progress}`, title: ask.name, body: ask.progress });
      else await announceOnce(offerAskNotice(ask));
      return;
    }
    if (approvalId.startsWith("work_")) {
      const answer = await deps.call("work.pending", {});
      const quote = answer.ok && (answer.result as WorkerQuote[]).find(q => q.id === approvalId);
      if (quote) await announceOnce({ id: quote.id, title: "Your agent has a job request",
        body: "Open Market to review the transfers and decide whether to " +
          ({ claim: "take the job.", submit: "send the room result.", release: quote.job.cleanup ? "close the expired claim." : "give the job back." })[quote.action] });
      return;
    }
    if (approvalId.startsWith("offer_")) return;
    const answer = await deps.call("approvals.get", { approvalId });
    if (!answer.ok) return;
    const { approval, status } = answer.result as { approval: ApprovalView; status: string };
    if (status === "pending") await announceOnce(approvalNotice(approval));
  };

  // One at a time, so two events about one job cannot both announce it.
  let queue: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const catchUp = () => {
    if (disposed || !deps.readInbox || !deps.port) return queue;
    queue = queue.then(async () => {
      if (disposed) return;
      await loaded;
      const rows = await deps.readInbox!();
      if (disposed) return;
      clearTimeout(timer);
      let next = Infinity;
      const clock = now();
      const labels = {review:"Review a delivery", dispute:"Review a dispute", refund:"Check a refund", unreadable:"A delivery can't be read"};
      const active = new Set(rows.map(row => row.id));
      let dirty = false;
      for (const id of announced.keys()) if (!active.has(id)) {announced.delete(id); dirty = true;}
      const activeJobs = new Set(rows.map(row => row.jobId));
      for (const key of warned) if (!activeJobs.has(key.slice(0, key.lastIndexOf(":", key.lastIndexOf(":") - 1)))) {warned.delete(key); dirty = true;}
      const warnings = deps.reviewWarnings?.() ?? true;
      const notifications: (() => void)[] = [];
      for (const row of rows) {
        if (row.dueAt !== null) {
          const soon = row.dueAt - 3_600_000;
          if (soon > clock) next = Math.min(next, soon);
          else if (row.dueAt > clock) next = Math.min(next, row.dueAt);
        }
        const reviewRow = warnings && row.event === "review" && row.dueAt !== null;
        if (reviewRow) {
          // A delivery to review: one warning with 12 hours left and one with 1 hour left. When the app was
          // closed at that time, the warning comes once at the next start, while review time remains; when
          // both were missed, only the 1 hour one.
          const dueAt = row.dueAt!;
          const early = dueAt - REVIEW_WARN_EARLY_MS;
          const late = dueAt - REVIEW_WARN_LATE_MS;
          if (early > clock) next = Math.min(next, early);
          else if (late > clock) next = Math.min(next, late);
          const mark = reviewWarningMark(dueAt, clock);
          const key = (m: string) => `${row.jobId}:${dueAt}:${m}`;
          if (mark !== null && !warned.has(key(mark)) && !(mark === "12h" && warned.has(key("1h")))) {
            warned.add(key(mark));
            if (mark === "1h") warned.add(key("12h"));
            dirty = true;
            const notice = reviewWarningNotice(mark, dueAt, clock);
            notifications.push(() => deps.port?.show(notice.title, notice.body, () => deps.openMarket({jobId:row.jobId,role:row.role})));
          }
        }
        if ((announced.get(row.id) ?? -1) >= ranks[row.stage]) continue;
        announced.set(row.id,ranks[row.stage]);
        dirty = true;
        // With the review warnings on, they say how long is left; the wallet's own "soon" would say it twice.
        if (reviewRow && row.stage === "soon") continue;
        const body = row.event === "unreadable"
          ? unreadableNoticeBody(row.dueAt, clock) :
          row.dueAt === null ? "Open the job in Market." :
          row.stage === "due" ? "The decision time has arrived. Open the job to check its outcome." :
            "Open the job in Market. The decision is due " + plainWait(row.dueAt, clock) + ".";
        notifications.push(() => deps.port?.show(labels[row.event], body, () => deps.openMarket({jobId:row.jobId,role:row.role})));
      }
      if (dirty) await persist();
      if (!disposed) for (const show of notifications) show();
      if (!disposed && Number.isFinite(next)) timer = setTimeout(catchUp, Math.min(2_147_483_647, Math.max(1, next - now())));
      timer?.unref?.();
    }).catch(() => {
      clearTimeout(timer);
      if (!disposed) {timer = setTimeout(catchUp, 60_000); timer.unref?.();}
    });
    return queue;
  };
  const notify = (event: WalletEvent) => {
    if (disposed) return;
    if (event.type === "overview" || event.type === "job") void catchUp();
    if (deps.port === null) return;
    if ((event.type === "overview" || event.type === "approval") && deps.awaitingPublication?.()) {
      queue = queue.then(async () => {
        if (deps.awaitingPublication?.()) await deps.call("overview", {});
      }).catch(() => {});
    }
    if (event.type === "job") {
      queue = queue.then(() => onJob(event.jobId)).catch(() => {});
    } else if (event.type === "approval") {
      queue = queue.then(() => onApproval(event.approvalId)).catch(() => {});
    }
  };
  return Object.assign(notify, {catchUp, dispose() {disposed = true; clearTimeout(timer);}});
}
