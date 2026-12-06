import { useCallback, useRef, useState } from "react";
import { resolvedEffort } from "./effort.js";
import type { SessionMetaMap } from "./sessionMeta.js";

/** Picks remain prospective until Core acknowledges their exact submission. */
export function useSessionEffort(initial: SessionMetaMap) {
  const [values, setValues] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(Object.entries(initial).map(([id, meta]) => [id, meta.reasoningEffort ?? null])));
  const current = useRef(values);
  const pending = useRef(new Map<string, number>());
  const revisions = useRef(new Map<string, number>());
  const operations = useRef(new Map<string, { id: string; revision: number; generation: number }>());
  const hydrated = useRef(new Map<string, number>());
  const hydrationTokens = useRef(new Map<string, number>());
  const [hydrationRevision, bumpHydration] = useState(0);
  const revision = useCallback((id: string) => revisions.current.get(id) ?? 0, []);
  const ready = useCallback((id: string, generation: number) => hydrated.current.get(id) === generation, []);
  const isCurrentHydration = useCallback((id: string, token: number) => hydrationTokens.current.get(id) === token, []);
  const beginHydration = useCallback((id: string) => {
    const token = (hydrationTokens.current.get(id) ?? 0) + 1;
    hydrationTokens.current.set(id, token);
    hydrated.current.delete(id);
    bumpHydration(value => value + 1);
    return token;
  }, []);
  const complete = useCallback((id: string, generation: number) => {
    hydrated.current.set(id, generation);
    bumpHydration(value => value + 1);
  }, []);
  const invalidate = beginHydration;
  const submitted = useCallback((id: string, operationId: string, generation: number) => {
    operations.current.set(operationId, { id, revision: revision(id), generation });
  }, [revision]);
  const acknowledge = useCallback((id: string, operationId: string, generation: number) => {
    const operation = operations.current.get(operationId);
    if (!operation || operation.id !== id || operation.generation !== generation) return;
    operations.current.delete(operationId);
    if (pending.current.get(id) === operation.revision) {
      pending.current.delete(id);
      // Reads started before this acknowledgement cannot restore older state.
      revisions.current.set(id, operation.revision + 1);
    }
  }, []);
  const forget = useCallback((operationId: string) => { operations.current.delete(operationId); }, []);
  const set = useCallback((id: string, value: string | null) => {
    if (current.current[id] === value) return;
    current.current = { ...current.current, [id]: value };
    setValues(current.current);
  }, []);
  const pick = useCallback((id: string, value: string | null) => {
    const next = revision(id) + 1;
    revisions.current.set(id, next);
    pending.current.set(id, next);
    set(id, value);
  }, [set, revision]);
  const restore = useCallback((id: string, value: string | undefined, readRevision = revision(id)) => {
    if (value !== undefined && readRevision === revision(id) && !pending.current.has(id)) set(id, value);
  }, [set, revision]);
  const resolve = useCallback((id: string, model: string | null, provider: string) =>
    resolvedEffort(model, current.current[id], provider), []);
  const clamp = useCallback((id: string, model: string, provider: string) => {
    const value = resolvedEffort(model, current.current[id], provider);
    if (value !== null) pick(id, value);
  }, [pick]);
  return { values, pick, restore, resolve, clamp, revision, ready, complete, invalidate, hydrationRevision, beginHydration, isCurrentHydration, submitted, acknowledge, forget };
}
