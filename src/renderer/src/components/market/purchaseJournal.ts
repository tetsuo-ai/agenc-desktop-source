import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MethodResult } from "../../../../vendor/agenc-wallet/protocol.js";
import { MarketError, marketCall } from "../../market.js";
import { approvalResult } from "./chatCardRecords.js";
import { editBook, type PublicFields, type PurchaseBook, type PurchaseCheck, type SavedForm } from "./marketDraftStore.js";
import type { QuotePress } from "./panelQuote.js";

export const POSTING_LIST = "You can hire once Market finishes posting your list.";
// Only this window knows when its own list is still in progress. A saved ID alone means check first.
const posting = new Set<string>();

export async function whilePosting<T>(scope: string, post: () => Promise<T>): Promise<T> {
  posting.add(scope);
  try { return await post(); }
  finally { posting.delete(scope); }
}

const MONTH = 30 * 86_400_000;
const STALE = "This form changed in another window. Copy your unsaved text before reopening it.";
const SAVE_FAILED = "Market could not save this form. Check your jobs before trying again.";

function valid(slot: string, saved: SavedForm) {
  const text = (value: unknown, limit: number) => typeof value === "string" && value.length <= limit;
  if (typeof saved?.revision !== "string" || !saved.revision || !Number.isFinite(saved.at) || Date.now() - saved.at >= MONTH) return false;
  const f = saved.fields;
  if (!f || !text(f.request, slot === "post" ? 4000 : 2000) || !text(f.criteria, 8000) ||
      !text(f.date, 40) || !text(f.reviewText, 64) || !["3600", "86400"].includes(f.reviewUnit)) return false;
  const common = ["request", "criteria", "date", "reviewText", "reviewUnit"];
  if (slot === "post") return text(f.reward, 64) && typeof f.usdc === "boolean" &&
    ["1", "3", "7", "14", "30"].includes(f.days ?? "") && ["1", "2", "3", "4"].includes(f.slots ?? "") &&
    (!f.usdc || f.slots === "1") && text(f.reputation, 64) && text(f.mask, 20) && text(f.fileNames, 4000) &&
    Object.keys(f).every(key => [...common, "reward", "usdc", "days", "slots", "reputation", "mask", "fileNames"].includes(key));
  return slot.startsWith("hire:") && text(f.agentId, 256) && Object.keys(f).every(key => [...common, "agentId"].includes(key));
}

export { valid as validSavedForm };

/** A refresh expires the first quote. Its outcome still carries the current job. */
export function postedAfterRefresh({ status, approval, job }: MethodResult<"approvals.outcome">) {
  return status === "expired" && !!approval?.jobId && approval.jobId === job.id &&
    job.role === "buying" && job.publicationVerified === true &&
    !["declined", "needs_approval"].includes(job.status);
}

/** Older wallets can keep an actionable approval after refusing a purchase.
 * A refresh expires the old ID while leaving that same job awaiting a decision. */
async function savedPurchase(jobId: string | undefined) {
  if (!jobId) return;
  // Only an explicit NOT_FOUND releases the form. A failed or incomplete read keeps it reserved.
  try { return (await marketCall("jobs.get", { jobId })).job.status ?? undefined; }
  catch (error) { return error instanceof MarketError && error.code === "NOT_FOUND" ? null : undefined; }
}

export async function hasSavedPurchase(jobId: string | undefined) {
  return (await savedPurchase(jobId)) !== null;
}

/**
 * What became of a purchase, read again from the wallet. It asks and never decides. An answer that does not fit what was
 * bought is no answer, and neither is an ended quote whose job still waits for a yes.
 */
export async function purchaseOutcome(id: string, jobId?: string): Promise<MethodResult<"approvals.outcome">> {
  const value = await marketCall("approvals.outcome", { approvalId: id });
  const q = value.approval, ended = value.status === "expired" || value.status === "declined";
  if (((value.status === "pending" || q) && q?.id !== id) || (jobId && value.job?.id !== jobId) || (q?.jobId && value.job?.id !== q.jobId) ||
      (ended && !postedAfterRefresh(value) && !["declined", "needs_approval"].includes(value.job?.status)))
    throw new Error("The quote does not match your previous purchase.");
  if (ended && value.job.status === "needs_approval" && await hasSavedPurchase(value.job.id))
    throw new Error("This job still needs approval. Check Notifications.");
  return value;
}

/** The pending ID is never timed out. Until recovery finishes, no window can use its form. */
export function purchaseJournal(scope: string) {
  const legacy = "market.purchase.v1:" + scope;
  const update = (change: (book: PurchaseBook) => void) => editBook(scope, book => {
    const old = globalThis.localStorage?.getItem(legacy);
    if (!book.pending && old && !book.checks?.some(check => check.id === old)) book.pending = { id: old, slot: "" };
    for (const [slot, form] of Object.entries(book.drafts)) {
      if (!form || !valid(slot, form)) delete book.drafts[slot];
    }
    for (const check of book.checks ?? []) {
      if (check.draft && !valid(check.slot, check.draft)) delete check.draft;
    }
    change(book);
  });
  const removeLegacy = (id: string) => {
    if (globalThis.localStorage?.getItem(legacy) === id) globalThis.localStorage.removeItem(legacy);
  };
  // Only after a returned network failure may a fresh press answer the same
  // panel quote. A crash or a still-running call leaves no retry revision.
  const allowRetry = (id: string, jobId: string) => update(book => {
    if (book.pending?.id === id) book.pending.retry = { jobId, revision: crypto.randomUUID() };
  });
  const moneyRefusal = async (id: string, jobId: string | undefined, reason: string) => {
    const status = await savedPurchase(jobId);
    if (status === "needs_approval") await update(book => {
      if (book.pending?.id === id) book.pending.refusal = reason;
    });
    return status;
  };
  const clear = async (id: string, unfunded = false) => {
    const book = await update(book => {
      if (book.pending?.id !== id) return;
      if (!unfunded) delete book.drafts[book.pending.slot];
      book.pending = null;
    });
    removeLegacy(id);
    return book;
  };
  return {
    read: () => update(() => {}),
    // A missing answer never makes the original form spendable again.
    async keep(id: string) {
      const saved = await update(book => {
        if (book.pending?.id !== id) throw new Error(STALE);
        const { slot, refusal } = book.pending;
        (book.checks ??= []).push({ id, slot, at: Date.now(), ...(refusal && { refusal }), draft: book.drafts[slot] });
        delete book.drafts[slot];
        book.pending = null;
      });
      removeLegacy(id);
      return saved;
    },
    finishCheck(id: string) {
      return update(book => {
        if (book.checks) book.checks = book.checks.filter(check => check.id !== id);
      });
    },
    outcome: (id: string) => marketCall("approvals.outcome", { approvalId: id }),
    async answer(id: string, revision: string, displayed: string, approve: boolean, current: () => boolean) {
      const result = await marketCall("approvals.outcome", { approvalId: id });
      if (result.status !== "pending") return;
      const q = result.approval;
      if (!q || q.id !== id || q.jobId !== result.job.id || result.job.status !== "needs_approval" ||
          JSON.stringify(q) !== displayed) throw new Error("The quote changed. Check the result again.");
      // Claim this particular retry inside the same transaction across all windows.
      await update(book => {
        const pending = book.pending;
        if (pending?.id !== id || !pending.retry || pending.retry.revision !== revision || pending.retry.jobId !== q.jobId)
          throw new Error("Another window answered this quote. Check the result again.");
        delete pending.retry;
      });
      try {
        if (!current()) throw new Error("Check the quote again before answering.");
        if (approve && (!(q.expiresAt > Date.now()) || !q.terms || q.terms.deadline * 1000 <= Date.now()))
          throw new Error("The quote expired. Decline it and get a new price.");
        const { job } = await marketCall("approvals.decide", { approvalId: id, approve });
        if (job.id !== q.jobId || job.status === "needs_approval") throw new Error("Check the result again.");
        return job;
      } catch (error) {
        const waiting = error instanceof MarketError && error.code === "NOT_ENOUGH_MONEY" &&
          await moneyRefusal(id, q.jobId, error.message) === "needs_approval";
        if (!waiting) await allowRetry(id, q.jobId);
        throw error;
      }
    },
    save(slot: string, previous: string | undefined, next?: SavedForm) {
      return update(book => {
        if (book.pending?.slot === slot || book.drafts[slot]?.revision !== previous) throw new Error(STALE);
        if (!next) delete book.drafts[slot];
        else {
          if (!valid(slot, next)) throw new Error(SAVE_FAILED);
          book.drafts[slot] = next;
        }
      });
    },
    async confirm(id: string, slot: string, revision: string | undefined, held?: () => void, current?: () => boolean, jobId?: string) {
      await update(book => {
        if (book.posts?.pending && posting.has(scope)) throw new Error(POSTING_LIST);
        if (book.pending || book.posts?.pending || book.checks?.some(check => check.id === id || (jobId && check.jobId === jobId))) throw new Error("Check the previous purchase first.");
        if (!id || !revision || book.drafts[slot]?.revision !== revision) throw new Error(STALE);
        book.pending = { id, slot };
      });
      // No request has left yet. Keep the public fields, release only our own reservation.
      if (current && !current()) {
        await clear(id, true);
        throw new Error("The quote changed or expired. Review the new price before trying again.");
      }
      held?.();
      let job;
      try {
        job = (await marketCall("approvals.decide", { approvalId: id, approve: true })).job;
        if (jobId && job.id !== jobId) throw new Error("The job does not match your purchase. Check the result again.");
      } catch (error) {
        if (jobId && error instanceof MarketError && error.code === "NETWORK") await allowRetry(id, jobId);
        // Only these definite refusals leave the same form available for another try.
        if (error instanceof MarketError && (["NOT_AVAILABLE", "PRICE_CHANGED"].includes(error.code) ||
            (error.code === "NOT_ENOUGH_MONEY" && await moneyRefusal(id, jobId, error.message) === null))) {
          await clear(id, true);
        }
        throw error;
      }
      // An unfunded reply still needs an outcome check before releasing the draft.
      if (!approvalResult(job)) throw new Error("This purchase was declined. Check the result again.");
      await clear(id);
      return job;
    },
    clear,
  };
}

export interface FormSlot {
  saved?: SavedForm;
  save: (previous: string | undefined, next?: SavedForm) => Promise<boolean>;
}

/** Save at the edit's commit, never from a later timer or an unmount cleanup. */
export function useKeptFields(slot: FormSlot | undefined, fields: PublicFields) {
  const revision = useRef(slot?.saved?.revision);
  const serialized = JSON.stringify(fields);
  const last = useRef(!slot?.saved && fields.request ? "" : serialized);
  useLayoutEffect(() => {
    if (!slot || last.current === serialized) return;
    last.current = serialized;
    const next = { revision: crypto.randomUUID(), at: Date.now(), fields };
    slot.save(revision.current, next);
    revision.current = next.revision;
  }, [slot, serialized]);
  return revision;
}

export function usePurchaseJournal(scope: string | null) {
  const journal = useMemo(() => scope === null ? null : purchaseJournal(scope), [scope]);
  // An edit should not redraw the whole service list. These are the initial
  // values for the next mount. The mounted form owns its fields and revision.
  const drafts = useRef<PurchaseBook["drafts"]>({});
  // Keep the last durable revision separate from the edits still on screen.
  // A failed write must not become the next edit's comparison point.
  const failed = useRef(new Map<string, { revision: string | undefined; message: string }>());
  const writes = useRef(Promise.resolve());
  const [checks, setChecks] = useState<PurchaseCheck[]>([]);
  const [pending, setPending] = useState<PurchaseBook["pending"]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const channelName = "market.purchase:" + scope;
  const beforePurchase = async () => {
    await writes.current;
    if (error || failed.current.size) throw new Error(error || SAVE_FAILED);
  };

  const install = (book: PurchaseBook) => {
    for (const slot of failed.current.keys()) book.drafts[slot] = drafts.current[slot];
    drafts.current = book.drafts;
    setChecks(book.checks ?? []);
    setPending(book.pending);
    setError(failed.current.values().next().value?.message ?? "");
  };
  const reload = async (reset = true) => {
    if (!journal) return;
    try {
      await writes.current;
      install(await journal.read());
      if (reset) setEpoch(value => value + 1);
    } catch { setError("Market could not read saved forms or purchases. Check storage and close other Market windows."); }
  };
  useEffect(() => {
    if (!journal) return;
    void reload();
    if (!window.BroadcastChannel) return;
    let changes: BroadcastChannel;
    try { changes = channel.current = new BroadcastChannel(channelName); }
    catch { return; }
    changes.onmessage = () => void reload();
    return () => { changes.close(); channel.current = null; };
  }, [journal, channelName]);
  if (!journal) return null;

  // Notifications only update the view. Even if a window missed one, every
  // edit and every press must still pass the transaction's revision check.
  const notify = () => {
    if (!window.BroadcastChannel) return;
    // The press may have outlived its own Market screen.
    try {
      const changes = channel.current ?? new BroadcastChannel(channelName);
      changes.postMessage(null);
      if (!channel.current) changes.close();
    } catch { /* An unavailable channel cannot change a purchase outcome. */ }
  };
  return {
    pending: pending?.id, checks,
    async keep(id: string) {
      install(await journal.keep(id));
      notify();
    },
    async finishCheck(id: string) {
      setChecks((await journal.finishCheck(id)).checks ?? []);
      notify();
    },
    checksChanged(next: PurchaseCheck[]) {
      setChecks(next);
      notify();
    },
    ready: pending !== undefined || !!error,
    retry: pending === undefined ? () => void reload() : undefined,
    hasPost: !!drafts.current.post,
    beforePurchase,
    postMoved(saved?: SavedForm) {
      drafts.current.post = saved;
      notify();
    },
    busy: busy || !!error, epoch, error,
    form(slot: string): FormSlot {
      return {
        saved: drafts.current[slot],
        save(previous, next) {
          if (next) drafts.current[slot] = next;
          const saved = writes.current.then(async () => {
            const retry = failed.current.get(slot);
            const base = retry ? retry.revision : previous;
            try {
              const book = await journal.save(slot, base, next);
              if (pending === undefined) setPending(book.pending);
              failed.current.delete(slot);
              setError(failed.current.values().next().value?.message ?? "");
              if (!next) {
                delete drafts.current[slot];
                notify();
              }
              return true;
            } catch (failure) {
              const message = failure instanceof Error && failure.message === STALE ? STALE : SAVE_FAILED;
              // Cancel can discard this window's conflicting edit without touching the newer one.
              if (!next && message === STALE) {
                try {
                  const current = await journal.read();
                  failed.current.delete(slot);
                  install(current);
                  return true;
                } catch { /* Leave the unsaved fields on screen. */ }
              }
              failed.current.set(slot, { revision: base, message });
              setError(message);
              return false;
            }
          });
          writes.current = saved.then(() => {});
          return saved;
        },
      };
    },
    async confirm(press: QuotePress, slot: string, revision: string | undefined, check?: () => Promise<void>) {
      setBusy(true);
      try {
        await beforePurchase();
        await check?.();
        const job = await journal.confirm(press.quote.id, slot, revision, notify, press.current, press.quote.jobId);
        delete drafts.current[slot];
        return job;
      } catch (failure) {
        // Leave the form mounted on a definite refusal so its reason is visible.
        await reload(failure instanceof Error && failure.message === STALE);
        throw failure;
      } finally {
        setBusy(false);
        notify();
      }
    },
    async clear(id: string, unfunded?: boolean) {
      install(await journal.clear(id, unfunded));
      notify();
    },
  };
}
