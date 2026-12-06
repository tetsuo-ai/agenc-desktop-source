/**
 * The delegation jobs as the renderer knows them (AGENC_DESKTOP_TIMELINE=1):
 * the main process sends the whole list on every change, and this keeps the
 * last one. Each job is a node of the chat's job tree (parent ids), and
 * `jobsForTurns` puts it on the turn that started it, so the transcript draws
 * its card there.
 */

import { useSyncExternalStore } from "react";
import type { DelegationJobView } from "../../shared/delegation.js";
import type { IpcEvent } from "../../shared/types.js";

export type JobActionResult = { readonly ok: true } | { readonly ok: false; readonly message: string };

interface DelegationApi {
  delegationJobs?: () => Promise<readonly DelegationJobView[]>;
  delegationCancel?: (jobId: string) => Promise<JobActionResult>;
  delegationBringIn?: (jobId: string) => Promise<JobActionResult>;
  delegationDiscard?: (jobId: string) => Promise<JobActionResult>;
  onEvent?: (listener: (event: IpcEvent) => void) => () => void;
}

const EMPTY: readonly DelegationJobView[] = [];
let jobs: readonly DelegationJobView[] = EMPTY;
const listeners = new Set<() => void>();
let installed = false;

function api(): DelegationApi | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as { agenc?: DelegationApi }).agenc;
}

/** The jobs as last sent (for the lineage tree, which asks outside React). */
export function currentDelegationJobs(): readonly DelegationJobView[] { return jobs; }

/** Replace the list (the main process's whole list, or a test's). */
export function setDelegationJobs(next: readonly DelegationJobView[]): void {
  jobs = next;
  for (const listener of listeners) listener();
}

export function observeDelegationEvent(event: IpcEvent): void {
  if (event.kind === "delegation-jobs") setDelegationJobs(event.jobs);
}

function install(): void {
  if (installed) return;
  const bridge = api();
  if (bridge?.onEvent === undefined) return;
  installed = true;
  bridge.onEvent(observeDelegationEvent);
  void bridge.delegationJobs?.().then(list => { if (jobs === EMPTY) setDelegationJobs(list); }, () => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Every job, live. Empty with the switch off. */
export function useDelegationJobs(enabled: boolean): readonly DelegationJobView[] {
  if (enabled) install();
  const value = useSyncExternalStore(subscribe, () => jobs, () => EMPTY);
  return enabled ? value : EMPTY;
}

export const jobActions = {
  cancel: (jobId: string): Promise<JobActionResult> => api()?.delegationCancel?.(jobId) ?? Promise.resolve({ ok: false, message: "Not available here." }),
  bringIn: (jobId: string): Promise<JobActionResult> => api()?.delegationBringIn?.(jobId) ?? Promise.resolve({ ok: false, message: "Not available here." }),
  discard: (jobId: string): Promise<JobActionResult> => api()?.delegationDiscard?.(jobId) ?? Promise.resolve({ ok: false, message: "Not available here." }),
};

let opener: ((sessionId: string) => boolean) | null = null;
/** The app says how a chat is opened (the job card's Open). */
export function setJobChatOpener(open: ((sessionId: string) => boolean) | null): void { opener = open; }
export function openJobChat(sessionId: string): boolean { return opener?.(sessionId) ?? false; }

/** A turn as the job placement needs it: a key, the turn and operation ids its items carry, its tool calls. */
export interface TurnForJobs {
  readonly key: string;
  readonly ids: readonly string[];
  readonly callIds: readonly string[];
}

/**
 * Which jobs belong to which turn of this chat: by the tool call that asked
 * (Core's tool use id), else by the turn id. A job no turn holds is left out.
 */
export function jobsForTurns(all: readonly DelegationJobView[], sessionId: string, turns: readonly TurnForJobs[]): Map<string, DelegationJobView[]> {
  const out = new Map<string, DelegationJobView[]>();
  const mine = all.filter(job => job.parentSessionId === sessionId);
  if (mine.length === 0) return out;
  const byCall = new Map<string, string>();
  const byTurn = new Map<string, string>();
  for (const turn of turns) {
    for (const call of turn.callIds) byCall.set(call, turn.key);
    for (const id of turn.ids) byTurn.set(id, turn.key);
  }
  for (const job of mine) {
    const key = (job.parentCallId !== null ? byCall.get(job.parentCallId) : undefined)
      ?? (job.parentTurnId !== null ? byTurn.get(job.parentTurnId) : undefined);
    if (key === undefined) continue;
    const list = out.get(key) ?? [];
    list.push(job);
    out.set(key, list);
  }
  return out;
}
