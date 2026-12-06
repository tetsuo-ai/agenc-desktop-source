import { DesktopUiPreDispatchError, type RoutineOwnerRecord } from "../../shared/desktopControl.js";
import type { SessionInfo } from "../../shared/types.js";
import { hasSessionPresentation, type SessionMetaMap } from "./sessionMeta.js";

export type { RoutineOwnerRecord } from "../../shared/desktopControl.js";

/** Two keys per run (live and durable IDs); active runs may exceed this bound. */
export const ROUTINE_OWNER_LIMIT = 512;
const endedOwners = new WeakSet<RoutineOwnerRecord>();

function evictEndedOwners(owners: Map<string, RoutineOwnerRecord>): void {
  for (const owner of new Set(owners.values())) {
    if (owners.size <= ROUTINE_OWNER_LIMIT) break;
    if (!endedOwners.has(owner)) continue;
    if (owners.get(owner.liveSessionId) === owner) owners.delete(owner.liveSessionId);
    if (owners.get(owner.durableSessionId) === owner) owners.delete(owner.durableSessionId);
  }
}

function releaseOwner(owners: Map<string, RoutineOwnerRecord>, owner: RoutineOwnerRecord): void {
  if (owners.get(owner.liveSessionId) === owner) owners.delete(owner.liveSessionId);
  if (owners.get(owner.durableSessionId) === owner) owners.delete(owner.durableSessionId);
}

/** Only Core run statuses prove that a preparation's owner can be released. */
export function markRoutineOwnersEnded(
  owners: Map<string, RoutineOwnerRecord>, routineId: string,
  runs: readonly { readonly id: string; readonly status: string }[],
): void {
  const endedRuns = new Set(runs.filter(run => ["completed", "failed", "cancelled", "interrupted"].includes(run.status)).map(run => run.id));
  for (const owner of owners.values()) {
    if (owner.routineId === routineId && endedRuns.has(owner.runId)) endedOwners.add(owner);
  }
  evictEndedOwners(owners);
}

/** Recheck retained owners after a lost notification or a Core restart. */
export async function reconcileRoutineOwners(
  owners: Map<string, RoutineOwnerRecord>,
  readRuns: (input: { id: string; limit: number }) => Promise<{ runs: readonly { id: string; status: string }[] }>,
  options: { routineId?: string; signal?: AbortSignal; retryDelayMs?: number } = {},
): Promise<Set<string>> {
  const byRoutine = new Map<string, RoutineOwnerRecord[]>();
  for (const owner of new Set(owners.values())) {
    if (options.routineId && owner.routineId !== options.routineId) continue;
    const group = byRoutine.get(owner.routineId) ?? [];
    group.push(owner);
    byRoutine.set(owner.routineId, group);
  }
  const routines = [...byRoutine];
  const failed = new Set<string>();
  let next = 0;
  const current = (owner: RoutineOwnerRecord) => owners.get(owner.liveSessionId) === owner
    || owners.get(owner.durableSessionId) === owner;
  const check = async (): Promise<void> => {
    while (next < routines.length && !options.signal?.aborted) {
      const [routineId, retained] = routines[next++];
      let runs: readonly { id: string; status: string }[] | null = null;
      let missingRoutine = false;
      for (let attempt = 0; attempt < 3 && !options.signal?.aborted; attempt += 1) {
        try {
          runs = (await readRuns({ id: routineId, limit: 50 })).runs;
          break;
        } catch (error) {
          if (error instanceof Error && /no longer exists/iu.test(error.message)) {
            missingRoutine = true;
            break;
          }
          if (attempt === 2) break;
          await new Promise<void>(resolve => setTimeout(resolve, options.retryDelayMs ?? 250 * (attempt + 1)));
        }
      }
      if (options.signal?.aborted) return;
      if (missingRoutine) {
        for (const owner of retained) if (current(owner)) releaseOwner(owners, owner);
      } else if (runs) {
        const known = new Map(runs.map(run => [run.id, run]));
        markRoutineOwnersEnded(owners, routineId, runs);
        for (const owner of retained) {
          if (current(owner) && !known.has(owner.runId)) releaseOwner(owners, owner);
        }
      } else {
        failed.add(routineId);
      }
      evictEndedOwners(owners);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, routines.length) }, () => check()));
  return failed;
}

type OwnerRead = (input: { id: string; limit: number }) => Promise<{ runs: readonly { id: string; status: string }[] }>;
type QueueEntry = {
  readonly id: string;
  state: "queued" | "running";
  dirty: boolean;
  failures: number;
  dueAt: number;
  waiters: Array<() => void>;
  followUpWaiters: Array<() => void>;
};
type ReadPermit = () => void;
type PermitWaiter = { signal: AbortSignal; resolve: (permit: ReadPermit | null) => void; onAbort: () => void };
type PermitPool = { active: number; waiting: PermitWaiter[] };
const ownerReadPermits = new WeakMap<Map<string, RoutineOwnerRecord>, PermitPool>();

/** A stopped connection may still have RPCs in flight when the next one starts. */
function acquireOwnerReadPermit(owners: Map<string, RoutineOwnerRecord>, signal: AbortSignal): Promise<ReadPermit | null> {
  if (signal.aborted) return Promise.resolve(null);
  let pool = ownerReadPermits.get(owners);
  if (!pool) {
    pool = { active: 0, waiting: [] };
    ownerReadPermits.set(owners, pool);
  }
  const state = pool;
  const release = (): void => {
    state.active -= 1;
    while (state.waiting.length > 0) {
      const next = state.waiting.shift()!;
      next.signal.removeEventListener("abort", next.onAbort);
      if (next.signal.aborted) { next.resolve(null); continue; }
      state.active += 1;
      next.resolve(release);
      break;
    }
  };
  if (state.active < 4) {
    state.active += 1;
    return Promise.resolve(release);
  }
  return new Promise(resolve => {
    const waiter: PermitWaiter = { signal, resolve, onAbort: () => {
      const index = state.waiting.indexOf(waiter);
      if (index >= 0) state.waiting.splice(index, 1);
      resolve(null);
    } };
    state.waiting.push(waiter);
    signal.addEventListener("abort", waiter.onAbort, { once: true });
  });
}

/** One owner-status queue for reconnect sweeps and run notifications. */
export function createRoutineOwnerReconciler(
  owners: Map<string, RoutineOwnerRecord>, readRuns: OwnerRead,
  options: { retryDelayMs?: number; retryBackoffMs?: number } = {},
): { enqueue(routineId?: string): Promise<void>; stop(): void } {
  const entries = new Map<string, QueueEntry>();
  const controller = new AbortController();
  let active = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const hasOwner = (routineId: string): boolean =>
    [...new Set(owners.values())].some(owner => owner.routineId === routineId);
  const clearTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const settle = (waiters: Array<() => void>): void => {
    for (const resolve of waiters) resolve();
    waiters.length = 0;
  };
  const pump = (): void => {
    if (stopped) return;
    clearTimer();
    const now = Date.now();
    for (const entry of entries.values()) {
      if (active >= 4) break;
      if (entry.state !== "queued" || entry.dueAt > now) continue;
      if (!hasOwner(entry.id)) {
        settle(entry.waiters);
        settle(entry.followUpWaiters);
        entries.delete(entry.id);
        continue;
      }
      entry.state = "running";
      active += 1;
      void (async () => {
        const release = await acquireOwnerReadPermit(owners, controller.signal);
        if (!release) return;
        let failed: Set<string>;
        try {
          failed = await reconcileRoutineOwners(owners, readRuns, {
            routineId: entry.id, signal: controller.signal, retryDelayMs: options.retryDelayMs,
          });
        } catch {
          failed = new Set([entry.id]);
        } finally { release(); }
        if (stopped) return;
        settle(entry.waiters);
        const unsuccessful = failed.has(entry.id);
        entry.failures = unsuccessful ? entry.failures + 1 : 0;
        const base = Math.max(1, options.retryBackoffMs ?? 1_000);
        entry.dueAt = unsuccessful ? Date.now() + Math.min(30_000, base * 2 ** Math.min(entry.failures - 1, 10)) : 0;
        if (entry.dirty || unsuccessful) {
          entry.state = "queued";
          entry.dirty = false;
          entry.waiters = entry.followUpWaiters;
          entry.followUpWaiters = [];
        } else {
          entries.delete(entry.id);
        }
      })().finally(() => {
        active -= 1;
        pump();
      });
    }
    const nextDue = Math.min(...[...entries.values()]
      .filter(entry => entry.state === "queued" && entry.dueAt > now)
      .map(entry => entry.dueAt));
    if (Number.isFinite(nextDue)) timer = setTimeout(pump, Math.max(0, nextDue - Date.now()));
  };
  return {
    enqueue(routineId?: string): Promise<void> {
      if (stopped) return Promise.resolve();
      const ids = routineId === undefined
        ? [...new Set([...new Set(owners.values())].map(owner => owner.routineId))]
        : [routineId];
      const work = ids.map(id => new Promise<void>(resolve => {
        let entry = entries.get(id);
        if (!entry) {
          entry = { id, state: "queued", dirty: false, failures: 0, dueAt: 0, waiters: [], followUpWaiters: [] };
          entries.set(id, entry);
        }
        if (entry.state === "running") {
          entry.dirty = true;
          entry.followUpWaiters.push(resolve);
        } else {
          entry.waiters.push(resolve);
        }
      }));
      pump();
      return Promise.all(work).then(() => {});
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      controller.abort();
      clearTimer();
      for (const entry of entries.values()) {
        settle(entry.waiters);
        settle(entry.followUpWaiters);
      }
      entries.clear();
    },
  };
}

/**
 * Ownership lives in memory only. A scheduled run must not become a sidebar
 * row or saved metadata: a routine that runs every minute would add one per
 * minute. Opening a run still records its metadata the usual way.
 */
export function establishRoutineOwner(
  owner: RoutineOwnerRecord,
  callerSessionId: string,
  owners: Map<string, RoutineOwnerRecord>,
): string {
  if (owner.liveSessionId !== callerSessionId || owner.session.sessionId !== owner.durableSessionId) {
    throw new DesktopUiPreDispatchError("Routine owner identity did not match.");
  }
  for (const key of [owner.liveSessionId, owner.durableSessionId]) {
    owners.delete(key);
    owners.set(key, owner);
  }
  evictEndedOwners(owners);
  return owner.durableSessionId;
}

export function routineOwnedSessions(
  snapshotSessions: readonly SessionInfo[],
  mySessionIds: ReadonlySet<string>,
  meta: SessionMetaMap,
  routineOwners: ReadonlyMap<string, RoutineOwnerRecord>,
  callerSessionId: string,
): SessionInfo[] {
  const owner = routineOwners.get(callerSessionId);
  const canonicalId = owner?.durableSessionId ?? callerSessionId;
  const owned = snapshotSessions.filter(session => mySessionIds.has(session.sessionId) || hasSessionPresentation(meta[session.sessionId]));
  if (owner && !owned.some(session => session.sessionId === canonicalId)) owned.push(owner.session);
  if (!owned.some(session => session.sessionId === canonicalId)) throw new DesktopUiPreDispatchError("Caller is not owned by this Desktop.");
  return owned;
}
