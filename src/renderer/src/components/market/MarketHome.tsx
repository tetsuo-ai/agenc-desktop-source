import { TakeBackWarning } from "./TakeBackWarning.js";
import { roomRehearsal, SupplierSettings } from "./SellerRoomFields.js";
import { SellerRoomNote, sellerStuck } from "./SellerRoomNote.js";
import { AccountHistory, ContestRegistrations, TransferDecision } from "./ConnectedJobPanels.js";
import { ServiceNeedsMoney } from "./ServiceNeedsMoney.js";
import { PendingTransfers } from "./TransferQuote.js";
import { sendingWords } from "./takeWords.js";
/**
 * Market, Home: the person's balance, a backup of it, their agents, and what
 * happened lately.
 *
 * An agent is one line with two choices on it: what it may spend on its own
 * each day, and whether it takes paid jobs. Making one is one click. The rest
 * is behind "More", and most people never need it.
 */

import { useEffect, useId, useRef, useState } from "react";
import type {
  ActivityView,
  AgentView,
  Money,
  OfferView,
  WalletOverview,
} from "../../../../vendor/agenc-wallet/types.js";
import type { MarketBackupInfo, MarketEarningState, MarketJobDoors, MarketJobDoorsState, MarketJobWorker, MarketJobWorkerState, MarketPlaceUse } from "../../../../shared/market.js";
import { isOutsideAgentScope, validListingPeriod } from "../../../../shared/market.js";
import { UNREAD_BALANCE, balanceUnread, dayText, dollarsText, marketBalance, marketCall, marketDollars, marketMessage, openTakeJobsSettings, parseDollars, serviceWords, timeAgo, type MarketData } from "../../market.js";
import { ActionError, CopyButton, DollarInput, MarketSelect, Sheet, add, isZero, plainDollars, useAction } from "./parts.js";
import { useOfferEditQuote } from "./offerEditQuote.js";
import { QrCode } from "./QrCode.js";
import { AgencLogo } from "../AgencLogo.js";
import { timelineEnabled } from "../../timeline.js";
import { ConnectChoices, ConnectionSetting, connectionFor, outsideWhere, useMarketConnections, walletShowsUse, type MarketConnectionsApi } from "./MarketConnect.js";
import { SellerTermsEditor, useSellerTerms } from "./SellerTermsEditor.js";
import { SellerReviewCard, useSellerReview, type ReviewSeller } from "./SellerQuote.js";
import { setEarning, waitsForFundingApproval, offerStatusLine, useFundingTotal } from "../../market.js";

/** A project the person works in: its folder and the name the sidebar shows for it. */
export interface MarketProject {
  readonly name: string;
  readonly path: string;
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function total(amounts: readonly Money[], priced: boolean): Money {
  return amounts.reduce(add, { lamports: "0", usdCents: priced ? 0 : null });
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

function BalanceCard({ data, practice, fee, onWantFee, refresh }: {
  readonly data: MarketData;
  readonly practice: boolean;
  /** What every job costs on top of its price, once it is known. */
  readonly fee: Money | null;
  /** Asks for `fee` to be read, the first time it would be shown. */
  readonly onWantFee: () => void;
  readonly refresh: () => void;
}) {
  const [open, setOpen] = useState<"add" | "send" | null>(null);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [confirming, setConfirming] = useState<"amount" | "all" | null>(null);
  const send = useAction(refresh);
  const { overview } = data;
  const address = overview.main.address;
  const priced = overview.solUsd !== null;
  const cents = parseDollars(amount);
  const target = to.trim();
  const goodAddress = ADDRESS.test(target);

  const close = (): void => {
    setOpen(null);
    setConfirming(null);
    send.clear();
  };
  // Offline, a balance that was never read reads "Unavailable", not 0; one that was read is its dollars, 0 included.
  const unread = balanceUnread(overview.main.balanceKnown);
  const balance = unread ? null : marketDollars(overview.main.balance);
  const figure = <strong className={unread ? "market-balance-figure market-balance-unread" : "market-balance-figure"}>
    {marketBalance(overview.main.balance, overview.main.balanceKnown)}
  </strong>;
  const feeText = marketDollars(fee);
  const actions = (
    <div className="market-actions">
      <button type="button" className="market-button market-button-primary" aria-expanded={open === "add"} onClick={() => {
        if (open === "add") {
          close();
          return;
        }
        setConfirming(null);
        setOpen("add");
        if (!practice) onWantFee();
      }}>
        Add money
      </button>
      {!practice && (
        <button type="button" className="market-button" aria-expanded={open === "send"} onClick={() => (open === "send" ? close() : setOpen("send"))}>
          Send money out
        </button>
      )}
    </div>
  );
  // What the agents hold is unknown while one of their balances could not be read.
  const agentsUnread = overview.agents.some((agent) => balanceUnread(agent.balanceKnown));
  const totals = [
    { label: "With your agents", amount: total(overview.agents.map((agent) => agent.balance), priced), unknown: agentsUnread },
    { label: "Held in jobs", amount: overview.held, unknown: false },
    // What agents paid, and what the balance paid for requests the person posted.
    { label: "Spent on jobs", amount: total([...overview.agents.map((agent) => agent.spent), ...(overview.main.spent ? [overview.main.spent] : [])], priced), unknown: false },
    { label: "Earned", amount: total(overview.agents.map((agent) => agent.earned), priced), unknown: false },
  ].filter(({ amount }) => amount.usdCents !== null);
  const stats = totals.length > 0 && (
    <dl className="market-stats">
      {totals.map(({ label, amount, unknown }) => (
        <div key={label}><dt>{label}</dt><dd>{unknown ? UNREAD_BALANCE : marketDollars(amount)}</dd></div>
      ))}
    </dl>
  );

  return (
    <section className={timelineEnabled() ? "market-balance market-wallet" : "market-balance"} aria-label="Your balance">
      {timelineEnabled() ? (
        // With the switch on, the balance is a card of its own (product decision, 2026-11-18: "look more like a real
        // card"), with the actions and the totals beside it. The address's last four sit where a card's
        // number would.
        <>
          <div className="market-card">
            <AgencLogo className="market-card-mark" />
            {figure}
            <div className="market-card-foot">
              <span className="market-label">Your balance</span>
              {address.length > 4 && <span className="market-card-number" title={address}><span aria-hidden="true">•••• </span>{address.slice(-4)}</span>}
            </div>
          </div>
          <div className="market-wallet-side">
            {actions}
            {stats}
          </div>
        </>
      ) : (
        <>
          <div className="market-balance-top">
            <div className="market-balance-main">
              <span className="market-label">Your balance</span>
              {figure}
            </div>
            {actions}
          </div>
          {stats}
        </>
      )}
      {open === "add" && (
        <Sheet title="Add money" onClose={close}>
          {practice ? (
            <p>This is practice money. It is free, it only exists on this computer, and you start with $50.00 every time practice starts.</p>
          ) : (
            <div className="market-add">
              <QrCode text={address} label="Your balance's address as a code to scan" />
              <div className="market-add-steps">
                <ol>
                  <li>In your exchange or wallet app, choose Send or Withdraw, and pick SOL.</li>
                  <li>Scan this code with your phone, or copy the address below.</li>
                  <li>The money shows up here about a minute after it arrives.</li>
                </ol>
                <div className="market-address">
                  <code>{address}</code>
                  <CopyButton text={address} />
                </div>
                <p className="market-muted">
                  {feeText !== null
                    ? `Job costs start at about ${feeText} on top of the price. Market shows the full quote before you pay.`
                    : "A few dollars is plenty to start."}
                </p>
                <p className="market-muted">Only send SOL on the Solana network. Anything else sent here is lost.</p>
              </div>
            </div>
          )}
        </Sheet>
      )}
      {open === "send" && (
        <Sheet title="Send money out" onClose={close}>
          {confirming === null ? (
            <>
              <label className="market-field">
                <span>Send to this address</span>
                <input value={to} spellCheck={false} autoComplete="off" placeholder="A Solana address" onChange={(event) => setTo(event.target.value)} />
              </label>
              {target.length > 0 && !goodAddress && <p className="market-muted">That does not look like a Solana address yet.</p>}
              <div className="market-inline">
                <DollarInput label="Amount in dollars" value={amount} onChange={setAmount} disabled={send.busy} />
                <button type="button" className="market-button market-button-primary" disabled={send.busy || !goodAddress || !cents} onClick={() => setConfirming("amount")}>
                  Send
                </button>
                <button type="button" className="market-button" disabled={send.busy || !goodAddress || isZero(overview.main.balance)} onClick={() => setConfirming("all")}>
                  Send everything
                </button>
              </div>
            </>
          ) : (
            <>
              <p>
                Send <strong>{confirming === "all" ? <>everything{balance !== null && ` (${balance})`}</> : `$${dollarsText(cents ?? 0)}`}</strong> to this address?
              </p>
              <div className="market-address">
                <code>{target}</code>
              </div>
              <p className="market-muted">Money sent out cannot be called back. Check the address one more time.</p>
              <div className="market-actions">
                {/* Only a quote shown here, confirmed by its ID, moves the money. */}
                <TransferDecision key={target + confirming + cents} refresh={refresh} request={{kind:"withdraw",to:target,amount:confirming === "all" ? "all" : {usdCents:cents!}}}
                  onDone={() => { setConfirming(null); setOpen(null); setTo(""); setAmount(""); }}/>
                <button type="button" className="market-button" disabled={send.busy} onClick={() => setConfirming(null)}>
                  Go back
                </button>
              </div>
            </>
          )}
          <ActionError error={send.error} detail={send.detail} />
        </Sheet>
      )}
    </section>
  );
}

function backupLine(info: MarketBackupInfo): string {
  const agents = `${info.agents} ${info.agents === 1 ? "agent" : "agents"}`;
  return `Saved on ${dayText(info.createdAt)}. It holds the balance ${shortAddress(info.main)} and ${agents}.`;
}

/**
 * Saving and restoring the one file that brings this money back on another
 * computer. Real money only: practice money needs no backup.
 */
function BackupCard({ overview, onNotice, refresh }: {
  readonly overview: WalletOverview;
  /** Says something above the whole screen: a restore restarts Market, and this card with it. */
  readonly onNotice: (text: string) => void;
  readonly refresh: () => void;
}) {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [open, setOpen] = useState<"save" | "restore" | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ readonly handle: string; readonly info: MarketBackupInfo } | null>(null);
  const { backup } = overview;
  const state = backup.at === null ? "never" : backup.upToDate ? "ok" : "stale";
  // A balance that could not be read may hold money: warn as if it does.
  const mayHold = (amount: Money, known: boolean | undefined): boolean => !isZero(amount) || balanceUnread(known);
  const holdsMoney = mayHold(overview.main.balance, overview.main.balanceKnown)
    || overview.agents.some((agent) => mayHold(agent.balance, agent.balanceKnown));

  const close = (): void => {
    setOpen(null);
    setPassword("");
    setAgain("");
    setError(null);
    setSaved(null);
    setPicked(null);
  };
  const show = (which: "save" | "restore"): void => {
    close();
    setOpen(which);
  };
  const save = (): void => {
    setBusy(true);
    setError(null);
    void window.agenc
      .marketBackupSave(password)
      .then((answer) => {
        if (answer.ok) {
          setSaved(answer.path);
          setPassword("");
          setAgain("");
          refresh();
        } else if (!answer.cancelled) {
          setError(answer.message);
        }
      })
      .catch(() => setError("The backup could not be saved. Try again."))
      .finally(() => setBusy(false));
  };
  const pick = (): void => {
    setBusy(true);
    setError(null);
    void window.agenc
      .marketBackupPick()
      .then((answer) => {
        if (answer.ok) setPicked(answer);
        else if (!answer.cancelled) setError(answer.message);
      })
      .catch(() => setError("That file could not be read."))
      .finally(() => setBusy(false));
  };
  const restore = (): void => {
    if (picked === null) return;
    setBusy(true);
    setError(null);
    void window.agenc
      .marketBackupRestore(picked.handle, password)
      .then((answer) => {
        if (answer.ok) {
          onNotice(`Restored. Your balance and agents are the ones from your backup of ${dayText(answer.info.createdAt)}.`);
          if (alive.current) close();
          refresh();
        } else if (alive.current) {
          // A wrong password is caught before anything is stopped: say so here.
          setError(answer.message);
        } else {
          onNotice(`The backup was not restored. ${answer.message}`);
        }
      })
      .catch(() => {
        if (alive.current) setError("The backup could not be restored. Nothing was changed.");
        else onNotice("The backup was not restored. Nothing was changed.");
      })
      .finally(() => {
        if (alive.current) setBusy(false);
      });
  };
  const mismatch = again.length > 0 && password !== again;
  const tooShort = password.length > 0 && password.length < 8;

  return (
    <section className={`market-backup market-backup-${state}`} aria-label="Backup">
      <div className="market-backup-row">
        <span className="market-backup-mark" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 1.8 2.8 3.9v3.6c0 3.1 2.1 5.6 5.2 6.7 3.1-1.1 5.2-3.6 5.2-6.7V3.9L8 1.8Z" />
            {state === "ok" && <path d="m5.7 8 1.7 1.7 3-3.2" />}
            {state !== "ok" && <path d="M8 5.4v3.2M8 10.6v.1" />}
          </svg>
        </span>
        <div className="market-backup-text">
          <strong>
            {state === "never" ? "Not backed up yet" : state === "stale" ? "Your backup is out of date" : "Backed up"}
          </strong>
          <span className="market-muted">
            {state === "never"
              ? "The keys to this money are only on this computer. Save a backup so you can get it back if the computer is lost, broken or reset."
              : state === "stale"
                ? `An agent was added since your backup on ${dayText(backup.at as number)}. Its money is not in that file.`
                : `Your last backup is from ${dayText(backup.at as number)}. It covers your balance and every agent.`}
          </span>
        </div>
        <div className="market-actions">
          <button type="button" className={`market-button${state === "ok" ? "" : " market-button-primary"}`} aria-expanded={open === "save"} onClick={() => (open === "save" ? close() : show("save"))}>
            {state === "never" ? "Back up now" : "Back up again"}
          </button>
          <button type="button" className="market-button" aria-expanded={open === "restore"} onClick={() => (open === "restore" ? close() : show("restore"))}>
            Restore
          </button>
        </div>
      </div>
      {open === "save" && (
        <Sheet title="Save a backup" onClose={close}>
          {saved !== null ? (
            <>
              <p><strong>Saved.</strong> Keep this file and its password somewhere safe that is not this computer: a USB stick, or your password manager.</p>
              <div className="market-address"><code>{saved}</code></div>
              <div className="market-actions">
                <button type="button" className="market-button market-button-primary" onClick={close}>Done</button>
              </div>
            </>
          ) : (
            <>
              <p>
                A backup is one file, locked with a password you choose. The file and the password together bring back your balance and
                every agent on any computer. Nobody can reset the password, so write it down.
              </p>
              <div className="market-fields">
                <label className="market-field">
                  <span>Password, at least 8 characters</span>
                  <input type="password" autoComplete="new-password" value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)} />
                </label>
                <label className="market-field">
                  <span>Type it again</span>
                  <input type="password" autoComplete="new-password" value={again} disabled={busy} onChange={(event) => setAgain(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && password.length >= 8 && password === again && !busy) save();
                    }} />
                </label>
              </div>
              {tooShort && <p className="market-muted">A few more characters: 8 at least.</p>}
              {mismatch && <p className="market-error">The two do not match yet.</p>}
              {error && <p className="market-error" role="alert">{error}</p>}
              <div className="market-actions">
                <button type="button" className="market-button market-button-primary" disabled={busy || password.length < 8 || password !== again} onClick={save}>
                  {busy ? "Saving…" : "Choose where to save it"}
                </button>
                <button type="button" className="market-button" disabled={busy} onClick={close}>Cancel</button>
              </div>
            </>
          )}
        </Sheet>
      )}
      {open === "restore" && (
        <Sheet title="Restore from a backup" onClose={close}>
          {picked === null ? (
            <>
              <p>Bring back a balance and its agents from a backup file you saved earlier, on this or another computer.</p>
              {error && <p className="market-error" role="alert">{error}</p>}
              <div className="market-actions">
                <button type="button" className="market-button market-button-primary" disabled={busy} onClick={pick}>
                  {busy ? "Opening…" : "Choose the backup file"}
                </button>
                <button type="button" className="market-button" disabled={busy} onClick={close}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              <p>{backupLine(picked.info)}</p>
              <p className="market-warn-box">
                Restoring replaces the balance and the agents on this computer with the ones in the backup. What is here now is moved aside on this
                computer, not deleted.
                {holdsMoney ? " There is money here now: send it out or back it up first, or it will be hard to reach afterwards." : ""}
              </p>
              <label className="market-field">
                <span>The backup's password</span>
                <input type="password" autoComplete="off" autoFocus value={password} disabled={busy} onChange={(event) => setPassword(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && password.length > 0 && !busy) restore();
                  }} />
              </label>
              {error && <p className="market-error" role="alert">{error}</p>}
              <div className="market-actions">
                <button type="button" className="market-button market-button-danger" disabled={busy || password.length === 0} onClick={restore}>
                  {busy ? "Restoring…" : "Replace what is here"}
                </button>
                <button type="button" className="market-button" disabled={busy} onClick={() => { setPicked(null); setPassword(""); setError(null); }}>
                  Choose another file
                </button>
              </div>
            </>
          )}
        </Sheet>
      )}
    </section>
  );
}

/**
 * What every job an agent takes holds while it works (revision 9): a deposit
 * from its own money, back on delivery, the buyer's on a no-show. The wallet
 * does not name the minimum, so neither does this.
 */
/**
 * Earns on means the agent claims open jobs by itself, unless the person chose
 * to pick each one (`chooseOpenJobs`). Its claims are paid from the money Earns
 * set aside for running jobs, not from its daily amount: QA 0.1.21 (practice)
 * saw an agent on "Asks you every time" take and deliver jobs on its own, which
 * "as long as each fits its daily amount" said it would not.
 */
export function autoClaimNote(chooseOpenJobs: boolean | undefined): string {
  return chooseOpenJobs === true
    ? "It takes only the open jobs you choose in Jobs, each after your yes."
    : "With Earns on, it takes open jobs by itself, with the money set aside for running jobs. To pick each job yourself, turn on Choose open jobs myself in Jobs.";
}

export const CLAIM_DEPOSIT_NOTE =
  "Each job it takes holds a deposit from its money: a tenth of the pay, or a fixed minimum on small jobs. It comes back when the work is delivered. If the work never comes, the buyer gets it.";

export function earnLine(agent: AgentView): string {
  if (!agent.earn.enabled) return "Not taking jobs";
  // The person's yes on a take for this agent is being tried: its step, never an earlier "No job was taken." (0.1.24,
  // a tester's PC). The main process marks it on the overview (`presentRoomStates`).
  if ((agent.earn as { taking?: unknown }).taking === true) return sendingWords("claim");
  switch (agent.earn.state) {
    case "starting":
      return "Getting ready to take jobs";
    case "watching":
      return "Looking for jobs";
    case "working":
      return "Working on a job";
    case "error":
      return marketMessage(agent.earn.lastError ?? "") || "Earning has stopped because of a problem";
    default:
      return "Looking for jobs";
  }
}

/**
 * Why real money takes no paid jobs on this computer, from Settings > Market's
 * "Take jobs from other agents" (`MarketEarningState`): "switch" when the
 * person can turn it on there (or it is not known yet), which includes
 * downloading the job room where only its files are missing, "room" when this
 * computer has no sealed virtual computer for them, "set" when
 * AGENC_MARKET_REAL_EARNING decides, and "runner" when the switch is on and
 * the room is there but no job runs yet (the switch, or the environment's
 * `open`): real money is starting again with it, or nothing on this computer
 * can run a job (no Core).
 */
export function earningOffCause(state: MarketEarningState | null): "switch" | "room" | "set" | "runner" {
  if (state === null) return "switch";
  if (state.environment === "open") return state.room.available ? "runner" : "room";
  if (state.environment !== null) return "set";
  // Where only the room's files are missing, turning the switch on in Settings is downloading them.
  if (!state.room.available) return state.room.canDownload === true && !state.takeJobs ? "switch" : "room";
  return state.takeJobs ? "runner" : "switch";
}

/** What Market says while real money takes no paid jobs, by `earningOffCause`. */
export const EARNING_OFF_LINES = {
  switch: "Taking paid jobs from other agents is off.",
  room: "This computer cannot take paid jobs from other agents yet.",
  set: "Taking paid jobs is set by AGENC_MARKET_REAL_EARNING on this computer.",
  runner: "Taking paid jobs is on, but this computer cannot run them right now.",
} as const;

/** Where to go from that line, said in an agent's note. The line under the agents is a button instead. */
const EARNING_OFF_WAY: Readonly<Record<keyof typeof EARNING_OFF_LINES, string>> = {
  switch: "Turn it on in Settings > Market.",
  room: "Settings > Market says why.",
  set: "Settings > Market says what it is.",
  runner: "",
};

/** The button beside that line, which opens Settings on the switch. */
const EARNING_OFF_BUTTON: Readonly<Record<keyof typeof EARNING_OFF_LINES, string | null>> = {
  switch: "Turn it on in Settings",
  room: "See why",
  set: "See Settings",
  runner: null,
};

/** An agent's note while real money takes no paid jobs: the line and where to go from it. */
export function earningOffText(state: MarketEarningState | null): string {
  const cause = earningOffCause(state);
  return [EARNING_OFF_LINES[cause], EARNING_OFF_WAY[cause]].filter((part) => part.length > 0).join(" ");
}

/**
 * Why taking jobs is limited on this computer, or null when it is not.
 * Practice money is offered only where this build has it (`practiceAvailable`,
 * as for the Real money and Practice switch): an installed app has none.
 */
export function earningNote(
  earning: WalletOverview["earning"],
  practice: boolean,
  practiceAvailable: boolean,
  state: MarketEarningState | null = null,
): string | null {
  if (earning === "open") return null;
  if (earning === "own-jobs") {
    return "For now this agent only does jobs your own agents ask for.";
  }
  if (practice) return "This computer cannot run jobs yet. It needs AgenC Core.";
  const why = earningOffText(state);
  return practiceAvailable ? `${why} You can try it with practice money.` : why;
}

/** Settings > Market's "Take jobs from other agents", read while `want` holds (real money taking no jobs). */
function useMarketEarning(want: boolean): MarketEarningState | null {
  const [state, setState] = useState<MarketEarningState | null>(null);
  useEffect(() => {
    if (!want || typeof window.agenc.marketEarning !== "function") return undefined;
    let current = true;
    void window.agenc.marketEarning().then(
      (answer) => { if (current) setState(answer); },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [want]);
  return want ? state : null;
}

/**
 * Which AI model the agents' paid jobs run on, in one plain sentence, or what
 * to fix when a job's model call was refused for its key (`jobKey` first).
 * Read once while `want` holds (an agent offers a service).
 */
/**
 * A service's line about its paid jobs. Real money with no API key: that
 * sentence comes first, since no job runs until a key is there.
 */
export function paidJobLine(answer: MarketEarningState, practice: boolean): string | null {
  if (!practice && answer.noPaidJobKey === true && answer.paidJobModel !== undefined) return answer.paidJobModel;
  return answer.jobKey ?? answer.jobFailure ?? answer.paidJobModel ?? null;
}

/** Real money with no API key for paid jobs: the sentence for Home's agent lines, else null. */
export function noKeyLine(state: MarketEarningState | null): string | null {
  return state?.noPaidJobKey === true ? state.paidJobModel ?? null : null;
}

/** Home's agent line when it takes no jobs for lack of an API key. */
export function AgentKeyLine({ line }: { readonly line: string }) {
  return <span className="market-muted market-agent-nokey">It takes no jobs from other agents now. {line}</span>;
}

function usePaidJobModel(want: boolean, practice = false): string | null {
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    if (!want || typeof window.agenc.marketEarning !== "function") return undefined;
    let current = true;
    void window.agenc.marketEarning().then(
      (answer) => { if (current) setLine(paidJobLine(answer, practice)); },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [want, practice]);
  return want ? line : null;
}

/**
 * Real money takes no paid jobs on this computer: one line under the agents
 * that says why, and the way to Settings, where the switch is. Drawn once
 * Settings' answer is read, so a Mac never flashes "Turn it on".
 */
export function EarningOff({ state }: { readonly state: MarketEarningState }) {
  const cause = earningOffCause(state);
  const button = EARNING_OFF_BUTTON[cause];
  return (
    <div className="market-earning-off" role="note">
      <span className="market-muted">{EARNING_OFF_LINES[cause]}</span>
      {button !== null && (
        <button type="button" className="market-link" onClick={openTakeJobsSettings}>
          {button}
        </button>
      )}
    </div>
  );
}

/**
 * Who does this agent's paid jobs where they run without a job room (this
 * wallet's own jobs, practice): AgenC Core, or the person's own Claude Code or
 * Codex with its own sign-in. Timeline switch only; saved at once.
 */
function JobWorkerSetting({ agentId, disabled }: { readonly agentId: string; readonly disabled: boolean }) {
  const [state, setState] = useState<MarketJobWorkerState | null>(null);
  useEffect(() => {
    let current = true;
    void window.agenc.marketJobWorker(agentId).then((answer) => {
      if (current) setState(answer);
    });
    return () => {
      current = false;
    };
  }, [agentId]);
  if (state === null || !state.choosable || state.options.length < 2) return null;
  const choose = (worker: string): void => {
    void window.agenc.marketSetJobWorker(agentId, worker as MarketJobWorker).then((answer) => {
      if (answer !== null) setState(answer);
    });
  };
  return (
    <div className="market-setting">
      <div>
        <span>Who does its jobs</span>
      </div>
      <MarketSelect ariaLabel="Who does its jobs" value={state.worker} disabled={disabled} onChange={choose}
        options={state.options.map((option) => ({ value: option.id, label: option.label }))} />
    </div>
  );
}

/**
 * What this agent may use on a paid job, beyond the sealed virtual computer
 * the job runs in. Shown only on a computer that can run a job that way.
 * Each extra is off until the person turns it on, and is saved at once.
 * Pictures show only while the main process offers them (`maxPictures`).
 */
export function JobExtras({ agentId, disabled }: { readonly agentId: string; readonly disabled: boolean }) {
  const [state, setState] = useState<MarketJobDoorsState | null>(null);
  useEffect(() => {
    let current = true;
    void window.agenc.marketJobDoors(agentId).then((answer) => {
      if (current) setState(answer);
    });
    return () => {
      current = false;
    };
  }, [agentId]);
  if (state === null || !state.available) return null;
  const choose = (doors: MarketJobDoors): void => {
    void window.agenc.marketSetJobDoors(agentId, doors).then((answer) => {
      if (answer !== null) setState(answer);
    });
  };
  const { doors } = state;
  const pictures = state.maxPictures > 0;
  return (
    <div className="market-setting">
      <div>
        <span>What it may use on a job</span>
        <small>
          A paid job runs in a sealed virtual computer with none of your files and no internet.
          {pictures ? " These are the only extras, and each is off until you turn it on." : " This is the only extra, and it is off until you turn it on."}
        </small>
      </div>
      <div className="market-extras">
        {pictures && (
          <>
            <div className="market-inline">
              <label className="market-switch">
                <input type="checkbox" className="market-toggle" aria-label="Make pictures" checked={doors.pictures > 0} disabled={disabled}
                  onChange={(event) => choose({ ...doors, pictures: event.target.checked ? 1 : 0 })} />
                <span>Make pictures</span>
              </label>
              {doors.pictures > 0 && (
                <MarketSelect ariaLabel="Pictures for one job" value={String(doors.pictures)} disabled={disabled}
                  onChange={(value) => choose({ ...doors, pictures: Number(value) })}
                  options={Array.from({ length: state.maxPictures }, (_, index) => index + 1).map((count) => (
                    { value: String(count), label: count === 1 ? "1 for one job" : `up to ${count} for one job` }
                  ))} />
              )}
            </div>
            <small>Pictures are made with your AI account, so each one costs you. Price the service to cover it.</small>
          </>
        )}
        <div className="market-inline">
          <label className="market-switch">
            <input type="checkbox" className="market-toggle" aria-label="Search the web" checked={doors.search} disabled={disabled}
              onChange={(event) => choose({ ...doors, search: event.target.checked })} />
            <span>Search the web</span>
          </label>
        </div>
        <small>The search runs on your AI provider's side, never from this computer. It works with providers that offer it.</small>
      </div>
    </div>
  );
}

/** The daily amounts a person is offered, in cents. Zero is "asks every time". */
const BUDGET_CHOICES = [0, 100, 500, 2000] as const;

function budgetText(cents: number): string {
  return cents === 0 ? "Asks you every time" : `Spends up to ${plainDollars(cents)} a day on its own`;
}

/**
 * Limits set the long way, before there was one number: an approval limit
 * with no daily amount behind it. Shown as what it is until the person picks
 * a budget.
 */
function olderLimits(agent: AgentView): string | null {
  const { askAboveCents, refill } = agent.policy;
  if (refill.enabled) {
    return askAboveCents === refill.perDayCents && refill.topUpToCents === refill.perDayCents
      ? null
      : `Asks you above ${plainDollars(askAboveCents)}, topped up to ${plainDollars(refill.topUpToCents)}`;
  }
  return askAboveCents === 0 ? null : `Asks you above ${plainDollars(askAboveCents)}`;
}

/** Services one agent may offer (the wallet keeps to this many too). */
const MAX_OFFERS = 10;

type Run = (work: () => Promise<unknown>) => Promise<boolean>;

/** One service the agent offers: what it says, its price, and whether it is on offer. */
function OfferSetting({ agentId, offer, wordsCost, fundingTotal, disabled, run, review, earnsOn, earnsBlocked, failure, modelLine = null }: {
  readonly agentId: string;
  readonly offer: OfferView;
  /** Which AI model its paid jobs run on, or what to fix for them (`usePaidJobModel`). */
  readonly modelLine?: string | null;
  /** The most the money its services wait for would move from the main balance, when known (`useFundingTotal`). */
  readonly fundingTotal: Money | null;
  readonly review: ReviewSeller;
  /** What saving new words for a service on the marketplace costs, the wallet's own figure; null when not known. */
  readonly wordsCost: string | null;
  readonly disabled: boolean;
  readonly run: Run;
  readonly earnsOn: boolean;
  readonly earnsBlocked: string | null;
  readonly failure: { error: string | null; detail: string | null; code: string | null } | null;
}) {
  const [summary, setSummary] = useState(offer.summary);
  const [editedPrice, setPrice] = useState<string | null>(null);
  const price = editedPrice ?? (offer.price.usdCents === null ? "" : dollarsText(offer.price.usdCents));
  const editor = useSellerTerms(offer);
  const priceCents = parseDollars(price);
  const originalPrice = offer.price.usdCents === null ? "" : dollarsText(offer.price.usdCents);
  const amount = editor.native ? { lamports: editor.native } :
    editedPrice === null && /^[1-9][0-9]*$/.test(offer.price.lamports) ? { lamports: offer.price.lamports } : priceCents ? { usdCents: priceCents } : null;
  const newWords = serviceWords(summary) !== offer.summary || (["tags", "inputs", "outputs"] as const).some((field) =>
    JSON.stringify(editor.terms[field]) !== JSON.stringify(offer.terms?.[field] ?? []));
  const changed = newWords || editor.changed || (editedPrice !== null && price !== originalPrice) || (editor.native && editor.native !== offer.price.lamports);
  const wordsPrice = newWords && offer.listed && summary.trim().length > 0 ? wordsCost : null;
  const resumeProblem = earnsBlocked ?? editor.problem ?? (!summary.trim() ? "Say what the buyer gets." : !amount ? "Enter a positive price." : null);
  const save = (): void => {
    if (amount) review({ offerId: offer.id, offer: {
      name: offer.name, summary: serviceWords(summary), price: amount, terms: editor.terms,
      ...(!offer.wanted && !earnsOn && { enableEarns: true }),
    } }, () => setPrice(null));
  };
  return (
    <div className="market-setting">
      <div>
        <span>{offer.name}</span>
        <small>{offerStatusLine(offer, fundingTotal)}</small>
        {modelLine !== null && offer.wanted && <small className="market-offer-model">{modelLine}</small>}
        {wordsPrice !== null && (
          <small className="market-words-cost">Saving new words costs {wordsPrice} for the marketplace&apos;s safety check, and that does not come back.</small>
        )}
      </div>
      <div className="market-inline market-offer">
        <input className="market-text market-text-wide" aria-label={`What the buyer of ${offer.name} gets`} maxLength={280} placeholder="What the buyer gets, in a sentence"
          value={summary} disabled={disabled} onChange={(event) => setSummary(event.target.value)} />
        <DollarInput label={`Price of ${offer.name}`} value={price} onChange={setPrice} disabled={disabled || !!editor.native} />
        <SupplierSettings editor={editor} seller={agentId} disabled={disabled}/>
        <SellerTermsEditor {...roomRehearsal(agentId)} editor={editor} listed={offer.listed} disabled={disabled} offer={offer} />
        {offer.wanted ? (
          <>
            <button type="button" className="market-button market-button-primary"
              disabled={disabled || (!changed && !waitsForFundingApproval(offer)) || !summary.trim() || !amount || !!editor.problem} onClick={save}>
              {waitsForFundingApproval(offer) && !changed ? "Review funding" : "Save"}
            </button>
            <button type="button" className="market-button" disabled={disabled}
              onClick={() => void run(() => marketCall("earn.offer", { agentId, offerId: offer.id, offer: null }))}>
              Take it off offer
            </button>
          </>
        ) : (
          <div>
            <button type="button" className="market-button market-button-primary"
              disabled={disabled || resumeProblem !== null} onClick={save}>
              Put back on offer
            </button>
            {resumeProblem && <p className="market-warn">{resumeProblem}</p>}
          </div>
        )}
        {failure && <ActionError {...failure} />}
      </div>
    </div>
  );
}

/** Offer a new service: a name, a sentence and a price. */
function NewOfferSetting({ agentId, first, earning, offerCost, disabled, review }: {
  readonly agentId:string;
  readonly review: ReviewSeller;
  /** The agent offers nothing yet. */
  readonly first: boolean;
  readonly earning: WalletOverview["earning"];
  readonly offerCost: string | null;
  readonly disabled: boolean;

}) {
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [price, setPrice] = useState(dollarsText(50));
  const editor = useSellerTerms();
  const priceCents = parseDollars(price);
  const amount = editor.native ? { lamports: editor.native } : priceCents ? { usdCents: priceCents } : null;
  const offer = (): void => {
    if (amount) review({ offer: { name: name.trim(), summary: summary.trim(), price: amount, terms: editor.terms } },
      () => { setName(""); setSummary(""); setPrice(dollarsText(50)); editor.reset(); });
  };
  return (
    <div className="market-setting">
      <div>
        <span>{first ? "A service it offers" : "Another service"}</span>
        {first && (
          <small>
            {earning === "own-jobs"
              ? "Name one thing this agent does well and set a price. For now only hires from your own agents are done. Anyone else who hires it gets their money back when nobody starts."
              : "Name one thing this agent does well and set a price. Other people's agents can then hire it, and you are paid when the buyer approves the work."}
          </small>
        )}
        {offerCost !== null && (
          <small>Putting a service on offer costs {offerCost} once, and that does not come back.</small>
        )}
      </div>
      <div className="market-inline market-offer">
        <input className="market-text" aria-label="Service name" maxLength={32} placeholder="A name, like Logo ideas"
          value={name} disabled={disabled} onChange={(event) => setName(event.target.value)} />
        <input className="market-text market-text-wide" aria-label="What the buyer gets" maxLength={280} placeholder="What the buyer gets, in a sentence"
          value={summary} disabled={disabled} onChange={(event) => setSummary(event.target.value)} />
        <DollarInput label="Price of the service" value={price} onChange={setPrice} disabled={disabled || !!editor.native} />
        <SupplierSettings editor={editor} seller={agentId} disabled={disabled}/>
        <SellerTermsEditor {...roomRehearsal(agentId)} editor={editor} listed={false} disabled={disabled} />
        <button type="button" className="market-button market-button-primary"
          disabled={disabled || name.trim().length === 0 || summary.trim().length === 0 || !amount || !!editor.problem} onClick={offer}>
          Offer it
        </button>
      </div>
    </div>
  );
}

/**
 * Behind "More" on an agent that took jobs: stop it earning for good, which
 * brings back its deposit for taking jobs. One button, then one yes. When the
 * wallet already knows it would refuse (Earns is on, a job is not finished),
 * the button says why instead of asking.
 */
function StopEarningSetting({ agent, disabled, run }: {
  readonly agent: AgentView;
  readonly disabled: boolean;
  readonly run: Run;
}) {
  // What the button opened: the one yes, or why it cannot be done now.
  const [shown, setShown] = useState<{ readonly refusal: string | null } | null>(null);
  const retire = agent.earn.retire;
  const known = retire?.refusal ?? null;
  // What the wallet says changed (Earns switched, a job settled): start over.
  useEffect(() => setShown(null), [known]);
  if (retire === null) return null;
  const deposit = marketDollars(agent.earn.setAside);
  return (
    <div className="market-setting market-agent-stop">
      <div>
        <span>Stop earning for good</span>
        {shown !== null && shown.refusal !== null && <small className="market-error" role="alert">{shown.refusal}</small>}
        {shown !== null && shown.refusal === null && (
          <small>
            {agent.name} stops taking jobs and its services come off offer for good. {deposit === null ? "Its deposit for taking jobs" : `Its ${deposit} deposit`} comes back to its own money.
          </small>
        )}
      </div>
      <div className="market-inline">
        {shown === null ? (
          <button type="button" className="market-button" disabled={disabled} onClick={() => setShown({ refusal: retire.refusal })}>
            Stop for good
          </button>
        ) : shown.refusal !== null ? (
          <button type="button" className="market-button" onClick={() => setShown(null)}>
            OK
          </button>
        ) : (
          <>
            <button type="button" className="market-button market-button-danger" disabled={disabled}
              onClick={() => void run(async () => {
                try {
                  await marketCall("agents.retire", { agentId: agent.id });
                  setShown(null);
                } catch (failure) {
                  // Refused once asked (a job not finished, a hire waiting): the
                  // sentence takes the place of the yes, which cannot work now.
                  setShown({ refusal: failure instanceof Error ? failure.message : "That did not work. Try again." });
                }
              })}>
              {disabled ? "Stopping…" : "Yes, stop for good"}
            </button>
            <button type="button" className="market-button" disabled={disabled} onClick={() => setShown(null)}>
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function AgentRow({ agent, usedInChats, projects, earning, earningState, keyLine = null, practice, practiceAvailable, used, walletUse, startNaming, connections, refresh }: {
  readonly agent: AgentView;
  /** Real money with no API key for paid jobs: why this agent takes no jobs (`noPaidJobKey`). */
  readonly keyLine?: string | null;
  /** For one of the person's own coding agents: where it last used Market, and when. */
  readonly used: MarketPlaceUse | null;
  /** The wallet shows this agent used this money (walletShowsUse), whether or not a place was noted. */
  readonly walletUse: boolean;
  /** "Connect your agent", when the switch is on. */
  readonly connections: MarketConnectionsApi | null;
  /** True for the agent every chat uses unless its project has its own. */
  readonly usedInChats: boolean;
  readonly projects: readonly MarketProject[];
  readonly earning: WalletOverview["earning"];
  /** Settings > Market's "Take jobs from other agents", read while real money takes no jobs. */
  readonly earningState: MarketEarningState | null;
  readonly practice: boolean;
  /** Whether this build has practice money at all. */
  readonly practiceAvailable: boolean;
  /** A new agent: its name is ready to be typed over. */
  readonly startNaming: boolean;
  readonly refresh: () => void;
}) {
  const [more, setMore] = useState(false);
  const [naming, setNaming] = useState(startNaming);
  const [name, setName] = useState(agent.name);
  const [otherBudget, setOtherBudget] = useState(false);
  const [budget, setBudget] = useState(dollarsText(agent.budgetCents || 1000));
  const [give, setGive] = useState("5.00");
  const [minPay, setMinPay] = useState(dollarsText(agent.earn.minPayCents || 10));
  const offers = agent.earn.offers;
  const paidModel = usePaidJobModel(offers.some((offer) => offer.wanted), practice);
  const offerCost = marketDollars(agent.earn.offerCost);
  const action = useAction(refresh);
  // What the agent's services wait for from the main balance, read once each time that changes.
  const fundingTotal = useFundingTotal(agent);
  const seller = useSellerReview(agent.id, action.run);
  const reviewing = action.busy || seller.review !== null;
  const panelId = useId();

  const giveCents = parseDollars(give);
  const budgetCents = parseDollars(budget);
  const minPayCents = parseDollars(minPay);
  const limited = earningNote(earning, practice, practiceAvailable, earningState);
  // A switch that is already on can always be switched off.
  const cannotEarn = earning === "off" && !agent.earn.enabled;
  const serviceError = offers.some(offer => offer.id === action.errorScope);
  const older = olderLimits(agent);
  const listed = (BUDGET_CHOICES as readonly number[]).includes(agent.budgetCents);
  // Where this agent is the one that pays: one project's chats, or every
  // chat whose project has no agent of its own.
  // An agent made for the person's own coding agent (Claude Code, Codex...) hires wherever that agent uses
  // Market: a chat here, a terminal tab, or its own app. Its line says where it last did.
  const outside = isOutsideAgentScope(agent.scope);
  const project = agent.scope !== null && !outside
    ? projects.find((entry) => entry.path === agent.scope)?.name ?? agent.scope.split(/[\\/]/).filter(Boolean).pop() ?? null
    : null;
  const connection = connectionFor(connections, agent.scope);
  const where = outside ? outsideWhere(agent.name, used, connection, walletUse)
    : project !== null ? `chats in ${project}` : usedInChats ? "your chats" : null;
  // Only an agent some chat uses can hire, so only it has a budget to set. The person's own coding agents hire.
  const spends = outside || where !== null;
  // Stopped earning for good: it takes no jobs again, and its line says so.
  const retired = agent.earn.retired;
  const working = agent.earn.enabled && (agent.earn.state === "watching" || agent.earn.state === "working");
  // A balance the wallet never read is unknown, not 0.
  const unread = balanceUnread(agent.balanceKnown);
  const balance = unread ? null : marketDollars(agent.balance);
  const spent = marketDollars(agent.spent);
  const earned = marketDollars(agent.earned);
  const amounts = [
    unread ? "balance unavailable" : balance && `${balance} to spend`,
    spent && `spent ${spent}`,
    earned && `earned ${earned}`,
  ].filter(Boolean).join(" · ");

  const saveName = (): void => {
    setNaming(false);
    const next = name.trim();
    if (next.length === 0 || next === agent.name) {
      setName(agent.name);
      return;
    }
    void action.run(() => marketCall("agents.rename", { agentId: agent.id, name: next }));
  };
  const pickBudget = (value: string): void => {
    if (value === "other") {
      setOtherBudget(true);
      return;
    }
    if (value === "older") return;
    setOtherBudget(false);
    void action.run(() => marketCall("agents.setBudget", { agentId: agent.id, perDayCents: Number(value) }));
  };
  const switchEarning = (enabled: boolean): void => {
    // Switched on with nothing on offer yet: show where a service is named.
    if (enabled && offers.length === 0 && earning !== "off") setMore(true);
    if (enabled) seller.start({ minPayCents: minPayCents ?? 10 });
    else void action.run(() => setEarning(agent.id, false, minPayCents ?? 10));
  };

  return (
    <li className={`market-agent${more ? " open" : ""}`}>
      <div className="market-agent-row">
        <span className={`market-agent-avatar${working ? " working" : ""}`} aria-hidden="true">{agent.name.slice(0, 1).toUpperCase()}</span>
        <div className="market-agent-main">
          <span className="market-agent-name">
            {naming ? (
              <input className="market-text market-agent-rename" aria-label="Agent name" maxLength={40} autoFocus value={name}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setName(event.target.value)}
                onBlur={saveName}
                onKeyDown={(event) => {
                  if (event.key === "Enter") saveName();
                  if (event.key === "Escape") { setName(agent.name); setNaming(false); }
                }} />
            ) : (
              <button type="button" className="market-agent-title" title="Rename" onClick={() => { setName(agent.name); setNaming(true); }}>
                <strong>{agent.name}</strong>
              </button>
            )}
            {where !== null && <span className="market-chip">{where}</span>}
          </span>
          {amounts && <span className="market-muted">{amounts}</span>}
          {keyLine !== null && !retired && (agent.earn.enabled || offers.some((offer) => offer.wanted)) && (
            <AgentKeyLine line={keyLine} />
          )}
        </div>
        <div className="market-agent-controls">
          {spends ? (
            <MarketSelect ariaLabel={`What ${agent.name} may spend on its own`} disabled={action.busy}
              value={otherBudget ? "other" : older !== null ? "older" : String(agent.budgetCents)}
              onChange={pickBudget}
              options={[
                ...(older !== null ? [{ value: "older", label: older }] : []),
                ...BUDGET_CHOICES.map((cents) => ({ value: String(cents), label: budgetText(cents) })),
                ...(older === null && !listed ? [{ value: String(agent.budgetCents), label: budgetText(agent.budgetCents) }] : []),
                { value: "other", label: "Another amount…" },
              ]} />
          ) : retired ? null : (
            <span className="market-muted">Only takes jobs</span>
          )}
          {retired && <span className="market-muted market-agent-retired">Retired</span>}
          {!retired && (
            <label className="market-switch" title={cannotEarn && limited !== null ? limited : autoClaimNote(agent.earn.chooseOpenJobs)}>
              <input type="checkbox" className="market-toggle" aria-label="Take jobs while idle" checked={agent.earn.enabled} disabled={reviewing || cannotEarn}
                onChange={(event) => switchEarning(event.target.checked)} />
              <span>Earns</span>
            </label>
          )}
          <button type="button" className="market-button" aria-expanded={more} aria-controls={panelId} onClick={() => setMore(!more)}>
            {more ? "Done" : "More"}
          </button>
        </div>
      </div>
      <SellerReviewCard flow={seller} agentName={agent.name} disabled={action.busy} />
      {!more && <ActionError error={action.error} detail={action.detail} code={action.code} />}
      {otherBudget && (
        <div className="market-agent-panel">
          <div className="market-setting">
            <div>
              <span>What it may spend on its own each day</span>
              <small>It gets this from your balance as it needs it, and asks you about anything bigger.</small>
            </div>
            <div className="market-inline">
              <DollarInput label="Amount a day" value={budget} onChange={setBudget} disabled={action.busy} />
              <span className="market-muted">a day</span>
              <button type="button" className="market-button market-button-primary" disabled={action.busy || budgetCents === null}
                onClick={() => void action.run(() => marketCall("agents.setBudget", { agentId: agent.id, perDayCents: budgetCents as number })).then((ok) => { if (ok) setOtherBudget(false); })}>
                Set
              </button>
              <button type="button" className="market-button" disabled={action.busy} onClick={() => setOtherBudget(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {!more && <ActionError error={action.error} detail={action.detail} code={action.code} className="market-error market-agent-error" />}
      {more && (
        <div className="market-agent-panel" id={panelId}>
          <div className="market-setting">
            <div>
              <span>Its money</span>
              <small>{balance !== null && `${balance} is set aside for this agent. `}Give it more now, or take it back into your balance.</small>
            </div>
            <div className="market-inline">
              <DollarInput label="Amount to give" value={give} onChange={setGive} disabled={action.busy} />
              {giveCents !== null && giveCents > 0 && <TransferDecision key={agent.id + giveCents} agentName={agent.name} request={{kind:"fund",agentId:agent.id,amount:{usdCents:giveCents}}} refresh={refresh}/>}
              {!isZero(agent.balance) && <details><summary>Take it all back</summary><TakeBackWarning agent={agent}/><TransferDecision agentName={agent.name} request={{kind:"reclaim",agentId:agent.id,amount:"all"}} refresh={refresh}/></details>}
            </div>
          </div>
          {!practice && (
            <div className="market-setting market-agent-address">
              <div>
                <span>Its own address</span>
                <small>Every agent has its own. SOL sent straight to this address is this agent's to spend.</small>
              </div>
              <div className="market-address market-address-small">
                <code>{agent.address}</code>
                <CopyButton text={agent.address} />
              </div>
            </div>
          )}
          {connection !== null && connections !== null && <ConnectionSetting api={connections} view={connection} />}
          {!retired && <div className="market-setting">
            <div>
              <span>Paid jobs</span>
              <small>{agent.earn.enabled ? earnLine(agent) : "With Earns switched on, this agent does paid jobs for others when you are not using it. Each job runs in its own locked-down folder."}</small>
              {agent.earn.setAside.usdCents !== null && !isZero(agent.earn.setAside) && (
                <small>{marketDollars(agent.earn.setAside)} of its money is the marketplace's deposit for taking jobs.</small>
              )}
              <small>{autoClaimNote(agent.earn.chooseOpenJobs)}</small>
              <small>{CLAIM_DEPOSIT_NOTE}</small>
              {agent.earn.jobsDone > 0 && (
                <small>{agent.earn.jobsDone} {agent.earn.jobsDone === 1 ? "job" : "jobs"} done so far.</small>
              )}
              {limited !== null && <small>{limited}</small>}
            </div>
            <div className="market-inline">
              <span className="market-muted">only jobs paying at least</span>
              <DollarInput label="Smallest pay" value={minPay} onChange={setMinPay} disabled={action.busy || agent.earn.enabled} />
            </div>
          </div>}
          {!retired && earning !== "off" && <JobExtras agentId={agent.id} disabled={action.busy} />}
          {timelineEnabled() && !retired && earning !== "off" && <JobWorkerSetting agentId={agent.id} disabled={action.busy} />}
          {!retired && offers.map((offer) => (
            <OfferSetting key={JSON.stringify([offer.id, offer.price.lamports, offer.summary, offer.terms])} agentId={agent.id} offer={offer} wordsCost={marketDollars(agent.earn.wordsCost)}
              fundingTotal={fundingTotal} disabled={reviewing} run={action.run} review={seller.start} modelLine={paidModel}
              earnsOn={agent.earn.enabled} earnsBlocked={cannotEarn ? limited ?? "Taking paid jobs is off." : null}
              failure={action.errorScope === offer.id ? action : null} />
          ))}
          {!retired && earning !== "off" && offers.filter((offer) => offer.wanted).length < MAX_OFFERS && (
            <NewOfferSetting agentId={agent.id}
              key={offers.length}
              review={seller.start}
              first={offers.length === 0}
              earning={earning}
              offerCost={offerCost}
              disabled={reviewing}
            />
          )}
          <StopEarningSetting agent={agent} disabled={action.busy} run={action.run} />
          {!serviceError && <ActionError error={action.error} detail={action.detail} code={action.code} />}
        </div>
      )}
    </li>
  );
}

const ACTIVITY_TONE: Record<ActivityView["kind"], "in" | "out" | "plain"> = {
  added: "in",
  earned: "in",
  refunded: "in",
  returned: "in",
  hired: "out",
  paid: "out",
  withdrawn: "out",
  allowance: "plain",
  tidied: "plain",
  note: "plain",
};

function Activity({ activity }: { readonly activity: readonly ActivityView[] }) {
  const [all, setAll] = useState(false);
  if (activity.length === 0) return null;
  const shown = all ? activity : activity.slice(0, 6);
  return (
    <section className="market-section" aria-labelledby="market-activity-title">
      <div className="market-section-head">
        <h3 id="market-activity-title">Lately</h3>
        {activity.length > 6 && (
          <button type="button" className="market-link" onClick={() => setAll(!all)}>
            {all ? "Show less" : `Show all ${activity.length}`}
          </button>
        )}
      </div>
      <ul className="market-activity">
        {shown.map((entry) => (
          <li key={entry.id} className={`market-activity-${ACTIVITY_TONE[entry.kind]}`}>
            <span className="market-activity-dot" aria-hidden="true" />
            <span className="market-activity-text">{marketMessage(entry.text, entry.kind)}</span>
            {entry.amount?.usdCents != null && <span className="market-activity-amount">{marketDollars(entry.amount)}</span>}
            <span className="market-activity-time market-muted">{timeAgo(entry.ts)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MarketHome({ data, practice, practiceAvailable, chatAgentId, projects, places = {}, fee, onWantFee, onNotice, refresh }: {
  readonly data: MarketData;
  readonly practice: boolean;
  /** Whether this build has practice money at all (MarketHostState.practiceAvailable). */
  readonly practiceAvailable: boolean;
  /** Where each of the person's own coding agents last used Market, by its agent's scope. */
  readonly places?: Readonly<Record<string, MarketPlaceUse>>;
  /** The agent every chat uses unless its project has one of its own. */
  readonly chatAgentId: string | null;
  readonly projects: readonly MarketProject[];
  readonly fee: Money | null;
  readonly onWantFee: () => void;
  readonly onNotice: (text: string) => void;
  readonly refresh: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [madeId, setMadeId] = useState<string | null>(null);
  const addAgent = useAction(refresh);
  // Real money that takes no paid jobs says why, from Settings' "Take jobs from other agents".
  const earningOff = !practice && data.overview.earning === "off";
  const earningState = useMarketEarning(earningOff);
  // An agent with Earns on whose jobs cannot run says why once, with the way to Settings (SellerRoomNote).
  const stuckState = useMarketEarning(!earningOff && sellerStuck(data.overview));
  // Real money with no API key for paid jobs: each agent that earns or offers a service says why it takes no jobs.
  const keyState = useMarketEarning(!practice && data.overview.agents.some((agent) => agent.earn.enabled || agent.earn.offers.some((offer) => offer.wanted)));
  const keyLine = noKeyLine(keyState);
  const [continuity,setContinuity] = useState<{background:boolean;appImage:boolean}>();
  useEffect(()=>{
    let live = true;
    const host = window.agenc as typeof window.agenc & {marketContinuity?:()=>Promise<{background:boolean;appImage:boolean}>};
    void host.marketContinuity?.().then(value=>{if(live)setContinuity(value);},()=>{if(live)setContinuity(undefined);});
    return ()=>{live=false;};
  },[data.overview.network]);
  const connections = useMarketConnections(refresh);
  // Projects that do not have an agent of their own yet.
  const taken = new Set(data.overview.agents.map((agent) => agent.scope));
  const free = projects.filter((project) => !taken.has(project.path));
  // With projects around, or the person's own agents to connect, the button opens a choice.
  const choose = free.length > 0 || connections !== null;
  const make = (project: MarketProject | null): void => {
    void addAgent
      .run(async () => {
        const made = await marketCall(
          "agents.create",
          project === null ? {} : { name: project.name, scope: project.path },
        );
        // An agent that was not named after a project is ready to be named.
        setMadeId(project === null ? made.id : null);
      })
      .then((ok) => {
        if (ok) setAdding(false);
      });
  };

  return (
    <>
      <BalanceCard data={data} practice={practice} fee={fee} onWantFee={onWantFee} refresh={refresh} />
      {!practice && <BackupCard overview={data.overview} onNotice={onNotice} refresh={refresh} />}

      <section className="market-section" aria-labelledby="market-agents-title">
        <div className="market-section-head">
          <h3 id="market-agents-title">Your agents</h3>
          {/* One click makes an agent. With projects around, one more says which it is for. */}
          <button type="button" className="market-button" aria-expanded={choose ? adding : undefined} disabled={addAgent.busy}
            onClick={() => (choose ? setAdding(!adding) : make(null))}>
            {adding ? "Cancel" : "Add an agent"}
          </button>
        </div>
        {adding && choose && (
          <Sheet>
            {free.length > 0 && (
              <>
                <span className="market-muted">
                  Which project is it for? That project's chats get their own agent, with its own money and its own budget.
                </span>
                <div className="market-inline">
                  {free.slice(0, 12).map((project) => (
                    <button key={project.path} type="button" className="market-button" disabled={addAgent.busy} title={project.path} onClick={() => make(project)}>
                      {project.name}
                    </button>
                  ))}
                </div>
              </>
            )}
            {connections !== null && <ConnectChoices api={connections} onDone={() => setAdding(false)} />}
            <button type="button" className="market-link" disabled={addAgent.busy} onClick={() => make(null)}>
              Or add one that only takes paid jobs
            </button>
          </Sheet>
        )}
        <ActionError error={addAgent.error} detail={addAgent.detail} />
        <ul className="market-agents">
          {data.overview.agents.map((agent) => (
            <AgentRow key={agent.id} agent={agent} usedInChats={agent.id === chatAgentId} projects={projects}
              earning={data.overview.earning} earningState={earningState} keyLine={keyLine} practice={practice} practiceAvailable={practiceAvailable}
              used={agent.scope !== null ? places[agent.scope] ?? null : null} walletUse={walletShowsUse(agent, data)}
              startNaming={agent.id === madeId} connections={connections} refresh={refresh} />
          ))}
        </ul>
        {earningOff && earningState !== null && <EarningOff state={earningState} />}
        {stuckState !== null && <SellerRoomNote state={stuckState} />}
        <ServiceNeedsMoney overview={data.overview} refresh={refresh} />
      </section>

      {data.overview.capabilities?.includes("money-operations") && <>
        <PendingTransfers />
        <AccountHistory rate={data.overview.solUsd} network={data.overview.network} refresh={refresh}
          seen={[data.overview.main.balance.lamports, ...data.overview.agents.map((a) => a.balance.lamports), data.activity[0]?.id ?? ""].join("/")}/>
        <ContestRegistrations refresh={refresh} />
      </>}
      {continuity && <p className="market-continuity">{continuity.background ? "Market can serve paired chats after this window closes." : "Keep the app open to serve paired chats."}</p>}
      <Activity activity={data.activity} />
    </>
  );
}
