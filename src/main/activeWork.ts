/**
 * Work in flight that closing or restarting the app would cut off. One rule
 * for every gate that asks, so they cannot drift apart: installing an update
 * ("Restart and install", "Relaunch to update") and a window close the agent
 * schedules through desktop control. Each gate only words the answer.
 *
 * Core reports an agent as "running" for as long as it is loaded, including
 * the agent of every open session that is simply waiting for its next prompt.
 * Counting every running agent as work therefore blocked both gates as soon
 * as any session had been opened in this run. The turns of this app's own
 * sessions are in activeTurns while they run, and their questions are in the
 * pending permission and elicitation lists, so an agent that answers for one
 * of those top-level sessions and has none of them is idle. Every other
 * running agent (spawned children, agents of other clients, anything this app
 * cannot see into) still counts as work.
 */
import type { StateSnapshot } from "../shared/types.js";

const SETTLED_AGENT_STATUSES = new Set(["idle", "completed", "error", "stopped", "cancelled", "terminated"]);

export type WorkSnapshot = Pick<StateSnapshot, "status" | "activeTurns" | "agents" | "sessions" | "pendingPermissions" | "pendingElicitations">;

export interface WorkElsewhere {
  /** Operations holding the update work gate (reconnects, reloads, terminal work). */
  readonly pendingOperations: number;
  readonly goalRuns: boolean;
  readonly openTerminals: boolean;
}

/** Why the app should not close or restart now; each gate words it. */
export type WorkBlocker = "disconnected" | "active-work" | "open-terminals";

/** Agents of this app's own top-level sessions that have nothing in flight. */
function idleSessionAgents(state: WorkSnapshot): ReadonlySet<string> {
  const busy = new Set<string>([
    ...state.activeTurns.map(turn => turn.sessionId),
    ...state.pendingPermissions.map(pending => pending.sessionId),
    ...state.pendingElicitations.map(pending => pending.sessionId),
  ]);
  const idle = new Set<string>();
  for (const session of state.sessions) {
    // A spawned child works on its own, outside this app's turns; a routine
    // run in progress reports its session as active.
    if (session.parentThreadId !== undefined || session.status === "active" || session.status === "running") continue;
    if (busy.has(session.sessionId)) continue;
    idle.add(session.agentId ?? session.sessionId);
  }
  return idle;
}

/** Whether Core or this app has work in flight that a close or restart would interrupt. */
export function hasWorkInFlight(state: WorkSnapshot, extra: Pick<WorkElsewhere, "pendingOperations" | "goalRuns">): boolean {
  if (extra.pendingOperations > 0 || extra.goalRuns || state.activeTurns.length > 0 ||
    state.pendingPermissions.length > 0 || state.pendingElicitations.length > 0) return true;
  const idle = idleSessionAgents(state);
  return state.agents.some(agent => !SETTLED_AGENT_STATUSES.has(agent.status) &&
    !(agent.status === "running" && idle.has(agent.agentId)));
}

/** The first thing that has to finish before the app closes or restarts, or null. */
export function workBlocker(state: WorkSnapshot, extra: WorkElsewhere): WorkBlocker | null {
  if (state.status !== "connected") return "disconnected";
  if (hasWorkInFlight(state, extra)) return "active-work";
  if (extra.openTerminals) return "open-terminals";
  return null;
}

/** What Settings and the sidebar card say when an install has to wait. */
export const UPDATE_BLOCKED: Readonly<Record<WorkBlocker, string>> = {
  disconnected: "Reconnect Core before installing so active work can be checked.",
  "active-work": "Finish or stop active tasks before restarting to install the update.",
  "open-terminals": "Close terminal tabs before restarting so their processes are not interrupted.",
};

/** What a scheduled close reports it is waiting for, to the agent that asked. */
export const DESKTOP_CONTROL_WAITS_FOR: Readonly<Record<WorkBlocker, string>> = {
  disconnected: "Core connection required to verify active work",
  "active-work": "active tasks",
  "open-terminals": "open terminal tabs",
};
