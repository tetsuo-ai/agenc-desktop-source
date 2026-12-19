import { jobTitle } from "../../../../shared/jobTitle.js";
import { creditAmount } from "../../../../shared/usdcCredits.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { useHeldPrice } from "./heldReward.js";
import { JobMargin } from "./JobMargin.js";
import { JobReceipt } from "./MoneyHistory.js";
import { workingEmptyWords } from "./workingEmpty.js";
import { jobStartedAt } from "./jobWords.js";
import { BuyerEvidence, CollectedDelivery, ExchangeThread, hasPrivateDelivery } from "./JobExchangePanels.js";
import { SellerStars, sellerRowStars } from "./SellerStars.js";
import { BundledRating, PaidJobControls, ratingCall, shownRating, SupplierTimeline } from "./ConnectedJobPanels.js";
import { TermsSummary, whenWords } from "./JobTerms.js";
import { InquiryTermsRows } from "./InquiryTerms.js";
import { MarketWorkerJobs } from "./MarketWorkerJobs.js";
/**
 * Market, Jobs: what the person's agents are paying for and what they are
 * working on. A delivery opens by itself, because it is the one thing here
 * that waits for the person.
 */

import { ReviewHistory, ReviewTerms, readReviewFiles, reviewAmount, useReviewRecord } from "./JobReview.js";
import type { ReviewAction, ReviewDraft, ReviewQuote } from "../../../../vendor/agenc-wallet/reviews.js";
import { tabListKeys } from "../../chatKeyboard.js";
import { ChatDialog } from "../ModalOverlay.js";
import { timelineEnabled } from "../../timeline.js";
import { ContestEntries } from "./ContestEntries.js";
import { walletNamesOf, type WalletNames } from "./contestWords.js";
import { useEffect, useId, useRef, useState } from "react";
import { isPictureType, type DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import type { AgentView, JobResult, JobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { MissingDeliveryFiles, type CheckedDeliveryFiles } from "./MissingDeliveryFiles.js";
import { decidedUnread, DeliveryReadWarning, DeliveryUnread, unreadWaitLines } from "./DeliveryUnread.js";
import { decisionReady } from "./decisionReady.js";
import { workingJobText } from "./roomResultWords.js";
import { ExactAmount } from "./SellerQuote.js";
import { marketCall, marketDollars, readWholeDelivery, timeAgo, useNow, useWholeJob, whenMarketShown, type MarketData, type WholeJobState } from "../../market.js";
import { MarketTicker } from "./MarketTicker.js";
import { reviewPayers, reviewShortfall, type ReviewPayer } from "./reviewMoney.js";
import { sellerTurnDownView } from "./sellerTurnDown.js";
import { decisionOffered, decisionTermsWords, unsentDecision } from "./unsentDecision.js";
import { ReviewNeedsMoney } from "./ReviewNeedsMoney.js";
import { ActionError, CopyValue, Stars, openWebAddress, useAction } from "./parts.js";
import { DeliveryAddresses, DeliveryText } from "./DeliveryText.js";
import { approveAndPayLabel } from "./plainWords.js";
import { approveBlocked, CHECKING_FILES, TERMS_UNREAD } from "./approveBlocked.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import {
  disputeWarning,
  firstRecordSentence,
  jobStatusText,
  moneyShortText,
  suspendedNote,
  turnDownFacts,
  turnDownLabel,
  turnDownStage,
  turnDownStep,
  turnDownWarning,
  type TurnDownStage,
} from "./turnDown.js";

type Tone = "wait" | "go" | "act" | "done" | "bad";

function fileSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} bytes` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * One file that came with a delivery. A picture is shown here; any file can
 * be saved. The bytes come from the delivery store by way of the app, which
 * hands them over only when they are the file the delivery listed.
 */
function DeliveryFileRow({ jobId, file }: { readonly jobId: string; readonly file: DeliveryFile }) {
  const picture = isPictureType(file.type);
  const [shown, setShown] = useState<{ status: "loading" } | { status: "ready"; src: string } | { status: "failed"; why: string }>(
    { status: "loading" },
  );
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!picture) return;
    let current = true;
    const cancel = whenMarketShown(() => void marketCall("jobs.file", { jobId, sha256: file.sha256 }).then(
      (answer) => {
        if (current) setShown({ status: "ready", src: `data:${file.type};base64,${answer.file.base64}` });
      },
      (error: unknown) => {
        if (current) setShown({ status: "failed", why: error instanceof Error ? error.message : "The picture could not be loaded." });
      },
    ));
    return () => {
      current = false;
      cancel();
    };
  }, [jobId, file.sha256, file.type, picture]);

  const save = (): void => {
    setSaving(true);
    void window.agenc.marketSaveFile(jobId, file.sha256).then((result) => {
      setSaving(false);
      if (result.ok) setSaved(`Saved to ${result.path}`);
      else if (!result.cancelled) setSaved(result.message);
    });
  };

  return (
    <li className="market-file">
      {picture && shown.status === "ready" && <img className="market-file-picture" src={shown.src} alt={file.name} />}
      {picture && shown.status === "loading" && <p className="market-muted market-line-loading">Loading the picture</p>}
      {picture && shown.status === "failed" && <p className="market-warn">{shown.why}</p>}
      <div className="market-file-line">
        <span className="market-file-name">{file.name}</span>
        <span className="market-muted">{fileSize(file.bytes)}</span>
        <button type="button" className="market-button" disabled={saving} onClick={save}>Save</button>
      </div>
      {saved !== null && <small className="market-muted">{saved}</small>}
    </li>
  );
}

function DeliveryFiles({ jobId, files }: { readonly jobId: string; readonly files: readonly DeliveryFile[] }) {
  return (
    <ul className="market-files" aria-label="Files that came with the delivery">
      {files.map((file) => <DeliveryFileRow key={file.sha256} jobId={jobId} file={file} />)}
    </ul>
  );
}

/** A link the person may open from here: a web address, and nothing else. */
export function isWebAddress(address: string): boolean {
  return /^https:\/\/[^\s]+$/i.test(address);
}

/**
 * A job's delivery, for the buyer and for the provider's own agent alike
 * (agenc-protocol #357 keeps the seller's copy). It is the provider's work, so
 * it is shown as data: its text as plain text, with web addresses as links to
 * open in the browser and never as markup; the link the provider gave with
 * it, beside the text too, written out in full and clickable only when it is
 * a web address; and its files. A long delivery shows its start, and the
 * rest when the person asks (`jobs.delivery`).
 */
export function JobDelivery({ job, result, whole, onWhole, review }: {
  readonly job: JobView;
  readonly result: JobResult;
  readonly review?: (ReviewQuote & CheckedDeliveryFiles) | null | undefined;
  /** Reading the rest: idle, under way, or why it could not be read. */
  readonly whole: "idle" | "reading" | { readonly failed: string };
  readonly onWhole: () => void;
}) {
  const buying = job.role === "buying";
  const link = result.uri;
  const files = result.files ?? [];
  return (
    <>
      <h4>{buying ? "Delivery" : "What your agent delivered"}</h4>
      {buying && job.status === "delivered" && <MissingDeliveryFiles acceptance={job.acceptance}
        files={result.verified && !job.previewTruncated ? result.files : undefined}
        checked={review?.deliveryHash === result.hash ? review : undefined} />}
      {result.text !== null && <DeliveryText text={result.text} also={link !== null && !isWebAddress(link) ? [link] : []} />}
      {result.text !== null && result.textTruncated === true && (
        <p className="market-delivery-link">
          <span className="market-muted">This is the start of the delivery.</span>
          {whole === "reading" ? <MarketTicker text="reading the rest" /> : (
            <button type="button" className="market-button" onClick={onWhole}>Show all of it</button>
          )}
        </p>
      )}
      {typeof whole === "object" && <p className="market-warn">{whole.failed}</p>}
      {link !== null && result.text === null && isWebAddress(link) && (
        <p className="market-delivery-file">
          <span>
            The delivery is a picture or a file, so it opens in your browser.
            <span className="market-delivery-address">{link}</span>
          </span>
          <button type="button" className="market-button" onClick={() => openWebAddress(link)}>
            Open the delivery
          </button>
        </p>
      )}
      {link !== null && isWebAddress(link) && result.text !== null && (
        <p className="market-delivery-link">
          <span className="market-muted">It also came with a link:</span>
          <span className="market-delivery-address">{link}</span>
          <button type="button" className="market-link" onClick={() => openWebAddress(link)}>Open the link</button>
        </p>
      )}
      {/* rt13-a 3: an address this app does not open (agenc://) goes behind Details. */}
      {link !== null && !isWebAddress(link) && (
        result.text === null && <>
          <p className="market-muted">It came with an address this app does not open.</p>
          <DeliveryAddresses addresses={[link]} />
        </>
      )}
      {result.text === null && link === null && files.length === 0 && (
        <p className="market-muted">
          {buying
            ? "The provider delivered, but did not publish the result where this app can fetch it. Ask them for it before you approve."
            : "Your agent delivered, but the delivery could not be read here."}
        </p>
      )}
      {result.text !== null && !result.verified && (
        <p className="market-warn">This could not be checked against what the provider recorded.</p>
      )}
      {files.length > 0 && <DeliveryFiles jobId={job.id} files={files} />}
    </>
  );
}

/**
 * A job the list shortened, while it is read whole or after that failed. Its
 * buttons that judge the work wait until it is whole.
 */
export function WholeJobNote({ state, onRetry }: { readonly state: WholeJobState; readonly onRetry: () => void }) {
  if (state === "whole") return null;
  if (state === "reading") {
    return <p className="market-muted"><MarketTicker text="reading all of this job" /></p>;
  }
  return (
    <p className="market-delivery-link">
      <span className="market-warn">Only part of this job could be shown. {state.failed}</span>
      <button type="button" className="market-button" onClick={onRetry}>Try again</button>
    </p>
  );
}

/** The checks the delivery has to pass, as the buyer wrote them: plain lines, never instructions. */
export function JobAcceptance({ job }: { readonly job: JobView }) {
  const checks = (job.acceptance ?? []).filter((line) => line.trim().length > 0);
  const terms = job.terms && <><TermsSummary terms={job.terms} marketplaceDeadline={job.marketplaceDeadline} reviewClosesAt={job.autoApproveAt} /><InquiryTermsRows terms={job.terms} /></>;
  if (checks.length === 0) return terms ?? null;
  return (
    <>
      {terms}
      <h4>{job.role === "buying" ? "Checks you asked for" : "Checks the buyer asked for"}</h4>
      <ul className="market-acceptance">
        {checks.map((line, index) => <li key={index}>{line}</li>)}
      </ul>
    </>
  );
}

/** Amber for what waits for the person, green for money that moved, red only for what went wrong. */
const STATUS_TONE: Record<JobView["status"], Tone> = {
  needs_approval: "act",
  declined: "wait",
  starting: "wait",
  waiting: "wait",
  working: "go",
  changes_requested: "go",
  delivered: "act",
  in_review: "wait",
  paid: "done",
  refunded: "wait",
  problem: "bad",
  failed: "bad",
};

const STATUS_LABEL: Record<JobView["status"], string> = {
  needs_approval: "needs your ok",
  declined: "not approved",
  starting: "starting",
  waiting: "waiting",
  working: "working",
  changes_requested: "changes asked",
  delivered: "delivered",
  in_review: "in review",
  paid: "paid",
  refunded: "cancelled",
  problem: "problem",
  failed: "did not start",
};

/**
 * The word on a job's line. A job the person's agent took and could not
 * finish did start: it is not done. A turn-down reads as where it stands. A
 * refund after a delivery was a turn-down that gave the price back, and on
 * the provider's side a job that went back to the buyer was not paid.
 */
export function statusLabel(job: JobView, now: number = Date.now()): string {
  if (job.role === "working" && job.status === "failed") return "not done";
  const stage = turnDownStage(job, now);
  if (stage !== null) return turnDownLabel(stage);
  if (job.status === "refunded") {
    if (job.role === "working") return "not paid";
    if (job.result != null) return "refunded";
  }
  return STATUS_LABEL[job.status];
}

/** A turned-down delivery the person may still dispute waits for them, like a delivery to look at. */
export function statusTone(job: JobView, now: number = Date.now()): Tone {
  return job.role === "working" && turnDownStage(job, now) === "dispute_open" ? "act" : STATUS_TONE[job.status];
}

/** What waits for the person on this job: a delivery to look at, or a turn-down of their agent's work they may dispute. */
function needsPerson(job: JobView, now: number): boolean {
  return job.status === "delivered" || (job.role === "working" && turnDownStage(job, now) === "dispute_open");
}

/** A job that is still going somewhere. */
export function isOpenJob(job: JobView): boolean {
  return !["paid", "refunded", "declined", "failed"].includes(job.status);
}

/** A request the person or one of their agents posted for anyone to take. */
function isRequest(job: JobView): boolean {
  return job.role === "buying" && job.kind === "request";
}

/**
 * How far along a job is, as steps a person can count. Null for a job that
 * ended some other way, where steps would only mislead.
 */
function progress(job: JobView, now: number): { readonly steps: readonly string[]; readonly reached: number } | null {
  if (!publicationKnown(job)) return null;
  const turnedDown: TurnDownStage | null = turnDownStage(job, now);
  if (isRequest(job)) {
    // Posted, then someone takes it: the step that is lit is the one waited for.
    const steps = ["Posted", "Taken", "Delivered", "Paid"];
    switch (job.status) {
      case "starting":
        return { steps: ["Posting", ...steps.slice(1)], reached: 0 };
      case "waiting":
        return { steps, reached: 1 };
      case "working":
      case "changes_requested":
        return { steps, reached: 2 };
      case "delivered":
        return { steps, reached: 3 };
      case "in_review":
        return { steps: [...steps.slice(0, 3), turnDownStep(turnedDown ?? "legacy")], reached: 3 };
      case "paid":
        return { steps, reached: 4 };
      default:
        return null;
    }
  }
  const steps = job.role === "buying" ? ["Hired", "Working", "Delivered", "Paid"] : ["Taken", "Working", "Delivered", "Paid"];
  switch (job.status) {
    case "starting":
      return { steps: ["Starting", ...steps.slice(1)], reached: 0 };
    case "waiting":
    case "working":
    case "changes_requested":
      return { steps, reached: 1 };
    case "delivered":
      return { steps, reached: 3 };
    case "in_review":
      return { steps: [...steps.slice(0, 3), turnDownStep(turnedDown ?? "legacy")], reached: 3 };
    case "paid":
      return { steps, reached: 4 };
    default:
      return null;
  }
}

function Steps({ job, now }: { readonly job: JobView; readonly now: number }) {
  const state = progress(job, now);
  if (state === null) return null;
  return (
    <ol className="market-steps" aria-label="How far along this job is">
      {state.steps.map((label, index) => {
        const mark = index < state.reached ? "done" : index === state.reached ? "now" : "todo";
        return (
          <li key={label} className={`market-step market-step-${mark}`} aria-current={mark === "now" ? "step" : undefined}>
            <span className="market-step-dot" aria-hidden="true" />
            <span>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Cancel, or turn a delivery down: one request to the wallet. A failure for
 * want of money says what was missing in dollars.
 */
export async function sendRefund(job: JobView, agentName: string | null): Promise<void> {
  try {
    await marketCall("jobs.refund", { jobId: job.id });
  } catch (error) {
    throw moneyShortText(error, job, job.status === "delivered" ? "turn-down" : "cancel", agentName);
  }
}

/** Only funded jobs need this question. Declining a draft and reviewing a delivery have their own actions. */
function CancelJob({ job, refundQuote, disabled, onConfirm }: {
  readonly job: JobView;
  readonly refundQuote: string;
  readonly disabled: boolean;
  readonly onConfirm: () => Promise<boolean>;
}) {
  const [phase, setPhase] = useState<"idle" | "asking" | "sent">("idle");
  // Consume the confirmation synchronously, including two presses before React commits.
  const armed = useRef(false);
  const ask = () => { armed.current = true; setPhase("asking"); };
  const keep = () => { armed.current = false; setPhase("idle"); };
  const confirm = () => {
    if (disabled || !armed.current) return;
    armed.current = false;
    setPhase("sent");
    void onConfirm().then(ok => { if (!ok) setPhase("idle"); });
  };
  const what = isRequest(job) ? "reward" : "price";
  const record = firstRecordSentence(job, "cancel");
  return <>
    <button type="button" className="market-button" disabled={disabled || phase === "sent"} aria-haspopup="dialog" onClick={ask}>
      Cancel and get the {what} back
    </button>
    {phase === "asking" && !disabled && <ChatDialog className="overlay" label="Cancel this job?" onClose={keep}>
      <div className="dialog" onClick={event => event.stopPropagation()}>
        <h2>Cancel this job?</h2>
        <p className="dialog-sub" style={{ overflowWrap: "anywhere" }}>{jobTitle(job.title)}</p>
        <p className="dialog-sub">The job closes. {refundQuote}</p>
        {job.price.mint === USDC_MINT && <p className="dialog-sub">The USDC returns to the original balance or becomes a credit. Collect any credits on Home.</p>}
        {record && <p className="dialog-sub">{record}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn-secondary" autoFocus onClick={keep}>Keep job</button>
          <button type="button" className="btn-danger" onClick={confirm}>Cancel job</button>
        </div>
      </div>
    </ChatDialog>}
  </>;
}

/** Dispute a buyer's turn-down of the agent's work, after the person said yes on the job. */
export async function sendDispute(job: JobView, agentName: string | null): Promise<void> {
  try {
    await marketCall("jobs.dispute", { jobId: job.id });
  } catch (error) {
    throw moneyShortText(error, job, "dispute", agentName);
  }
}

/**
 * A turned-down job's clock and bond, under the sentence the wallet gives.
 * The job's address and the delivery's fingerprint, which a dispute is about,
 * wait behind Details.
 */
export function TurnDownFacts({ job, now }: { readonly job: JobView; readonly now: number }) {
  const stage = turnDownStage(job, now);
  if (stage === null) return null;
  const facts = turnDownFacts(job, now);
  const fingerprint = job.result?.hash ?? null;
  // The steps above already end with where the turn-down stands.
  return (
    <>
      {facts.length > 0 && (
        <dl className="market-facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {(job.task !== null || fingerprint !== null) && (
        <details className="market-details">
          <summary>Details</summary>
          <dl className="market-facts">
            {job.task !== null && <div><dt>Job</dt><dd><CopyValue text={job.task} /></dd></div>}
            {fingerprint !== null && <div><dt>Delivery fingerprint</dt><dd><code>{fingerprint}</code></dd></div>}
          </dl>
        </details>
      )}
    </>
  );
}

/** What the person reads on the job before saying yes to a turn-down. */
export function TurnDownWarning({ job }: { readonly job: JobView }) {
  return (
    <div className="market-warn-box" role="group" aria-label="Turn this delivery down">
      <strong>Turn this delivery down?</strong>
      <span>{turnDownWarning(job).join(" ")}</span>
    </div>
  );
}

/**
 * The provider's side of a revision 9 turn-down: dispute it, or let the price
 * go back to the buyer. A dispute puts the agent's bond at risk, so the first
 * button only asks, here on the job, and only "Yes, dispute it" sends
 * anything. Nothing disputes by itself. A provider that is busy with another
 * job or not taking jobs may dispute; the wallet says when it may
 * (`job.canDispute`). One the marketplace suspended may not, and where the
 * button would be the job says so. `canAsk` false: the terms read last no
 * longer offer a dispute. Terms that could not be read take nothing away: the
 * question opens and reads them (0.1.22 K: the button stayed disabled while
 * they could not be read, so a dispute that was not sent could not go again).
 */
export function DisputeOffer({ job, agentName, now, confirming, busy, canAsk = true, canConfirm = true, onAsk, onConfirm, onCancel }: {
  readonly job: JobView;
  readonly agentName: string | null;
  readonly now: number;
  readonly confirming: boolean;
  readonly canAsk?: boolean;
  readonly canConfirm?: boolean;
  readonly busy: boolean;
  readonly onAsk: () => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  if (job.canDispute !== true) {
    const why = suspendedNote(job, now);
    return why === null ? null : <p className="market-muted">{why}</p>;
  }
  if (!confirming) {
    return (
      <div className="market-actions">
        <button type="button" className="market-button" disabled={busy || !canAsk} onClick={onAsk}>
          Dispute this turn-down
        </button>
      </div>
    );
  }
  return (
    <>
      <div className="market-warn-box" role="group" aria-label="Dispute this turn-down">
        <strong>Dispute this turn-down?</strong>
        <span>{disputeWarning(job, agentName).join(" ")}</span>
      </div>
      <div className="market-actions">
        <button type="button" className="market-button market-button-danger" disabled={busy || !canConfirm} onClick={onConfirm}>
          Yes, dispute it
        </button>
        <button type="button" className="market-button" disabled={busy} onClick={onCancel}>
          Never mind
        </button>
        {busy && <MarketTicker text="disputing" />}
      </div>
    </>
  );
}

export function reviewRowWarning(job: Pick<JobView, "role" | "status" | "autoApproveAt">, now: number): boolean {
  return job.role === "buying" && job.status === "delivered" && job.autoApproveAt != null
    && job.autoApproveAt > now && job.autoApproveAt - now < 12 * 3_600_000;
}

export function ReviewTimeLeft({ job, now }: {
  job: Pick<JobView, "role" | "status" | "autoApproveAt">;
  now: number;
}) {
  if (job.role !== "buying" || job.status !== "delivered" || job.autoApproveAt == null) return null;
  const left = job.autoApproveAt - now;
  if (left <= 0) return <span className="market-muted">Review time ended</span>;
  const minutes = Math.ceil(left / 60_000);
  const hours = Math.floor(minutes / 60);
  const time = hours ? hours + "h" + (minutes % 60 ? " " + minutes % 60 + "m" : "") : minutes + "m";
  return <span className={reviewRowWarning(job, now) ? "market-warn" : "market-muted"}>Review time left: {time}</span>;
}

/**
 * What differs between an opened job's row in the list and the same job read whole (`jobs.get`), or null when they
 * agree. A list read while the window rested can be older than the whole read (0.1.30: a delivered job's row still said
 * "changes asked", so its card showed when the review closes but no Accept).
 */
export function staleRowKey(row: JobView, whole: JobView, state: WholeJobState): string | null {
  if (state !== "whole" || whole === row || whole.id !== row.id) return null;
  if (whole.status === row.status && whole.canApprove === row.canApprove) return null;
  return `${row.id} ${row.status}>${whole.status} ${String(row.canApprove)}>${String(whole.canApprove)}`;
}

/** Only the opened job can certify the unclaimed refund. A list can predate a claim or a pending send. */
export function cancellationQuote(row: JobView, whole: JobView & { refundQuote?: string }, state: WholeJobState): string | null {
  if (state !== "whole" || row.id !== whole.id || !whole.task || row.task !== whole.task ||
      whole.role !== "buying" || whole.terms?.contest || !whole.canRefund || row.status !== whole.status ||
      (whole.status !== "starting" && whole.status !== "waiting")) return null;
  const quote = whole.refundQuote;
  return typeof quote === "string" && quote.trim() ? quote : null;
}

function publicationKnown(job: JobView): boolean {
  const verified = (job as JobView & { publicationVerified?: boolean }).publicationVerified;
  return job.status === "waiting" ? verified === true : verified !== false;
}

function JobRow({ job, stale, features, agentName, focused, onFocused, refresh, recheckJobs, walletNames, payers = [], workAsks }: {
  readonly stale?: boolean;
  features: readonly string[];
  /** The worker cards waiting for the person: a held job's Submit card says its result is ready. */
  readonly workAsks?: readonly WorkerQuote[];
  /** The person's own wallets by address, to name them in a contest (rt12-a 3). */
  readonly walletNames?: WalletNames;
  readonly job: JobView;
  readonly agentName: string | null;
  /** Another screen asked for this job to be shown. */
  readonly focused: boolean;
  readonly onFocused: () => void;
  readonly refresh: () => void;
  readonly recheckJobs?: MarketData["recheckJobs"];
  /** The main balance and each agent's own money, so a short payer is named before the press. */
  readonly payers?: readonly ReviewPayer[];
}) {
  const now = useNow();
  const waitsForPerson = needsPerson(job, now);
  const [open, setOpen] = useState(waitsForPerson || focused);
  // The one copy of the stars paid with an approval: the rating quote the person reviewed, and the
  // review quote of the card it was reviewed on. The rating control draws from it and the approval
  // sends it, so a card that shows no rating pays for none.
  const [stars, setStars] = useState<{ readonly reviewQuoteId: string; readonly quote: import("../../../../vendor/agenc-wallet/money-operations.js").RatingQuote } | null>(null);
  // A delivery, and a turn-down of the agent's work it may still dispute, are
  // what need the person: open them for them.
  const waited = useRef(waitsForPerson);
  useEffect(() => {
    if (waitsForPerson && !waited.current) setOpen(true);
    waited.current = waitsForPerson;
  }, [waitsForPerson]);
  const row = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (!focused) return;
    setOpen(true);
    row.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    onFocused();
  }, [focused, onFocused]);
  const [asking, setAsking] = useState(false);
  const [turningDown, setTurningDown] = useState(false);
  const [disputing, setDisputing] = useState(false);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [terms, setTerms] = useState<ReviewQuote | null>(null);
  const [references, setReferences] = useState<ReviewDraft["attachments"]>([]);
  const { record, retry, showGaps, paused, reading: termsReading } = useReviewRecord(job, open);
  const hasDisputeReceipt = record?.publication?.action === "dispute" && (record.publication.confirmed || !!record.publication.signature);
  const paymentBlocked = job.canApprove && record?.quote?.canPay === false;
  const checkingFiles = job.canApprove && record?.quote?.canPay === null;
  // The seller's row reads a turn-down as soon as it shows the buyer's reason (rt16-b bug 2).
  const seen = sellerTurnDownView(job, record, now);
  // 0.1.22 K: a decision the wallet knows was not sent. The job says so, and where the job still allows it,
  // its button opens it again with the same note and files.
  const unsent = unsentDecision(record);
  const offered = (decision: ReviewAction): boolean => decisionOffered(record, decision);
  const tryAgain = unsent !== null && (
    unsent.action === "dispute" ? seen.canDispute === true && offered("dispute")
    : unsent.action === "change" ? job.canAskChanges && offered("change")
    : unsent.action === "reject" ? job.canRefund && job.status === "delivered" && offered("reject")
    : job.canApprove);
  // The whole of a long delivery, once the person asked for it.
  const [delivery, setDelivery] = useState<{ readonly hash: string | null; readonly result: JobResult } | null>(null);
  const [reading, setReading] = useState<"idle" | "reading" | { readonly failed: string }>("idle");
  const action = useAction(refresh);
  const panelId = useId();
  // Opened, a row a list shortened is read whole: the request, the checks, the link and every file.
  const read = useWholeJob(job, open);
  const whole = read.job;
  // Different stale list snapshots can disagree with the same delivery. Only a
  // verified agreement or another delivery gives this row a new correction.
  const reread = useRef<string | null>(null);
  useEffect(() => {
    if (!open || read.state !== "whole" || whole.id !== job.id) return;
    if (staleRowKey(job, whole, read.state) === null) {
      reread.current = null;
      return;
    }
    const delivery = JSON.stringify([whole.task, whole.result?.hash, whole.autoApproveAt]);
    if (reread.current === delivery) return;
    reread.current = delivery;
    recheckJobs?.(job.role);
  }, [open, job, whole, read.state, recheckJobs]);
  // Approving or turning down judges the work: only with all of it on screen.
  const complete = read.state === "whole";
  const buying = job.role === "buying";
  const request = isRequest(job);
  const plain = !asking && !turningDown && !disputing;
  // rt15-a 2: a held job's row read $0.00 while its room worked; the reward is the job's own.
  const price = marketDollars(useHeldPrice(job, workAsks));
  const ratingCost = marketDollars(job.ratingCost);
  // A cancel, the person's or the automatic one, may still come: say what the first one costs.
  const refundQuote = cancellationQuote(job, whole, read.state);
  const recordNote =
    buying && (job.status === "waiting" || job.status === "working" || job.status === "changes_requested")
      ? firstRecordSentence(job, "either")
      : null;
  /** Whether the open decision already has its words that were not sent (or a draft's). */
  const filled = useRef(false);
  const begin = (decision: ReviewAction, draft?: Pick<ReviewDraft, "note" | "attachments">): void => {
    action.clear();
    setAsking(decision === "change");
    setTurningDown(decision === "reject");
    setDisputing(decision === "dispute");
    const quote = record?.quote?.actions.includes(decision) ? record.quote : null;
    setTerms(quote);
    // Opened before its terms could be read, the decision reads them now and takes them when they come (0.1.22 K).
    if (quote === null && record !== undefined) retry();
    // A decision the wallet knows was not sent opens with the note and files it had, to send again as they were.
    const words = draft ?? (unsent?.action === decision ? unsent.review : undefined);
    filled.current = words !== undefined;
    setNote(words?.note ?? "");
    setReferences(words?.attachments ?? []);
    setFiles([]);
  };
  const decision = asking ? "change" : turningDown ? "reject" : disputing && !hasDisputeReceipt ? "dispute" : null;
  useEffect(() => {
    if (decision !== null && terms === null && record?.quote?.actions.includes(decision)) setTerms(record.quote);
  }, [decision, terms, record?.quote]);
  // Opened before the record came, a decision takes its words that were not sent when the record brings them,
  // once, and only while the person has written nothing of their own.
  useEffect(() => {
    if (decision === null || filled.current || unsent?.action !== decision || !unsent.review) return;
    filled.current = true;
    if (note.trim() === "" && references.length === 0) {
      setNote(unsent.review.note);
      setReferences(unsent.review.attachments);
    }
  }, [decision, unsent, note, references]);
  // Files chosen for a note live in the file field. When it leaves the screen (the job is closed, or the
  // decision is put away) the field comes back empty, so the chosen files go with it.
  const fileField = open && decision !== null;
  useEffect(() => { if (!fileField) setFiles([]); }, [fileField]);
  const ratingOffered = open && features.includes("money-operations") && job.canApprove && whole.result !== null && job.kind === "hire" && !job.terms?.contest && plain && record?.quote?.canPay === true;
  const reviewQuoteId = record?.quote?.id;
  // Stars reviewed on another card (an earlier delivery's quote, or before the job was closed) are dropped.
  useEffect(() => { if (!ratingOffered) setStars(null); }, [ratingOffered, reviewQuoteId]);
  useEffect(() => { setStars(null); }, [job.id, reviewQuoteId]);
  const rating = shownRating(stars, ratingOffered, job.id, reviewQuoteId, now);
  // The stars the person picked stay picked while the same delivery is re-read and its review quote
  // renewed (rt8-a 4: the pick went back to "No rating" 2 s later). Closing the job, opening a decision,
  // or a new delivery puts them away.
  const pickFor = `${job.id}/${job.result?.hash ?? ""}`;
  const pickKept = open && plain && job.canApprove;
  const [pick, setPick] = useState<{ readonly key: string; readonly score: number } | null>(null);
  useEffect(() => { if (!pickKept) setPick(null); }, [pickKept]);
  const picked = pick !== null && pick.key === pickFor ? pick.score : 0;
  const approve = async (): Promise<unknown> => {
    // The button always answers: what keeps it from paying is said on the card (a tester's test of 0.1.16).
    const why = approveBlocked(complete, record, whole.result?.hash ?? null);
    if (why !== null) {
      if (why.reread) retry();
      throw new Error(why.text);
    }
    const quoteId = record!.quote!.id;
    if (rating === null) return marketCall("jobs.approve", { jobId: job.id, quoteId });
    // The card shows these stars and their cost. If that quote ran out this instant, pay nothing and say so.
    if (shownRating(stars, ratingOffered, job.id, quoteId, Date.now())?.id !== rating.id) {
      setStars(null);
      throw new Error("The rating quote expired. Review the rating cost again, or choose No rating.");
    }
    return ratingCall("jobs.approve", { jobId: job.id, quoteId, rating: rating.score, ratingQuoteId: rating.id });
  };
  const decisionQuote = plain ? record?.quote : terms;
  // Money the payer does not have is said before the press, with the way to add it (rt12-a bug 1).
  const short = decision !== null && decision !== "change" && terms ? reviewShortfall(decision, terms, payers) : null;
  // 0.1.23: a delivery nothing can be read for (never published, or not what was recorded) is turned down or sent
  // back without reading it, never paid (`decidedUnread`, `decisionReady`).
  const unread = decidedUnread(whole);
  const ready = decisionReady({ decision, short, terms, currentQuoteId: record?.quote?.id, note, complete,
    shownHash: whole.result?.hash ?? null, unread });
  // A private delivery is read with its own buttons on the job, never from the delivery store.
  const privateDelivery = hasPrivateDelivery(whole, features);
  // A delivery still read first (not fetched yet, or not reachable just now): looked for again at once.
  const waitsForDelivery = buying && (asking || turningDown) && whole.status === "delivered" && whole.result === null && !unread && !privateDelivery;
  const lookAgain = (): void => { void action.run(() => marketCall("jobs.get", { jobId: job.id })); };
  const confirm = (): void => {
    if (!decision || !terms || !ready) return;
    void action.run(async () => {
      try {
        await marketCall("jobs.confirmReview", { jobId: job.id, review: {
          action: decision, quoteId: terms.id, note: note.trim(), attachments: references, files: await readReviewFiles(files),
        } });
      } catch (error) {
        retry();
        if (decision !== "change") throw moneyShortText(error, job, decision === "reject" ? "turn-down" : "dispute", agentName);
        throw error;
      }
    }).then(ok => {
      if (ok) { setTurningDown(false); setDisputing(false); setAsking(false); retry(); }
    });
  };
  const refund = () => action.run(() => sendRefund(job, agentName));
  const held = stale || staleRowKey(job, whole, read.state) !== null;

  return (
    <li className={`market-job${open ? " open" : ""}`} ref={row}>
      <button type="button" className={reviewRowWarning(seen, now) ? "market-job-row market-warn" : "market-job-row"} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        <span className={`market-status market-status-${statusTone(seen, now)}`}>{statusLabel(seen, now)}</span>
        <span className="market-job-main">
          <strong>{jobTitle(job.title)}</strong>
          <span className="market-muted">{workingJobText(seen, workAsks, jobStatusText(seen), now)}</span>
          <ReviewTimeLeft job={seen} now={now} />
          {sellerRowStars(job) !== null && <span className="market-muted market-row-stars">{sellerRowStars(job)}</span>}
        </span>
        <span className="market-job-price">{price}</span>
        <svg className="market-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m3 4.5 3 3 3-3" />
        </svg>
      </button>
      {open && (
        <fieldset className="market-job-panel" id={panelId} disabled={held}>
          {features.includes("child-hires") && <SupplierTimeline job={job}/>}
          {"modelUsage" in whole && whole.modelUsage != null && <JobMargin
            usage={whole.modelUsage as import("react").ComponentProps<typeof JobMargin>["usage"]}
            credit={(whole as JobView & {settledSellerCredit?: JobView["price"] | null}).settledSellerCredit ?? null}/>}
          <Steps job={seen} now={now} />
          <WholeJobNote state={read.state} onRetry={read.retry} />
          <p className="market-muted market-job-when">
            {!buying ? "Taken" : !publicationKnown(whole) || ["starting", "needs_approval", "failed", "declined", "refunded", "problem"].includes(whole.status)
              ? "Created" : request ? "Posted" : "Hired"} {timeAgo(jobStartedAt(whole), now)}
            {agentName !== null ? ` by ${agentName}` : ""}
          </p>
          {whole.request && (
            <>
              <h4>{buying ? "You asked for" : "The request"}</h4>
              <blockquote className="market-request">{whole.request}</blockquote>
            </>
          )}
          <JobPartiesView job={whole}/>
          {features.includes("private-job-inputs") && whole.task && <>
            <ExchangeThread job={whole} features={features} refresh={refresh}/>
            {whole.role === "buying" && whole.status === "delivered" && <BuyerEvidence key={whole.result?.hash} job={whole} refresh={refresh}/>}
            {whole.role === "buying" && privateDelivery && (whole.status === "delivered" || whole.status === "paid") &&
              <CollectedDelivery key={"collect-" + (whole.result?.hash ?? whole.status)} job={whole} refresh={refresh}/>}
          </>}
          <JobAcceptance job={whole} />
          {whole.terms?.contest && (complete || whole.contestQuote || whole.contestEntries?.length) ? <ContestEntries key={whole.id} job={whole} refresh={refresh} names={walletNames} /> : null}
          {!buying && job.status === "delivered" && !whole.terms?.contest && (
            <p className="market-muted">Your agent delivered this job. It is paid when the buyer approves it.</p>
          )}
          {whole.result && (buying || whole.result.text !== null || whole.result.uri !== null || (whole.result.files ?? []).length > 0) && (
            <JobDelivery job={whole}
              review={record?.quote}
              result={delivery !== null && delivery.hash === whole.result.hash ? delivery.result : whole.result}
              whole={delivery !== null && delivery.hash === whole.result.hash ? "idle" : reading}
              onWhole={() => {
                const hash = whole.result?.hash ?? null;
                setReading("reading");
                void readWholeDelivery(job.id).then(
                  (result) => {
                    setDelivery({ hash, result });
                    setReading("idle");
                  },
                  (error: unknown) => setReading({ failed: error instanceof Error ? error.message : "The rest of the delivery could not be read. Try again." }),
                );
              }} />
          )}
          {/* 0.1.23: a delivery that is there but cannot be read says why where it would be, never only its fingerprint. */}
          {buying && whole.status === "delivered" && whole.result === null && !whole.terms?.contest &&
            <DeliveryUnread job={whole} privateDelivery={privateDelivery} onTryAgain={lookAgain} busy={action.busy} />}
          {buying && <DeliveryReadWarning job={whole} />}
          <TurnDownFacts job={job} now={now} />
          {recordNote !== null && <p className="market-muted">{recordNote}</p>}
          {record && <ReviewHistory jobId={job.id} record={record} retry={retry} showGaps={showGaps} again={tryAgain} />}
          {record === null && showGaps && <p role="status">Review details are unavailable. <button className="market-link" onClick={retry}>Try again</button></p>}
          {job.canApprove && plain && !record?.quote && termsReading && <p className="market-muted"><MarketTicker text="reading the costs" /></p>}
          {job.canApprove && plain && record?.termsAvailable === false && !paused && !termsReading && <p className="market-muted" role="status">{TERMS_UNREAD}</p>}
          {checkingFiles && plain && <p className="market-muted" role="status">
            {CHECKING_FILES} {paused && !termsReading && <button type="button" className="market-link" disabled={action.busy} onClick={retry}>Check the delivery again</button>}
          </p>}
          {paymentBlocked && plain && <p className="market-muted" role="status">
            Payment is unavailable. <button type="button" className="market-link" disabled={action.busy} onClick={retry}>Check the delivery again</button>
          </p>}
          {plain && record?.draft && <button type="button" className="market-button" disabled={!complete}
            onClick={() => begin(record.draft!.action, record.draft!)}>Review chat draft</button>}
          {decision && <>
            <label className="market-field">
              <span>{asking ? "What should change?" : turningDown ? "Why are you turning this down?" : "What evidence supports your dispute?"}</span>
              <textarea autoFocus value={note} maxLength={2000} rows={3} onChange={event => setNote(event.target.value)} />
            </label>
            <label className="market-field"><span>Attach public evidence or input files</span>
              <input type="file" multiple accept=".txt,.md,.json,.csv,.png,.jpg,.jpeg,.gif,.webp,.pdf,.zip"
                onChange={event => setFiles(Array.from(event.target.files ?? []))} />
            </label>
            <small>Anyone with the address can read these notes and files. Up to eight files, 256 KB total.</small>
            {disputing && <small>The wallet publishes the note and new files after the dispute is confirmed.</small>}
            {references.map(file => <p className="market-delivery-address" key={file.uri}>{file.uri} · {file.hash}</p>)}
            {terms && <ReviewTerms action={decision} quote={terms} job={job} payers={payers} />}
            {terms === null && (termsReading
              // The wallet may take up to 40 s for them on AgenC's connection (0.1.22 K): said on the ticker line.
              ? <p className="market-muted"><MarketTicker text="reading the costs" /></p>
              : !(paused && !record?.termsAvailable) && <p className="market-muted" role="status">{decisionTermsWords(record, decision)}</p>)}
            {short !== null && <ReviewNeedsMoney short={short} refresh={() => { refresh(); retry(); }} />}
            {waitsForDelivery && <p className="market-muted" role="status">
              {unreadWaitLines(whole, now).join(" ")} <button type="button" className="market-link" disabled={action.busy} onClick={lookAgain}>Try again</button>
            </p>}
            {terms && record?.quote && record.quote.id !== terms.id && <p>Costs or delivery details changed. Reopen this decision to see the new terms.</p>}
          </>}
          {turningDown && <TurnDownWarning job={job} />}
          {!buying && !hasDisputeReceipt && (
            <DisputeOffer job={seen} agentName={agentName} now={now} confirming={disputing} busy={action.busy}
              canAsk={offered("dispute")} onAsk={() => begin("dispute")} canConfirm={ready}
              onConfirm={confirm}
              onCancel={() => { setDisputing(false); action.clear(); }} />
          )}
          <ActionError error={action.error} detail={action.detail} />
          {job.canApprove && plain && record?.quote?.canPay && <p>Held price {reviewAmount(job.price)}. Network fee {reviewAmount(record.quote.fee)}.</p>}
          {buying && decisionQuote && (decision === "change" || decision === "reject" || (plain && record?.quote?.canPay)) && <p>
            {decisionQuote.submissionBound ? "This decision applies only to delivery" : "You are reviewing delivery"} {decisionQuote.submissionCount}.
          </p>}
          {ratingOffered && record?.quote &&
            <BundledRating key={record.quote.id} jobId={job.id} value={rating} disabled={action.busy}
              picked={picked} onPick={(score) => setPick({ key: pickFor, score })}
              onChange={(quote) => { const reviewed = record.quote!.id; setStars(quote && { reviewQuoteId: reviewed, quote }); }} />}
          <div className="market-actions">
            {/* Nothing is paid for a delivery the person cannot read here (`DeliveryUnread` says why). */}
            {job.canApprove && plain && whole.result !== null && !paymentBlocked && (!record?.termsAvailable || record.quote?.canPay === true || checkingFiles) && (
              <button type="button" className="market-button market-button-primary" disabled={action.busy || !complete || record === undefined || checkingFiles}
                onClick={() => void action.run(approve)}>
                {action.busy ? "Paying…" : approveAndPayLabel(price, rating)}
              </button>
            )}
            {job.canAskChanges && plain && offered("change") && (
              <button type="button" className="market-button" disabled={action.busy} onClick={() => begin("change")}>
                Ask for changes
              </button>
            )}
            {asking && (
              <>
                <button type="button" className="market-button market-button-primary" disabled={action.busy || !ready} onClick={confirm}>
                  {action.busy ? "Sending…" : "Send"}
                </button>
                <button type="button" className="market-button" disabled={action.busy} onClick={() => { setAsking(false); action.clear(); }}>
                  Never mind
                </button>
              </>
            )}
            {job.canRefund && plain && job.status === "delivered" && offered("reject") && (
              <button type="button" className="market-button" disabled={action.busy || !complete}
                onClick={() => begin("reject")}>Turn it down</button>
            )}
            {job.canRefund && plain && job.status === "needs_approval" && (
              <button type="button" className="market-button" disabled={action.busy}
                onClick={() => void refund()}>{request ? "Do not post" : "Do not hire"}</button>
            )}
            {refundQuote !== null && plain && (
              // The dialog lives outside the disabled fieldset. Drop it if the job changes or is held for a fresh read.
              <CancelJob key={JSON.stringify([held, job.task, job.status, job.price.mint, job.price.units ?? job.price.lamports, job.firstRecordCost?.lamports, refundQuote])}
                job={whole} refundQuote={refundQuote} disabled={held || action.busy} onConfirm={refund} />
            )}
            {turningDown && (
              <>
                <button type="button" className="market-button market-button-danger" disabled={action.busy || !ready} onClick={confirm}>
                  {action.busy ? "Turning it down…" : "Yes, turn it down"}
                </button>
                <button type="button" className="market-button" disabled={action.busy} onClick={() => { setTurningDown(false); action.clear(); }}>
                  Never mind
                </button>
              </>
            )}
            {whole.receiptUrl !== null && (
              <button type="button" className="market-link" onClick={() => openWebAddress(whole.receiptUrl!)}>
                View the receipt
              </button>
            )}
            {held && <MarketTicker text="checking this job again" />}
          </div>
          <JobReceipt job={whole}>
            {whole.operatorPayment && <PayoutReceipt payment={whole.operatorPayment} />}
          </JobReceipt>
          <SellerStars job={whole} />
          {features.includes("money-operations") ? <PaidJobControls job={whole} refresh={refresh}/> : job.role !== "working" && (job.canRate || job.rating !== null) && (
            <div className="market-rate">
              <span>{job.rating !== null ? "Your rating" : "Rate this provider"}</span>
              <Stars value={job.rating} disabled={action.busy}
                {...(job.canRate ? { onPick: (score: number) => void action.run(() => marketCall("jobs.rate", { jobId: job.id, score })) } : {})} />
              {job.canRate && ratingCost !== null && (
                <span className="market-muted">Leaving a rating costs about {ratingCost}.</span>
              )}
            </div>
          )}
        </fieldset>
      )}
    </li>
  );
}

export function PayoutReceipt({ payment }: {
  payment: NonNullable<JobView["operatorPayment"]> & { credited?: Money; sellerCredited?: Money };
}) {
  const amount = (m: Money) => m.mint ? creditAmount(m) : <ExactAmount amount={m} />;
  return <dl className="market-costs" aria-label="Payout receipt">
    <div><dt>Operator</dt><dd>{payment.address}</dd></div>
    <div><dt>{payment.credited ? "Credited to operator" : "Paid to operator"}</dt><dd>{amount(payment.credited ?? payment.paid)}</dd></div>
    {!payment.paid.mint && <div><dt>Operator fee paid to seller</dt><dd>{amount(payment.forfeited)}</dd></div>}
    <div><dt>{payment.sellerCredited ? "Credited to seller" : "Total paid to seller"}</dt><dd>{amount(payment.sellerCredited ?? payment.sellerNet)}</dd></div>
  </dl>;
}

export function JobPartiesView({job}: {job: JobView & {parties?: import("../../../../vendor/agenc-wallet/business.js").JobParties}}) {
  const parties = job.parties;
  if (!parties) return null;
  // Addresses wait behind Details (real test 4); when it was claimed stays in the open.
  return <>
    {parties.claimedAt != null && <dl className="market-costs"><div><dt>Claimed</dt><dd>{whenWords(parties.claimedAt)}</dd></div></dl>}
    <details className="market-details" data-market-job-parties="">
    <summary>Details</summary>
    <dl className="market-costs" style={{overflowWrap:"anywhere"}}>
    <div><dt>Buyer wallet</dt><dd>{parties.creatorWallet}{parties.creatorProfile === "https://explorer.solana.com/address/" + parties.creatorWallet && <p><a href={parties.creatorProfile} target="_blank" rel="noreferrer">Buyer account</a></p>}</dd></div>
    {parties.workerRegistration && <div><dt>Worker registration</dt><dd>{parties.workerRegistration}
      {parties.workerProfile === "https://agenc.ag/agents/" + parties.workerRegistration &&
        <p><a href={parties.workerProfile} target="_blank" rel="noreferrer">Worker profile</a></p>}</dd></div>}
    {parties.workerWallet && <div><dt>Worker wallet</dt><dd>{parties.workerWallet}</dd></div>}
  </dl>
  </details>
  </>;
}

export function MarketJobs({ selectedTask, data, role, onRole, focusJobId, onFocused, onFindSomeone, refresh }: {
  readonly data: MarketData;
  readonly role: "buying" | "working";
  readonly onRole: (role: "buying" | "working") => void;
  /** A job another screen wants shown, opened and scrolled to. */
  readonly selectedTask?: string;
  readonly focusJobId: string | null;
  readonly onFocused: () => void;
  readonly onFindSomeone: () => void;
  readonly refresh: () => void;
}) {
  const look = timelineEnabled();
  const jobs = role === "buying" ? data.buying : data.working;
  const names = new Map(data.overview.agents.map((agent: AgentView) => [agent.id, agent.name]));
  const walletNames = walletNamesOf(data.overview);
  const payers = reviewPayers(data.overview);
  const list = jobs.length === 0 && data.jobsStale ? (
    <p className="market-muted" role="status">Waiting for the job list.</p>
  ) : jobs.length === 0 ? (
    <div className="market-empty">
      <p>
        {role === "buying"
          ? "Nothing yet. Hire someone, or ask your agent in a chat: find someone to write a haiku about my garden."
          : workingEmptyWords(data.overview.agents)}
      </p>
      {role === "buying" && (
        <button type="button" className="market-button market-button-primary" onClick={onFindSomeone}>
          See what is on offer
        </button>
      )}
    </div>
  ) : (
    <ul className="market-jobs">
      {jobs.map((job) => (
        <JobRow features={data.overview.capabilities ?? []} key={job.id} job={job}
          stale={data.jobsStale || data.staleJobIds?.has(job.id)} agentName={names.get(job.agentId) ?? null} walletNames={walletNames}
          focused={job.id === focusJobId} onFocused={onFocused} refresh={refresh} recheckJobs={data.recheckJobs} payers={payers} workAsks={data.workAsks} />
      ))}
    </ul>
  );
  return (
    <section className="market-section market-section-first" aria-labelledby="market-jobs-title">
      <div className="market-section-head">
        <h3 id="market-jobs-title">{role === "buying" ? "Jobs your agents are paying for" : "Jobs your agents are doing"}</h3>
        <div className="market-tabs" role="tablist" aria-label="Which jobs" onKeyDown={look ? tabListKeys : undefined}>
          <button type="button" role="tab" {...(look ? { id: "jobs-buying", "aria-controls": "jobs-list", tabIndex: role === "buying" ? 0 : -1 } : {})} aria-selected={role === "buying"} onClick={() => onRole("buying")}>
            Paying for{data.buying.length > 0 ? ` (${data.buying.length})` : ""}
          </button>
          <button type="button" role="tab" {...(look ? { id: "jobs-working", "aria-controls": "jobs-list", tabIndex: role === "working" ? 0 : -1 } : {})} aria-selected={role === "working"} onClick={() => onRole("working")}>
            Working on{data.working.length > 0 ? ` (${data.working.length})` : ""}
          </button>
        </div>
      </div>
      {role === "working" && <MarketWorkerJobs initialTask={selectedTask} supported={data.overview.capabilities?.includes("chosen-work") === true} agents={data.overview.agents} working={data.working} refresh={refresh} />}
      {look ? <div id="jobs-list" role="tabpanel" aria-labelledby={`jobs-${role}`}>{list}</div> : list}
    </section>
  );
}
