import { useEffect, useState } from "react";
import type { AgentView, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { TransferDecision, TransferOverview } from "./ConnectedJobPanels.js";
import { marketCall, marketDollars } from "../../market.js";
import { isWindowVisible, onWindowShown } from "../../windowVisibility.js";

/**
 * A live service that cannot take the hire it was given because its agent's
 * own money is short (rt5 tester C bug 1): which service, the exact amount,
 * and one way to add it. The wallet says it (`earn.needsMoney`) only while
 * the money is missing; once it arrives the worker takes the job by itself,
 * without switching Earns off and on.
 */
export interface NeedsMoneyNote {
  readonly agentId: string;
  readonly agentName: string;
  readonly text: string;
  /** The exact amount to add, in lamports, for the transfer quote. */
  readonly lamports: string;
  /** "$0.96", rounded up so it is always enough, or null without a price. */
  readonly dollars: string | null;
  /**
   * Those whole cents, which the transfer quote is asked for, so the button,
   * the quote and the record say one figure (rt6 tester A: "Add $0.83" opened
   * "... gets $0.82"). Null without a price: the exact lamports then.
   */
  readonly cents: number | null;
}

export function needsMoneyNotes(overview: Pick<WalletOverview, "agents">): NeedsMoneyNote[] {
  const notes: NeedsMoneyNote[] = [];
  for (const agent of overview.agents as readonly AgentView[]) {
    const needs = agent.earn.enabled ? agent.earn.needsMoney : null;
    if (!needs || !/^\d+$/.test(needs.amount.lamports) || needs.amount.lamports === "0") continue;
    const cents = needs.amount.usdCents;
    notes.push({
      agentId: agent.id,
      agentName: agent.name,
      text: needs.text,
      lamports: needs.amount.lamports,
      dollars: cents === null ? null : marketDollars({ lamports: needs.amount.lamports, usdCents: Math.max(1, Math.ceil(cents - 1e-6)) }),
      cents: cents === null ? null : Math.max(1, Math.ceil(cents - 1e-6)),
    });
  }
  return notes;
}

/** What the transfer quote is asked to move: the cents the button names, or the exact lamports without a price. */
export function fundAmount(note: Pick<NeedsMoneyNote, "cents" | "lamports">): { usdCents: number } | { lamports: string } {
  return note.cents !== null ? { usdCents: note.cents } : { lamports: note.lamports };
}

function Note({ note, refresh, confirmed, onConfirmed, onClose }: {
  readonly note: NeedsMoneyNote;
  readonly refresh: () => void;
  /** The transfer went through: the note stays with its quote, which says so with the amount (rt8-b). */
  readonly confirmed: boolean;
  readonly onConfirmed: () => void;
  readonly onClose: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="market-earning-off market-needs-money" role="note" data-agent={note.agentId}>
      <span className="market-muted">{confirmed
        ? confirmedNoteText(note)
        : note.text}</span>
      {open ? (
        <TransferDecision readAhead
          request={{ kind: "fund", asset: "SOL", agentId: note.agentId, amount: fundAmount(note) }}
          agentName={note.agentName}
          refresh={refresh}
          onDone={() => { onConfirmed(); refresh(); }}
        />
      ) : (
        <button type="button" className="market-button" onClick={() => setOpen(true)}>
          {note.dollars === null ? `Add it to ${note.agentName}` : `Add ${note.dollars} to ${note.agentName}`}
        </button>
      )}
      {confirmed && <button type="button" className="market-link" onClick={onClose}>Close</button>}
    </div>
  );
}

/** The notes the wallet names now, and those whose transfer was confirmed (shown until closed, rt8-b). */
export function shownNeedsNotes(live: readonly NeedsMoneyNote[], kept: readonly NeedsMoneyNote[]): NeedsMoneyNote[] {
  return [...live.filter((note) => !kept.some((done) => done.agentId === note.agentId)), ...kept];
}

/** What a note says once its transfer was confirmed. */
export function confirmedNoteText(note: Pick<NeedsMoneyNote, "dollars" | "agentName">): string {
  return `${note.dollars ?? "The money"} went to ${note.agentName}. Its service starts the job by itself.`;
}

/** One note per agent whose service cannot take jobs, under the agents on Home. */
export function ServiceNeedsMoney({ overview, refresh }: {
  readonly overview: Pick<WalletOverview, "agents">;
  readonly refresh: () => void;
}) {
  // A note whose transfer was confirmed stays until it is closed, though the wallet no longer names it.
  const [kept, setKept] = useState<readonly NeedsMoneyNote[]>([]);
  const live = needsMoneyNotes(overview);
  const notes = shownNeedsNotes(live, kept);
  if (notes.length === 0) return null;
  return <>{notes.map((note) => {
    const confirmed = kept.includes(note);
    return <Note key={note.agentId} note={note} refresh={refresh} confirmed={confirmed}
      onConfirmed={() => setKept((list) => [...list.filter((done) => done.agentId !== note.agentId), note])}
      onClose={() => setKept((list) => list.filter((done) => done.agentId !== note.agentId))} />;
  })}</>;
}

/** The least time between two reads that events ask for: a busy agent sends many. */
export const NEEDS_MONEY_EVENT_GAP_MS = 10_000;

/** The gap the server asks for (host state), never shorter than the built-in one. */
export function needsMoneyGapMs(asked: number | undefined): number {
  return typeof asked === "number" && Number.isFinite(asked) && asked * 1000 > NEEDS_MONEY_EVENT_GAP_MS ? asked * 1000 : NEEDS_MONEY_EVENT_GAP_MS;
}

/** The same note in Settings > Market. It reads when the view opens, when the window is shown or focused, on Refresh and on wallet events, never on a timer. */
export function ServiceNeedsMoneyLive() {
  const [overview, setOverview] = useState<WalletOverview | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let lastStart = Number.NEGATIVE_INFINITY;
    let gap = NEEDS_MONEY_EVENT_GAP_MS;
    let later: ReturnType<typeof setTimeout> | null = null;
    // Only a wallet that already runs is read: Settings never starts Market.
    const read = (fresh: boolean): void => {
      // A host without Market (a test page, an older preload) shows nothing.
      if (typeof window.agenc?.marketState !== "function") return;
      lastStart = Date.now();
      void window.agenc.marketState(false).then((state) => {
        if (state.status !== "ready") throw new Error("Market is not running.");
        gap = needsMoneyGapMs(state.refreshSeconds?.settingsOverview);
        return marketCall("overview", fresh ? { fresh: true } : {});
      }).then(
        (next) => { if (live) setOverview(next); },
        () => { if (live) setOverview(null); },
      );
    };
    // A wallet event reads at most once in the gap; a hidden window reads when it is shown again.
    let stale = false;
    const onEvent = (): void => {
      if (!isWindowVisible()) { stale = true; return; }
      if (later !== null) return;
      const wait = lastStart + gap - Date.now();
      if (wait <= 0) { read(false); return; }
      later = setTimeout(() => {
        later = null;
        if (!live) return;
        if (isWindowVisible()) read(false); else stale = true;
      }, wait);
    };
    const offShown = onWindowShown(() => {
      if (stale || Date.now() - lastStart >= gap) { stale = false; read(true); }
    });
    const offEvent = typeof window.agenc?.onMarketEvent === "function" ? window.agenc.onMarketEvent(onEvent) : undefined;
    read(true);
    return () => {
      live = false;
      if (later !== null) clearTimeout(later);
      offShown();
      offEvent?.();
    };
  }, [tick]);
  if (overview === null) return null;
  return <TransferOverview.Provider value={overview}>
    <ServiceNeedsMoney overview={overview} refresh={() => setTick((n) => n + 1)} />
  </TransferOverview.Provider>;
}
