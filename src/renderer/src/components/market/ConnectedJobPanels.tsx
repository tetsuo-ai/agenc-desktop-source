import { followOperation, openTransfer, transferKey } from "../../marketSubmissions.js";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { isWindowVisible, onWindowShown } from "../../windowVisibility.js";
import type { ComponentProps } from "react";
import type { JobView, Money } from "../../../../vendor/agenc-wallet/types.js";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type {
  ChildHireMethods,
  ChildHireView,
} from "../../../../vendor/agenc-wallet/child-hire.js";
import type {
  MoneyMethods,
  PaymentOutcome,
  RatingQuote,
  TransferRequest,
  TransferQuote as TransferTerms,
} from "../../../../vendor/agenc-wallet/money-operations.js";
import { JobRating } from "./JobRating.js";
import { refusedUnsigned, TransferQuote, useTransferReview } from "./TransferQuote.js";
import { MoneyHistory } from "./MoneyHistory.js";
import { ContestStake } from "./ContestStake.js";
import { ChildHireCard } from "./ChildHireCard.js";
import { marketCall, selectMarketJob, useNow } from "../../market.js";
import { ActionError, openWebAddress, useAction, focusOnLoss, useFocusBack } from "./parts.js";
import { whenWords } from "./JobTerms.js";
import { Dollars, exactSol } from "./DollarsFirst.js";
import { READ_GAP_MS } from "./readPace.js";

type Calls = MoneyMethods & ChildHireMethods;
export async function featureCall<T>(key: string, params: unknown): Promise<T> {
  const response = await window.agenc.marketCall(key, params);
  if (!response.ok) throw new Error(response.error.message, { cause: response.error });
  return response.result as T;
}
/** The plain sentence for a rating the paying agent's daily budget cannot cover. */
export const RATING_ALLOWANCE_TEXT =
  "This rating costs more than this agent may still spend today. Raise its daily budget on Home, then confirm the rating again.";
/** Stars paid by an agent count against its daily budget, even with the person's yes: say how to go on. */
export async function ratingCall<T>(key: "jobs.rate" | "jobs.approve", params: unknown): Promise<T> {
  try {
    return await marketCall(key, params as import("../../../../vendor/agenc-wallet/protocol.js").MethodParams<typeof key>) as T;
  } catch (error) {
    if (error instanceof Error && /rating exceeds the agent's allowance/i.test(error.message)) throw new Error(RATING_ALLOWANCE_TEXT);
    throw error;
  }
}
function call<K extends keyof Calls>(key: K, params: Calls[K]["params"]) {
  return featureCall<Calls[K]["result"]>(key, params);
}

/** "No rating", "1 star", "3 stars": a star button's name and the pick said beside the buttons. */
export function starWords(n: number): string {
  return n === 0 ? "No rating" : n === 1 ? "1 star" : `${n} stars`;
}

/** The accounts on the screen that offered this transfer, independent of its quote. */
export const TransferOverview = createContext<{
  network: string;
  main: { address: string };
  agents: readonly { id: string; address: string }[];
} | null>(null);

type TransferAccounts = { network?: string; main?: string; agent?: string };

export function matchesTransferQuote(request: TransferRequest, quote: TransferTerms, accounts: TransferAccounts): boolean {
  const { network, main, agent } = accounts;
  const payer = request.kind === "fund" || request.agentId === undefined ? main : agent;
  const recipient = request.kind === "withdraw" ? request.to : request.kind === "fund" ? agent : main;
  if (!network || !payer || !recipient || quote?.network !== network || quote.kind !== request.kind ||
      quote.payer !== payer || quote.recipient !== recipient) return false;
  const native = (amount: Money) => amount && amount.mint == null && (amount.decimals === undefined || amount.decimals === 9) &&
    typeof amount.lamports === "string" && /^\d+$/.test(amount.lamports) && (amount.units === undefined || amount.units === amount.lamports);
  if (request.asset !== "USDC") {
    return (quote.asset ?? "SOL") === "SOL" && [quote.credit, quote.fee, quote.maximumDebit, quote.retained].every(native) &&
      BigInt(quote.maximumDebit.lamports) === BigInt(quote.credit.lamports) + BigInt(quote.fee.lamports) &&
      (request.amount === "all" || !("lamports" in request.amount) || request.amount.lamports === quote.credit.lamports);
  }
  if (quote.asset !== "USDC") return false;
  if (quote.feePayer !== (request.kind === "reclaim" ? main : payer)) return false;
  const token = (amount: Money) => amount?.mint === USDC_MINT && amount.decimals === 6 &&
    typeof amount.units === "string" && /^\d+$/.test(amount.units) && amount.units === amount.lamports;
  return token(quote.credit) && quote.credit.units === request.amount.units && token(quote.retained) &&
    [quote.fee, quote.rent, quote.maximumDebit, quote.retainedSol].every(native) &&
    typeof quote.createRecipientAccount === "boolean" && (quote.createRecipientAccount || quote.rent.lamports === "0") &&
    BigInt(quote.maximumDebit.lamports) === BigInt(quote.fee.lamports) + BigInt(quote.rent.lamports);
}

type TransferProps = {
  request: TransferRequest;
  /** Only after a choice. A suggested amount in a list waits for the press. */
  readAhead?: boolean | "typed";
  /** The first request already has the full USDC balance. Read it again for each replacement quote. */
  renewAll?: () => Promise<string | undefined>;
  refresh: () => void;
  /** The agent the money goes to or comes back from, by name. */
  agentName?: string;
  /** Called once the quoted transfer is confirmed, so a sheet can close. */
  onDone?: () => void;
};

export function TransferDecision(props: TransferProps) {
  const overview = useContext(TransferOverview);
  const accounts = { network: overview?.network, main: overview?.main?.address,
    agent: overview?.agents.find(agent => agent.id === props.request.agentId)?.address };
  // Renewing the full USDC balance can change the amount. Changing accounts always drops the old quote.
  const key = JSON.stringify([props.renewAll ? "all" : transferKey(props.request), accounts]);
  return <TransferCard key={key} accounts={accounts} {...props} />;
}

function TransferCard({ request, readAhead, renewAll, refresh, onDone, agentName, accounts }: TransferProps & { accounts: TransferAccounts }) {
  const key = transferKey(request);
  const review = useTransferReview<TransferTerms>(key);
  const { quote, outcome: receipt, open, offer: setQuote } = review;
  const heading = useRef<HTMLDivElement>(null);
  const reviewed = useRef(false);
  const ahead = useRef<{ key: string; read: Promise<TransferTerms | undefined> } | undefined>(undefined);
  useEffect(() => {
    if (open) reviewed.current = true;
    if (open || ahead.current?.key !== key) ahead.current = undefined;
    if (!readAhead || reviewed.current || ahead.current) return;
    const start = () => {
      if (!heading.current || !isWindowVisible() || openTransfer(key) || reviewed.current || ahead.current) return;
      ahead.current = { key, read: call("wallet.transferQuote", request).catch(() => undefined) };
    };
    const timer = readAhead === "typed" ? setTimeout(start, 300) : undefined;
    if (timer === undefined) start();
    const off = onWindowShown(start);
    return () => { clearTimeout(timer); off(); };
  }, [key, readAhead, open]);
  const [slow, setSlow] = useState(false);
  const action = useAction(() => {});
  const now = useNow(5_000);
  const expired = !open && quote !== undefined && receipt === undefined && now >= quote.expiresAt;
  const reading = action.busy && (!quote || expired || receipt?.state === "failed");
  useEffect(() => {
    if (!reading) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), 500);
    return () => clearTimeout(timer);
  }, [reading]);
  const received = (outcome: PaymentOutcome) => {
    if (!review.receive(outcome)) return;
    action.clear();
    if (outcome.state === "confirmed") onDone?.();
    refresh();
  };
  const newQuote = () => void action.run(async () => {
    if (action.busy || openTransfer(key)) return;
    const pending = ahead.current?.key === key ? ahead.current.read : undefined;
    ahead.current = undefined;
    const replacing = reviewed.current || !!pending;
    reviewed.current = true;
    const ready = pending && await pending;
    if (!heading.current || openTransfer(key)) return;
    const usable = ready && ready.expiresAt - Date.now() >= 60_000;
    let current = request;
    if (!usable && replacing && renewAll && request.asset === "USDC") {
      const units = await renewAll();
      if (units === undefined || !heading.current) return;
      current = { ...request, amount: { units } };
      setQuote(undefined);
    }
    const requested = transferKey(current);
    if (openTransfer(requested)) return;
    const next = usable ? ready : await call("wallet.transferQuote", current);
    if (!heading.current) return;
    if (next?.asset === "USDC" && !next.feePayer) throw new Error("Market is out of date. Restart AgenC and try again.");
    if (!matchesTransferQuote(current, next, accounts)) throw new Error("The quote does not match the transfer you chose.");
    setQuote(next, requested);
    if (!renewAll) refresh();
  });
  return (
    <div className="market-transfer" ref={heading} tabIndex={-1} role="group" aria-label="Transfer">
      {quote ? (
        <TransferQuote
          quote={quote}
          now={now}
          agentName={agentName}
          key={quote.id}
          outcome={receipt}
          checking={!!open}
          submitted={open?.submitted}
          onChecked={received}
          onMissing={open && !open.waiting && !receipt ? () => { review.unsigned(); action.clear(); } : undefined}
          onConfirm={action.busy ? undefined : id => {
            if (!review.begin(id)) return;
            void action.run(async () => {
              try {
                await followOperation("wallet.confirmTransfer", id, "Transfer", async () => {
                  const outcome = await call("wallet.confirmTransfer", { id });
                  received(outcome);
                  return outcome;
                }, signature => review.receive({ id, signature, state: "pending" }, signature), review.unanswered);
              } catch (error) {
                review.unanswered();
                if (refusedUnsigned(error)) review.unsigned();
                throw error;
              }
            });
          }}
        />
      ) : (
        <button ref={focusOnLoss(heading)}
          className="market-button"
          disabled={action.busy}
          aria-live="polite"
          onClick={newQuote}
        >
          {slow ? "Reading figures…" : review.missing ? "Review a new quote" : "Review exact transfer"}
        </button>
      )}
      {expired || receipt?.state === "failed" ? (
        <button ref={focusOnLoss(heading)} className="market-button market-button-primary" disabled={action.busy} aria-live="polite" onClick={newQuote}>
          {slow ? "Reading figures…" : "Review a new quote"}
        </button>
      ) : quote && !open && !receipt && (
        <button ref={focusOnLoss(heading)} className="market-link" onClick={() => setQuote(undefined)}>
          Review a new quote
        </button>
      )}
      <ActionError error={action.error} detail={action.detail} />
    </div>
  );
}

/**
 * How many re-reads an open history makes while the wallet says it is behind: one every `READ_GAP_MS`
 * (10 s; 2 s before 0.1.20 D4), for 2.5 minutes.
 */
export const HISTORY_BEHIND_READS = 15;

export function AccountHistory({
  rate,
  refresh,
  network,
  seen = "",
  behindEveryMs = READ_GAP_MS,
  behindReads: maxBehindReads = HISTORY_BEHIND_READS,
}: {
  rate: number | null;
  refresh: () => void;
  network: string;
  /** What Home shows (balances, the newest Lately line): an open history reads again when it changes. */
  seen?: string;
  /** Tests only: how often and how many times an open history reads again while the wallet is behind. */
  behindEveryMs?: number;
  behindReads?: number;
}) {
  const [history, setHistory] =
    useState<MoneyMethods["wallet.moneyHistory"]["result"]>();
  const [selected, setSelected] = useState("");
  const action = useAction(refresh);
  // rt13-a bug 4: an open history kept what it read when it opened, and Home moved on without
  // it. It reads again soon after Home changes, and every 2 s while the wallet says it is behind,
  // at most HISTORY_BEHIND_READS times after each change: every read asks the network about
  // every account, and AgenC's connection counts each one.
  const seenAtRead = useRef(seen);
  const behindReads = useRef(0);
  useEffect(() => {
    if (history === undefined) return;
    const changed = seenAtRead.current !== seen;
    if (!changed && (history.catchingUp !== true || behindReads.current >= maxBehindReads)) return;
    let live = true;
    const timer = setTimeout(() => {
      behindReads.current = changed ? 0 : behindReads.current + 1;
      seenAtRead.current = seen;
      void call("wallet.moneyHistory", {}).then(
        (next) => { if (live) setHistory((shown) => (shown === undefined ? shown : next)); },
        () => {},
      );
    }, changed ? 300 : behindEveryMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [history, seen, behindEveryMs, maxBehindReads]);
  const amount = (lamports: string): Money => ({
    lamports,
    usdCents:
      rate === null ? null : (Number(BigInt(lamports)) * rate) / 10_000_000,
  });
  return (
    <section className="market-home-more">
      {/* Owner 2026-11-26: the history opened and could not be closed again. */}
      <button
        className="market-button"
        disabled={action.busy}
        aria-expanded={history !== undefined}
        onClick={() => {
          if (history) {
            setHistory(undefined);
            setSelected("");
            return;
          }
          seenAtRead.current = seen;
          behindReads.current = 0;
          void action.run(async () =>
            setHistory(await call("wallet.moneyHistory", {})),
          );
        }}
      >
        {history ? "Hide money history" : "Read money history"}
      </button>
      {history && (
        <MoneyHistory
          {...history}
          amount={amount}
          onReceipt={(signature) => {
            if (
              network === "mainnet" &&
              /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(signature)
            )
              openWebAddress("https://explorer.solana.com/tx/" + signature);
            else setSelected(signature);
          }}
        />
      )}
      {selected && (
        <details className="market-details" open>
          <summary>Details</summary>
          Receipt <code>{selected}</code>
        </details>
      )}
      <ActionError error={action.error} detail={action.detail} />
    </section>
  );
}

export function PaidJobControls({
  job,
  refresh,
}: {
  job: JobView;
  refresh: () => void;
}) {
  const rated = job as JobView & {
    creatorReview?: ComponentProps<typeof JobRating>["review"];
    reputation?: ComponentProps<typeof JobRating>["reputation"];
    pendingRating?: unknown;
  };
  const [stake, setStake] =
    useState<MoneyMethods["jobs.contestStake"]["result"]>();
  const [receipt, setReceipt] =
    useState<MoneyMethods["jobs.retireRegistration"]["result"]>();
  // The job is read again only when something else about it changes, so the card takes the review from the answer.
  const [review, setReview] = useState<typeof rated.creatorReview>();
  const action = useAction(refresh);
  return (
    <>
      {job.role === "buying" && (
        <JobRating
          actualStars={job.rating}
          reputation={rated.reputation}
          review={rated.creatorReview ?? review}
          pending={
            rated.pendingRating
              ? "A prior rating is awaiting its receipt."
              : undefined
          }
          onQuote={
            job.canRate
              ? (score) => call("jobs.ratingQuote", { jobId: job.id, score })
              : undefined
          }
          onRate={
            job.canRate
              ? (id, score) =>
                  void action.run(() =>
                    ratingCall("jobs.rate", {
                      jobId: job.id,
                      score,
                      ratingQuoteId: id,
                    }),
                  )
              : undefined
          }
          onReview={
            job.kind === "request" && job.status === "paid"
              ? (stars, text) =>
                  void action.run(async () =>
                    setReview((await call("jobs.publishReview", { jobId: job.id, stars, text })).review),
                  )
              : undefined
          }
        />
      )}
      {job.role === "buying" && job.status === "paid" && job.canRate && job.rating === null && (
        // Real tests 8 and 9: a paid hire stays open an hour so it can be rated, and its deposits come back
        // when it closes, which read as missing money right after the payment.
        <p className="market-muted" data-market-deposits-wait="">Deposits return after cleanup. Any outstanding credits must be collected first.</p>
      )}
      {job.role === "buying" && job.terms?.contest && (
        <button
          className="market-button"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () =>
              setStake(await call("jobs.contestStake", { jobId: job.id })),
            )
          }
        >
          Review registration stake
        </button>
      )}
      {stake && (
        <ContestStake
          quote={stake}
          receipt={receipt}
          onRetire={(id) =>
            void action.run(async () =>
              setReceipt(await call("jobs.retireRegistration", { id })),
            )
          }
        />
      )}
      <ActionError error={action.error} detail={action.detail} />
    </>
  );
}

/** Main-funded contest registrations the owner can still retire, independent of open jobs. */
export function ContestRegistrations({ refresh }: { refresh: () => void }) {
  const [rows, setRows] = useState<MoneyMethods["jobs.contestRegistrations"]["result"]>();
  const [stake, setStake] = useState<MoneyMethods["jobs.contestStake"]["result"]>();
  const [receipt, setReceipt] = useState<MoneyMethods["jobs.retireRegistration"]["result"]>();
  const action = useAction(refresh);
  return (
    <section className="market-home-more" aria-label="Contest registrations">
      <button className="market-button" disabled={action.busy} aria-expanded={rows !== undefined}
        onClick={() => {
          if (rows) { setRows(undefined); setStake(undefined); setReceipt(undefined); return; }
          void action.run(async () => { setStake(undefined); setReceipt(undefined); setRows(await call("jobs.contestRegistrations", {})); });
        }}>
        {rows ? "Hide contest registrations" : "Review contest registrations"}
      </button>
      {rows && rows.length === 0 && <p>No contest registrations hold a stake.</p>}
      {rows?.map((row) => (
        <p key={row.jobId}>
          Contest {row.jobId}{" "}
          <button className="market-link" disabled={action.busy}
            onClick={() => void action.run(async () => { setReceipt(undefined); setStake(await call("jobs.contestStake", { jobId: row.jobId })); })}>
            Review its stake
          </button>
        </p>
      ))}
      {stake && (
        <ContestStake quote={stake} receipt={receipt}
          onRetire={(id) => void action.run(async () => setReceipt(await call("jobs.retireRegistration", { id })))} />
      )}
      <ActionError error={action.error} detail={action.detail} />
    </section>
  );
}

/**
 * Stars paid with the approval. The chosen score gets its own quote; only its ID is sent.
 *
 * The parent holds the one copy of the reviewed rating quote (`value`) and sends exactly that with the
 * approval. This control draws the pressed star and the cost from `value`, so the card cannot show one
 * thing while the approval pays for another. It gives the choice back (`onChange(null)`) when it leaves
 * the screen, when another score is picked and when the rating quote expires.
 */
export function BundledRating({ jobId, value, onChange, disabled = false, picked = 0, onPick }: {
  jobId: string;
  /** The stars the person picked on this delivery, kept by the parent across a fresh review quote (rt8-a 4). */
  picked?: number;
  onPick?: (score: number) => void;
  /** True while the approval is being paid: the choice it took cannot change under it. */
  disabled?: boolean;
  /** The rating quote the approval will pay, or null when it pays no rating. */
  value: RatingQuote | null;
  onChange: (quote: RatingQuote | null) => void;
}) {
  const [score, setScore] = useState(picked);
  const action = useAction(() => {});
  const keep = useFocusBack(action.busy);
  const heading = useRef<HTMLSpanElement>(null);
  // A quote that answers after this control left the screen is dropped: nothing shows it.
  const shown = useRef(false);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    shown.current = true;
    // A pick kept from the card this one replaced (the same delivery, a fresh review quote): read its cost again.
    if (picked > 0 && value === null) readCost(picked);
    return () => { shown.current = false; change.current(null); };
  }, []);
  const quote = value !== null && value.jobId === jobId && value.score >= 1 && value.score <= 5 ? value : null;
  // The stars chosen now. A quote that answers for other stars than these is dropped.
  const chosen = useRef(picked);
  // Picking stars reads their cost at once, so the card and the approval button show it before the
  // person pays. Stars picked without it were never paid (a tester's real test 4 of 0.1.16).
  const readCost = (wanted: number) => void action.run(async () => {
    const next = await call("jobs.ratingQuote", { jobId, score: wanted });
    if (!shown.current || chosen.current !== wanted) return;
    if (next.score !== wanted || next.jobId !== jobId) throw new Error("The rating quote changed.");
    if (next.expiresAt <= Date.now()) throw new Error("The rating quote expired. Review the rating cost again.");
    change.current(next);
  });
  // An expired rating quote cannot be paid: take it off the card and out of the approval, and read
  // the cost of the same stars again.
  const expiresAt = quote?.expiresAt;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(() => {
      change.current(null);
      if (shown.current && chosen.current > 0) readCost(chosen.current);
    }, Math.min(Math.max(0, expiresAt - Date.now()), 2_000_000_000));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const pressed = quote ? quote.score : score;
  const choose = (next: number) => {
    setScore(next);
    chosen.current = next;
    onPick?.(next);
    onChange(null);
    if (next > 0) readCost(next);
  };
  return (
    <div className="market-rating" role="group" aria-label="Rating with payment">
      <div>
        <span ref={heading} tabIndex={-1}>Stars with this payment</span>{" "}
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" className="market-link market-star-pick" aria-pressed={pressed === n} disabled={action.busy || disabled}
            aria-label={starWords(n)} onClick={event => { if (n > 0) keep(event); choose(n); }}>
            {n === 0 ? "No rating" : "★".repeat(n)}
          </button>
        ))}
        {/* Which one is picked, in words as well as by its look (rt6 tester A: "No rating1 star2 stars" with no visible pick). */}
        <span className="market-star-picked" aria-hidden="true">{starWords(pressed)}</span>
      </div>
      {/* All that choosing adds. It stands under the buttons, so "Approve and pay" keeps its place under the pointer. */}
      <div className={!score && !quote && !action.error ? "market-rating-cost market-sr" : "market-rating-cost"}>
        {score > 0 && !quote && !action.busy && (
          <button ref={focusOnLoss(heading)} className="market-button" disabled={disabled} onClick={() => readCost(score)}>
            Review rating cost
          </button>
        )}
        <p role="status" className={quote ? undefined : "market-muted"}>
          {quote ? <>
            {quote.score} of 5 stars. Permanent rating rent <Dollars amount={quote.rent} />. Fee{" "}
            <Dollars amount={quote.fee} />. In all, at most <Dollars amount={quote.maximumDebit} />.
            Quote expires {whenWords(quote.expiresAt)}.
          </> : score > 0 && (action.busy ? "Reading the cost of these stars." : "No rating is paid until you review its cost.")}
        </p>
        {quote && (
          <details><summary>Details</summary>Payer <code style={{ overflowWrap: "anywhere" }}>{quote.payer}</code>
            <p>Permanent rating rent {exactSol(quote.rent)}. Fee {exactSol(quote.fee)}. In all, at most {exactSol(quote.maximumDebit)}.</p></details>
        )}
        <ActionError error={action.error} detail={action.detail} />
      </div>
    </div>
  );
}

/** What an approval sends for the rating: only the quote the card shows now, for this job and this review quote. */
export function shownRating(stars: { readonly reviewQuoteId: string; readonly quote: RatingQuote } | null,
  shown: boolean, jobId: string, reviewQuoteId: string | undefined, now: number): RatingQuote | null {
  if (!shown || stars === null || reviewQuoteId === undefined) return null;
  if (stars.reviewQuoteId !== reviewQuoteId || stars.quote.jobId !== jobId) return null;
  if (!Number.isInteger(stars.quote.score) || stars.quote.score < 1 || stars.quote.score > 5) return null;
  return stars.quote.expiresAt > now ? stars.quote : null;
}


export function SupplierTimeline({ job }: { job: JobView }) {
  const [view, setView] = useState<ChildHireView>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setView(undefined);
    setError("");
    if (job.task && job.role === "working")
      void window.agenc
        .marketCall("child.timeline", { parentTask: job.task })
        .then(
          (r) => {
            if (!live) return;
            if (r.ok && r.result) setView(r.result as ChildHireView);
            else if (
              !r.ok &&
              !["BAD_REQUEST", "NOT_FOUND", "NOT_ALLOWED"].includes(
                r.error.code,
              )
            )
              setError(r.error.message);
          },
          () => {
            if (live) setError("The supplier record is unavailable.");
          },
        );
    return () => {
      live = false;
    };
  }, [job.task, job.role, job.updatedAt]);
  return (
    <>
      {view && (
        <ChildHireCard
          key={view.quote.id}
          view={view}
          decide={async (parentTask, quoteId, approve) =>
            setView(
              await call("child.decide", { parentTask, quoteId, approve }),
            )
          }
          refresh={async (parentTask, quoteId) =>
            setView(await call("child.refresh", { parentTask, quoteId }))
          }
          openJob={(jobId) =>
            selectMarketJob({
              jobId,
              role: jobId === view.parent.jobId ? "working" : "buying",
            })
          }
        />
      )}
      {error && <p role="status">{error}</p>}
    </>
  );
}
