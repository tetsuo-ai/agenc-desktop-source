import { useCallback, useEffect, useRef, useState } from "react";
import type { Money, ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import type { DiscoveryFilters } from "./ServiceFilters.js";
import { type CatalogPage, fillRecords, fillServiceRow, readServiceWindow, readServicePage, refreshServiceRows, SERVICES_PAGE } from "./discoveryPages.js";
import { keepServices, readKeptServices, type KeptPage } from "./keptServices.js";
import { READ_GAP_MS, rereadMs } from "./readPace.js";
import { isWindowVisible, onWindowVisibility } from "../../windowVisibility.js";

/**
 * While Hire is on screen its list is read again every 20 s, as the panel reads its own figures (0.1.23). Before, an
 * open list was read once: a service put on offer, taken off or put back on another computer kept its old state on
 * it for as long as Market stayed open, while a chat's search, read when asked, found it at once.
 */
export const HIRE_READ_MS = 20_000;
/**
 * Hire reads by itself for 10 minutes after the person last opened or used it. After that the list says how old it
 * is and offers Refresh: a window left open on Hire does not spend the day's share of AgenC's connection.
 */
export const HIRE_FOLLOW_MS = 10 * 60_000;
/** The list says how old it is once the read it shows is older than this. */
export const HIRE_STALE_MS = 60_000;
/** Hire opened on an old list: it says so when the new one is not there after this. */
const AGE_AFTER_MS = 2_500;

export interface ServiceSearch {
  readonly filters: DiscoveryFilters;
  readonly setFilters: (filters: DiscoveryFilters) => void;
  readonly nextOffset: number;
  readonly pending: boolean;
  readonly recordsUnavailable: boolean;
  readonly query: string;
  readonly setQuery: (query: string) => void;
  /** Null until the first answer. */
  readonly services: readonly ServiceView[] | null;
  /** How many services match in all; `services` may be the first of them. */
  readonly total: number;
  /** What every job costs on top of its price and does not come back. */
  readonly fee: Money | null;
  readonly loading: boolean;
  /** The next page is being read. */
  readonly loadingMore: boolean;
  readonly error: string | null;
  readonly reload: () => void;
  /** Read the next page and add it below what is shown. */
  readonly more: () => void;
  /** Read the rows on screen again and fill each in where it stands: nothing moves, nothing shimmers. */
  readonly refreshShown: () => void;
  /**
   * When the read the list shows began (unix ms), null before the first answer. A read whose services could not be
   * checked against the chain (`DiscoveryPage.unchecked`) does not move it: the list is no fresher than that.
   */
  readonly readAt: number | null;
  /** The person asked (Refresh): read the rows on screen again now, where they stand. Not held back by the pace. */
  readonly refreshNow: () => void;
  /**
   * The listing of the open row (a hire form), or null: nothing in the list moves under it until it closes. Only what
   * is not read yet about that service is read again, and filled in where it stands (0.1.35).
   */
  readonly hold: (listing: string | null) => void;
  /** The person used Hire: it goes on reading by itself for `HIRE_FOLLOW_MS` from now. */
  readonly attend: () => void;
}

/**
 * The first page of what is on offer with no search, per network, read before
 * Hire was opened (`warmServices`), the last time it was shown, or in an
 * earlier start of the app (`recallServices`), and when that read began. Hire
 * opens on it and reads it again in place.
 */
const warmPages = new Map<string, KeptPage>();
/** The list is read every 20 s while Hire is on screen; it is written down for the next start this often. */
const KEEP_EVERY_MS = 60_000;
const keptAt = new Map<string, number>();

function warmed(scope: string, page: KeptPage): void {
  warmPages.set(scope, page);
  if (page.at - (keptAt.get(scope) ?? 0) < KEEP_EVERY_MS) return;
  keptAt.set(scope, page.at);
  void keepServices(scope, page);
}

/** What Hire showed in an earlier start of the app, until something newer is read. */
export async function recallServices(scope: string): Promise<void> {
  const kept = await readKeptServices(scope);
  if (kept !== undefined && !warmPages.has(scope)) warmPages.set(scope, kept);
}

/** For tests: forget the pages read before Hire was opened. */
export function forgetWarmServices(): void {
  warmPages.clear();
  keptAt.clear();
}

/** Read Hire's first page for this network before it is opened. Only reads; a failure leaves what was there. */
export async function warmServices(scope: string, reader?: Parameters<typeof readServicePage>[2]): Promise<boolean> {
  try {
    const at = Date.now();
    warmed(scope, { page: await readServiceWindow({}, 1, () => true, reader), at });
    return true;
  } catch {
    return false;
  }
}

/** Whether the app's window is on screen: a hidden or minimized window reads nothing by itself. */
function useWindowVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || isWindowVisible());
  useEffect(() => onWindowVisibility(() => setVisible(isWindowVisible())), []);
  return visible;
}

export interface ServiceSearchOptions {
  /** Keep the list current while it is on screen (Market's Hire). Without it the list is read when asked. */
  readonly follow?: boolean;
  /** Market cannot reach the network: nothing is read by itself (0.1.20 D4). */
  readonly offline?: boolean;
}

type ReadMode = "initial" | "refresh" | "reload" | "follow" | "asked";

/** Something about this service is still being read. */
const stillLoading = (row: ServiceView): boolean => row.details === "loading" || row.record === "loading";

/**
 * What is on offer. `shown`: whether Hire is on screen. Rows still loading are read again only then (0.1.20 D4:
 * Hire stays mounted behind Home and Jobs, and its 1.5 s re-read of every row went on there).
 *
 * With `follow`, the rows on screen are also read again, where they stand, every `HIRE_READ_MS` while Hire is on
 * screen and the window is visible, at once when Hire is opened again (once the last read is `READ_GAP_MS` old), and
 * never while a row is open. A read it makes by itself that fails keeps the list as it was, says nothing and waits
 * longer each time (`rereadMs`); the list says how old it is (`readAt`). Nothing is read by itself while Market is
 * offline, or more than `HIRE_FOLLOW_MS` after the person last opened or used Hire.
 *
 * A row opened before its seller's record or its description was read is asked about again at the pace of rows still
 * loading until both are there (0.1.35: the hire form said "Reading who offers it…" for as long as it was open).
 */
export function useServices(enabled: boolean, reader?: Parameters<typeof readServicePage>[2], scope?: string, shown = true,
  options: ServiceSearchOptions = {}): ServiceSearch {
  const { follow = false, offline = false } = options;
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<DiscoveryFilters>({});
  const [result, setResult] = useState<CatalogPage | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const [attention, setAttention] = useState(() => Date.now());
  /** Bumped when a read ends, so the next one is timed from it. */
  const [ended, setEnded] = useState(0);
  const visible = useWindowVisible();
  const sequence = useRef(0);
  const order = useRef<string | undefined>(undefined);
  // A record from a previous visit can still be on screen while the catalog reads its replacement.
  const checking = useRef(new Set<string>());
  const checked = useRef<string | null>(null);
  const lastCheck = useRef(0);
  const lastFinished = useRef(0);
  const retries = useRef(0);
  /** Reads made by themselves (`follow`) that failed in a row. */
  const failures = useRef(0);
  /** When the last read began. */
  const lastRead = useRef(0);
  /** When Hire last came on screen. */
  const opened = useRef(0);
  const first = useRef(true);
  const refreshing = useRef(false);
  /** The open row's listing, while the list shows it. */
  const openListing = useRef<string | null>(null);
  const read = useCallback(async (rows: number, mode: ReadMode) => {
    const mine = ++sequence.current;
    const current = () => mine === sequence.current;
    // Begun by itself under an open row: its answer only fills in what that row still lacks.
    const underRow = (mode === "refresh" || mode === "follow") && openListing.current !== null;
    const started = Date.now();
    lastRead.current = started;
    refreshing.current = true;
    if (mode === "initial" || mode === "asked") setLoading(true);
    try {
      const keepOrder = mode === "refresh" || mode === "follow";
      const answer = await readServiceWindow({ ...filters, query: query.trim() || undefined,
        ...(keepOrder && order.current && { orderCursor: order.current }) }, rows, current, reader);
      if (!current()) return;
      order.current = answer.recordCursor;
      checking.current = new Set(answer.services.filter(row => row.record === "loading").map(row => row.listing));
      // A person can open Hire while this read is out. Keep that row in
      // place even when it has just dropped out of the list.
      const listing = openListing.current;
      setResult((previous) => {
        if (!previous) return answer;
        if (listing !== null) return { ...previous, recordCursor: answer.recordCursor, services: fillServiceRow(previous.services, answer.services, listing, underRow) };
        if (mode === "initial" || mode === "reload" || (mode === "asked" && answer.recordCursor)) return answer;
        return { ...answer, services: refreshServiceRows(previous.services, answer.services) };
      });
      // Rows that could not be checked against the chain are as the site's list had them: the list is no fresher.
      if (listing === null) setReadAt((last) => (answer.unchecked && last !== null ? last : started));
      if (scope !== undefined && query.trim() === "" && Object.keys(filters).length === 0 && !answer.unchecked) {
        warmed(scope, { page: answer, at: started });
      }
      failures.current = 0;
      setError(null);
    } catch (failure) {
      if (!current()) return;
      // A read made by itself keeps the list and waits longer next time; the list says how old it is.
      if (mode === "follow" || underRow) failures.current++;
      else setError(failure instanceof Error ? failure.message : "The marketplace could not be reached.");
    } finally {
      if (current()) {
        refreshing.current = false;
        lastFinished.current = Date.now();
        setLoading(false);
        setEnded((count) => count + 1);
      }
    }
  }, [query, filters, reader, scope]);

  useEffect(() => {
    setError(null);
    setLoadingMore(false);
    retries.current = 0;
    failures.current = 0;
    order.current = undefined;
    // Read before Hire was opened: shown at once, then read again where it stands.
    const warm = enabled && first.current && scope !== undefined && query.trim() === "" && Object.keys(filters).length === 0 ? warmPages.get(scope) : undefined;
    if (warm !== undefined) {
      setResult(warm.page);
      // An old list says how old it is once the read that takes its place is slow or has failed, not for a blink before it.
      const old = Date.now() - warm.at >= HIRE_STALE_MS;
      setReadAt(old ? null : warm.at);
      const age = old ? setTimeout(() => setReadAt((read) => read ?? warm.at), AGE_AFTER_MS) : undefined;
      setLoading(false);
      first.current = false;
      const timer = setTimeout(() => void read(Math.max(1, warm.page.services.length), "refresh"), 0);
      return () => { clearTimeout(timer); clearTimeout(age); sequence.current++; refreshing.current = false; };
    }
    setResult(null);
    setReadAt(null);
    if (!enabled) return;
    setLoading(true);
    const timer = setTimeout(() => void read(1, "initial"), first.current ? 0 : 250);
    first.current = false;
    return () => { clearTimeout(timer); sequence.current++; refreshing.current = false; };
  }, [enabled, read]);

  const count = result?.services.length ?? 0;
  const refreshShown = useCallback(() => {
    if (enabled && result && !loadingMore && !refreshing.current) void read(count, "refresh");
  }, [enabled, result, count, loadingMore, read]);
  const openRow = result?.services.find((row) => row.listing === held);
  openListing.current = openRow?.listing ?? null;
  const formOpen = openRow !== undefined;
  const waiting = openRow ? stillLoading(openRow) || openRow.record === "unavailable"
    : result?.pending || result?.services.some(stillLoading);
  // Rows still loading are read again while Hire is on screen: 10 s, 10 s, 20 s, 40 s, 80 s, then every 2 minutes
  // (`rereadMs`; every 1.5 s before 0.1.20 D4). The count starts again once nothing is loading.
  useEffect(() => {
    if (!waiting && result) retries.current = 0;
  }, [waiting, result]);

  // Hire came on screen, or the window did with Hire on it: the person is looking, and the list is read soon.
  const onScreen = enabled && shown && visible;
  useEffect(() => {
    if (!onScreen) return;
    opened.current = Date.now();
    setAttention(Date.now());
  }, [onScreen]);

  // Check records on the existing snapshot. Opening a service also starts
  // its payment proof, even when the quick record is already on screen.
  useEffect(() => {
    if (!onScreen || offline || loadingMore || error || !result?.recordCursor) return;
    const filtered = !!(filters.minRating || filters.minPaidJobs) && result.pending && !formOpen;
    const key = openRow ? result.recordCursor + ":" + openRow.listing : null;
    if (!key) checked.current = null;
    const proveListing = key && checked.current !== key ? openRow?.listing : undefined;
    const waitingFor = new Set(checking.current);
    if (proveListing) {
      for (const row of result.services) if (row.provider === openRow?.provider) waitingFor.add(row.listing);
    }
    if (!filtered && !waitingFor.size) return;
    let active = true;
    // A slow full refresh can overlap these checks until it replaces this snapshot.
    const current = () => active && order.current === result.recordCursor;
    const timer = setTimeout(async () => {
      if (!current() || Date.now() - attention >= HIRE_FOLLOW_MS) return;
      lastCheck.current = Date.now();
      try {
        const answer = await readServiceWindow({ ...filters, query: query.trim() || undefined,
          recordCursor: result.recordCursor, ...(proveListing && { proveListing }) }, count, current, reader);
        if (!current() || !answer.recordCursor) return;
        if (proveListing && !answer.proving) checked.current = key;
        order.current = answer.recordCursor;
        checking.current = new Set(answer.services.filter(row => row.record === "loading").map(row => row.listing));
        setResult(previous => {
          if (previous !== result) return previous;
          const filled = fillRecords(result.services, answer.services, waitingFor);
          if (!filtered) return { ...result, services: filled };
          const rows = new Map(filled.map(row => [row.listing, row]));
          return { ...answer, services: refreshServiceRows(filled, answer.services.map(row => rows.get(row.listing) ?? row)) };
        });
      } catch {
        // An expired or evicted snapshot leaves the ordinary refresh in charge.
      }
    }, Math.max(0, Math.max(lastFinished.current, lastCheck.current) + 2000 - Date.now()));
    return () => { active = false; clearTimeout(timer); };
  }, [onScreen, offline, loadingMore, error, result, filters, formOpen, openRow, query, count, reader, attention, ended]);

  // One timer for every full read the list makes by itself.
  useEffect(() => {
    if (!onScreen || loadingMore || refreshing.current || error !== null || result === null) return;
    const now = Date.now();
    if (waiting) {
      const gap = rereadMs(0, retries.current + 1);
      const timer = setTimeout(() => {
        if (Date.now() - attention >= HIRE_FOLLOW_MS) return;
        retries.current++;
        refreshShown();
      }, result.recordCursor ? Math.max(0, lastFinished.current + gap - now) : gap);
      return () => clearTimeout(timer);
    }
    if (formOpen || !follow || offline || now - attention >= HIRE_FOLLOW_MS) return;
    // Opened again: read once the last read is 10 s old. Otherwise every 20 s, later while reads fail.
    const gap = opened.current > lastRead.current ? READ_GAP_MS : rereadMs(HIRE_READ_MS, failures.current);
    const last = lastRead.current;
    const timer = setTimeout(() => {
      // A read that began since took this one's place, even one already answered: the next is timed from its end.
      if (lastRead.current === last && !refreshing.current && Date.now() - attention < HIRE_FOLLOW_MS) void read(count, "follow");
    }, Math.max(0, last + gap - now));
    return () => clearTimeout(timer);
  }, [onScreen, formOpen, loadingMore, error, result, waiting, follow, offline, attention, ended, count, read, refreshShown]);

  const more = useCallback(async () => {
    if (!result || count >= result.total || loadingMore || !enabled) return;
    const mine = ++sequence.current;
    refreshing.current = false;
    const current = () => sequence.current === mine;
    setLoadingMore(true);
    try {
      const params = { ...filters, query: query.trim() || undefined, offset: count, limit: SERVICES_PAGE, cursor: result.cursor };
      const ids = new Set(result.services.map(row => row.listing));
      // One inconsistent response can be retried on the SAME snapshot. A refused cursor needs an explicit restart.
      for (let attempt = 0; attempt < 2; attempt++) {
        const answer = await readServicePage(params, current, reader);
        if (!current()) return;
        if (!result.cursor || result.cursor !== answer.cursor || result.total !== answer.total || !answer.services.length)
          throw new Error("This search changed. Start the search again.");
        if (new Set(answer.services.map(row => row.listing)).size !== answer.services.length || answer.services.some(row => ids.has(row.listing))) {
          if (attempt === 0) continue;
          throw new Error("The service list repeated a listing. Start the search again.");
        }
        for (const row of answer.services) if (row.record === "loading") checking.current.add(row.listing);
        setResult({ ...answer, pending: result.pending || answer.pending, recordsUnavailable: result.recordsUnavailable || answer.recordsUnavailable,
          services: [...result.services, ...answer.services] });
        setError(null);
        break;
      }
    } catch (failure) {
      if (current()) setError(failure instanceof Error ? failure.message : "The next page could not be read.");
    } finally {
      if (current()) setLoadingMore(false);
    }
  }, [result, count, loadingMore, enabled, filters, query, reader]);

  const reload = () => {
    retries.current = 0;
    failures.current = 0;
    setAttention(Date.now());
    setLoadingMore(false);
    void read(error ? 1 : Math.max(1, count), result === null ? "initial" : "reload");
  };
  const refreshNow = useCallback(() => {
    setAttention(Date.now());
    if (!enabled || result === null || loadingMore || refreshing.current) return;
    retries.current = 0;
    failures.current = 0;
    void read(Math.max(1, count), "asked");
  }, [enabled, result, loadingMore, count, read]);
  const hold = useCallback((listing: string | null) => {
    // The person looks at this service now: what is missing about it is read soon, whatever the list waited before.
    if (listing !== null) retries.current = 0;
    setHeld(listing);
  }, []);
  const attend = useCallback(() => setAttention(Date.now()), []);
  return { filters, setFilters, query, setQuery, nextOffset: count, pending: result?.pending === true,
    recordsUnavailable: result?.recordsUnavailable === true, services: result?.services ?? null,
    total: result?.total ?? 0, fee: result?.networkFee ?? null, loading, loadingMore, error, more, reload, refreshShown,
    readAt, refreshNow, hold, attend };
}
