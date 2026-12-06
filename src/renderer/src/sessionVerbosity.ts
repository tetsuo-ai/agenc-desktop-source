import { useCallback, useRef, useState } from "react";

import type { SessionVerbosity } from "../../shared/responseDetail.js";
import type { SessionMetaMap } from "./sessionMeta.js";

/**
 * Response detail per conversation. Local metadata paints the reopened
 * conversation at once; Core's reported value replaces it, except while the
 * user has picked a level Core has not confirmed yet. Only such a pick goes
 * out with the next prompt, so a stale local value never overwrites Core.
 */
export interface SessionVerbosityState {
  /** What each conversation shows. Missing means Balanced (inherited). */
  readonly values: ReadonlyMap<string, SessionVerbosity>;
  /** Core's last report per conversation. */
  readonly core: ReadonlyMap<string, SessionVerbosity>;
  /** Conversations whose shown value is a pick Core has not confirmed. */
  readonly pending: ReadonlySet<string>;
}

export function initialSessionVerbosity(meta: SessionMetaMap): SessionVerbosityState {
  const values = new Map<string, SessionVerbosity>();
  const pending = new Set<string>();
  for (const [id, entry] of Object.entries(meta)) {
    if (entry.modelVerbosity !== undefined) {
      values.set(id, entry.modelVerbosity);
      if (entry.modelVerbosityPending === true) pending.add(id);
    }
  }
  return { values, core: new Map(), pending };
}

export function shownSessionVerbosity(state: SessionVerbosityState, id: string): SessionVerbosity {
  return state.values.get(id) ?? null;
}

/** The level a prompt carries: the unconfirmed pick, or nothing. */
export function sessionVerbosityToSend(state: SessionVerbosityState, id: string): SessionVerbosity | undefined {
  return state.pending.has(id) ? shownSessionVerbosity(state, id) : undefined;
}

export function pickSessionVerbosity(
  state: SessionVerbosityState,
  id: string,
  value: SessionVerbosity,
): SessionVerbosityState {
  const confirmed = state.core.has(id) && state.core.get(id) === value;
  if (state.values.get(id) === value && state.pending.has(id) === !confirmed) return state;
  const values = new Map(state.values).set(id, value);
  const pending = new Set(state.pending);
  if (confirmed) pending.delete(id);
  else pending.add(id);
  return { ...state, values, pending };
}

export function restoreSessionVerbosity(
  state: SessionVerbosityState,
  id: string,
  reported: SessionVerbosity | undefined,
): SessionVerbosityState {
  // An older Core says nothing; that is not a report of "inherited".
  if (reported === undefined) return state;
  const knownCore = state.core.has(id) && state.core.get(id) === reported;
  if (state.pending.has(id)) {
    if (state.values.get(id) !== reported) {
      return knownCore ? state : { ...state, core: new Map(state.core).set(id, reported) };
    }
    // Core now holds the pick: it is confirmed.
    const pending = new Set(state.pending);
    pending.delete(id);
    return { ...state, core: new Map(state.core).set(id, reported), pending };
  }
  if (knownCore && state.values.get(id) === reported) return state;
  return {
    ...state,
    core: knownCore ? state.core : new Map(state.core).set(id, reported),
    values: new Map(state.values).set(id, reported),
  };
}

export function useSessionVerbosity(initial: SessionMetaMap) {
  const [state, setState] = useState(() => initialSessionVerbosity(initial));
  // Prompt submission reads the latest pick synchronously.
  const current = useRef(state);
  const commit = useCallback((next: SessionVerbosityState): void => {
    if (next === current.current) return;
    current.current = next;
    setState(next);
  }, []);
  const pick = useCallback((id: string, value: SessionVerbosity): void => {
    commit(pickSessionVerbosity(current.current, id, value));
  }, [commit]);
  const restore = useCallback((id: string, reported: SessionVerbosity | undefined): void => {
    commit(restoreSessionVerbosity(current.current, id, reported));
  }, [commit]);
  const shown = useCallback((id: string): SessionVerbosity => shownSessionVerbosity(current.current, id), []);
  const toSend = useCallback((id: string): SessionVerbosity | undefined => sessionVerbosityToSend(current.current, id), []);
  return { values: state.values, pending: state.pending, pick, restore, shown, toSend };
}
