import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { jobTitle } from "../../../../shared/jobTitle.js";
import { resting } from "../../market.js";
import { onWindowShown } from "../../windowVisibility.js";
import type { PurchaseCheck, SavedForm } from "./marketDraftStore.js";
import type { QuotePress } from "./panelQuote.js";
import { addPost, checkPost, editPost, keepPost, postAll, readPosts, removePost, takePosted, type PreparedPost, type SavedPosts } from "./postList.js";
import { paymentLabel } from "./parts.js";
import { costText, recordOnce, rewardText, solText, totals } from "./postListQuote.js";
import { deadlineMs } from "./localDeadline.js";
import { whenWords } from "./plainWords.js";
import "./readyToPost.css";

const LOAD_FAILED = "Market could not read the list. Reopen Market to try again.";

export function usePostList(scope: string, shown: boolean, journal: { epoch: number; beforePurchase: () => Promise<void>; checksChanged: (next: PurchaseCheck[]) => void },
  refresh: () => void, moved: (saved?: SavedForm) => void) {
  const [snapshot, setSnapshot] = useState<SavedPosts>({ rows: [] });
  const [ready, setReady] = useState(false);
  const [formVersion, setFormVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [posting, setPosting] = useState<string>();
  // How many requests left the list for Jobs since Hire was opened. A line says so until it is closed.
  const [taken, setTaken] = useState(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const name = "market.posts:" + scope;
  const running = useRef(false);
  const generation = useRef(0);
  useLayoutEffect(() => () => { generation.current++; }, [scope, shown]);

  useEffect(() => {
    let live = true;
    const read = (changed = false) => {
      if (running.current) return;
      void readPosts(scope).then(posts => {
        if (!live || running.current) return;
        setSnapshot(posts);
        setReady(true);
        setMessage(old => changed || old === LOAD_FAILED ? "" : old);
      }, () => {
        if (live && !running.current) { setReady(false); setMessage(LOAD_FAILED); }
      });
    };
    read();
    const off = onWindowShown(read);
    try {
      if (window.BroadcastChannel) {
        channel.current = new BroadcastChannel(name);
        channel.current.onmessage = () => read(true);
      }
    } catch { /* The database checks the displayed list on every press. */ }
    return () => { live = false; off(); channel.current?.close(); channel.current = null; };
  }, [scope, shown, name, journal.epoch]);

  const publish = (next: SavedPosts, id?: string) => {
    setSnapshot(next);
    setPosting(id);
    try {
      if (window.BroadcastChannel) {
        const changes = channel.current ?? new BroadcastChannel(name);
        changes.postMessage(null);
        if (!channel.current) changes.close();
      }
    } catch { /* A closed view can miss a notification. */ }
  };
  const clear = async () => {
    try {
      const { list, posted } = await takePosted(scope);
      if (!posted) return;
      publish(list);
      setTaken(count => count + posted);
    } catch { /* Another window posts, or nothing could be saved. The rows are hidden, and go the next time. */ }
  };
  useEffect(() => {
    if (!shown) return;
    setTaken(0);
    if (!running.current) void clear();
  }, [scope, shown]);
  // `posts`: this may have posted something. Otherwise nothing is waited for after the work: the next request's form has just
  // opened, and its text can take the focus only when the list is no longer busy.
  const run = async (work: (current: () => boolean) => Promise<string>, status = "", posts = false) => {
    if (!shown || resting() || !ready || running.current) return;
    const active = generation.current;
    const current = () => active === generation.current && !resting();
    running.current = true;
    setBusy(true);
    setMessage(status);
    try {
      await journal.beforePurchase();
      setMessage(current() ? await work(current) : "");
      // Left meanwhile? Then the line waits for the next time Hire is opened, and so do the rows.
      if (posts && current()) await clear();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Check the list again.");
      try { setSnapshot(await readPosts(scope)); }
      catch { /* Keep the last view. Each retry checks the stored revision. */ }
    } finally {
      running.current = false;
      setPosting(undefined);
      setBusy(false);
    }
  };
  const move = async (move: ReturnType<typeof addPost>, note: string) => {
    const { list, draft } = await move;
    publish(list);
    moved(draft);
    setFormVersion(version => version + 1);
    return note;
  };
  return {
    ...snapshot, ready, busy, formVersion, message, posting,
    posted: taken + snapshot.rows.filter(row => row.posted).length,
    closePosted: () => setTaken(0),
    add: (revision: string | undefined, press: QuotePress) =>
      run(() => move(addPost(scope, snapshot, revision, press), "Request added.")),
    edit: (index: number) => run(() => move(editPost(scope, snapshot, index), "Request moved to the form.")),
    remove: (index: number) => run(async () => {
      publish((await removePost(scope, snapshot, index)).list);
      return "Request removed from the list.";
    }),
    keep: () => run(async () => {
      const { list, checks } = await keepPost(scope, snapshot);
      publish(list);
      journal.checksChanged(checks);
      return "Kept for checking. Only other requests can be posted.";
    }),
    check: () => run(async () => {
      const { list: updated, approved } = await checkPost(scope, snapshot);
      publish(updated);
      refresh();
      return approved ? updated.rows.find(row => row.revision === snapshot.pending?.revision)?.problem ?? "" : "The request was not approved.";
    }, "Checking the result.", true),
    post: () => run(async current => {
      try { return await postAll(scope, snapshot, current, publish, setMessage); }
      finally { refresh(); }
    }, "Checking prices and balance.", true),
  };
}

export type PostList = ReturnType<typeof usePostList>;

/** What is posted is in Jobs. It says so in a line until the person closes it or opens Hire again. */
export function PostedLine({ list, onJobs }: { list: PostList; onJobs?: () => void }) {
  if (list.posted === 0) return null;
  return <p className="market-muted market-hire-over" role="status">
    <span>{list.posted === 1 ? "1 request is posted." : `${list.posted} requests are posted.`}</span>
    {onJobs && <> <button type="button" className="market-link" onClick={onJobs}>See Jobs</button></>}
    {!list.busy && <> <button type="button" className="market-link" onClick={list.closePosted}>Close</button></>}
  </p>;
}

/** Full first line, trimmed and case-insensitive, before the display title is shortened. Blank titles are ignored. */
export function repeatedRequestTitleKey(request: string): string | null {
  const firstLine = request.split(/\r\n|\n|\r/, 1)[0] ?? "";
  const title = firstLine.trim();
  return title ? title.toLowerCase() : null;
}

/** Revisions of waiting requests whose full first line matches another waiting request. */
export function repeatedWaitingTitleRevisions(
  rows: readonly PreparedPost[],
  pendingRevision?: string,
): Set<string> {
  const counts = new Map<string, number>();
  const keys = new Map<string, string>();
  for (const row of rows) {
    if (row.posted || row.revision === pendingRevision) continue;
    const key = repeatedRequestTitleKey(row.fields.request);
    if (!key) continue;
    keys.set(row.revision, key);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const flagged = new Set<string>();
  for (const [revision, key] of keys) {
    if ((counts.get(key) ?? 0) > 1) flagged.add(revision);
  }
  return flagged;
}

function rowStatus(row: PreparedPost, held: boolean, posting?: string) {
  if (held) return posting === row.revision ? "Posting" : "Posting not confirmed.";
  return row.problem ? "Not posted. " + row.problem : "Waiting";
}

export function ReadyToPost({ list, disabled, connectionPaused, canEdit }: {
  list: PostList; disabled: boolean; connectionPaused: boolean; canEdit: boolean;
}) {
  const { rows, pending, posting, message } = list;
  const waiting = rows.filter(row => !row.posted && row.revision !== pending?.revision);
  const repeated = repeatedWaitingTitleRevisions(rows, pending?.revision);
  const count = waiting.length;
  const total = totals(waiting), record = recordOnce(waiting);
  const locked = disabled || list.busy || !list.ready;
  const blocked = locked || connectionPaused;
  const amount = total.usdCents === undefined ? null : costText(total);
  const payment = amount === null ? null : paymentLabel(`Post all ${count} for ${amount} from your main balance`, total.usdc ? null : solText(total.sol));
  const position = rows.findIndex(row => row.revision === posting);
  const active = rows[position];
  const note = active ? "Posting " + (position + 1) + " of " + rows.length + ". " + jobTitle(active.fields.request) : message;
  if (rows.every(row => row.posted) && !pending) return <p role="status" hidden={!note}>{note}</p>;
  return <section className="market-post-list" aria-label="Ready to post">
    <h3>Ready to post</h3>
    <ol>
      {rows.map((row, index) => {
        if (row.posted) return null;
        const f = row.fields;
        const held = pending?.revision === row.revision;
        const title = jobTitle(f.request.trim().split("\n")[0]);
        const label = title + ", request " + (index + 1);
        const time = f.date ? "by " + whenWords(deadlineMs(f.date)) : f.days + (f.days === "1" ? " day" : " days");
        return <li key={row.revision}>
          <div className="market-service-main">
            <strong>{title}</strong>
            {!held && repeated.has(row.revision) && <span className="market-warn" role="note">Repeated title</span>}
            <span>Reward {rewardText(row.cost, f.reward!)} · {time}</span>
            <span className="market-muted" data-market-exact-amount={f.usdc ? "" : undefined}>Total {costText(row.cost) ?? "unavailable"}</span>
            <details className="market-details">
              <summary aria-label={"Details for " + label}>Details</summary>
              <p>{f.request.trim()}</p>
              {f.criteria.trim() && <p>Checks · {f.criteria.trim()}</p>}
              {f.fileNames?.trim() && <p>Required files · {f.fileNames.trim()}</p>}
              <p>Time to review · {f.reviewText} {f.reviewUnit === "3600" ? "hour" : "day"}{Number(f.reviewText) !== 1 && "s"}</p>
              <p>Minimum reputation · {f.reputation}</p>
              <p>Abilities code · {f.mask}</p>
              {!f.usdc && <p>Reward {solText(row.cost.reward)}. Total {solText(row.cost.sol)}.</p>}
              <p>{solText(row.cost.back)} comes back later.</p>
            </details>
            <span className={row.problem || held && !active ? "market-warn" : "market-muted"}>
              {rowStatus(row, held, posting)}
            </span>
          </div>
          <div className="market-actions">
            <button type="button" className="market-button" aria-label={"Edit " + label} disabled={blocked || held || !canEdit}
              onClick={() => void list.edit(index)}>Edit</button>
            <button type="button" className="market-button" aria-label={"Remove " + label} disabled={blocked || held}
              onClick={() => void list.remove(index)}>Remove</button>
          </div>
        </li>;
      })}
    </ol>
    {count > 0 && (amount ? <>
      <p data-market-exact-amount={total.usdc ? "" : undefined}>{count} {count === 1 ? "request" : "requests"}, {costText(total, " and ")} in total.
        {total.usdc > 0n && ` ${solText(total.back)} of it comes back later.`}</p>
      {!total.usdc && <details className="market-details">
        <summary>Details</summary>
        <p>{solText(total.sol)} in total. {solText(total.back)} of it comes back later.</p>
      </details>}
      {record > 0n && <p className="market-muted">{count === 1 ? `The total includes ${solText(record)} for your marketplace record. You pay it the first time only.`
        : `Each total includes ${solText(record)} for your marketplace record. Only the first request pays it.`}</p>}
    </> : <p className="market-muted">Edit each request without a total to get a new price.</p>)}
    <p role="status" aria-live="polite" aria-atomic="true">{note}</p>
    {!canEdit && count > 0 && <p className="market-muted">Add or cancel the open request before editing another.</p>}
    {pending && !active && <>
      <p className="market-warn">Posting not confirmed. Check Jobs before repeating it. Check later keeps it separate from new purchases.</p>
      <button type="button" className="market-button" disabled={blocked} onClick={() => void list.check()}>Check result</button>
      <button type="button" className="market-button" disabled={locked} onClick={() => void list.keep()}>Check later</button>
    </>}
    {count > 0 && !pending &&
      <button type="button" className="market-button market-button-primary market-purchase-decision" disabled={blocked || !payment}
        key={JSON.stringify(rows)} onKeyDown={event => { if (event.repeat) event.preventDefault(); }}
        onClick={event => { if (payment && !(event.detail > 1)) void list.post(); }}
        {...(payment ?? { children: "Cost unavailable" })} />}
  </section>;
}
