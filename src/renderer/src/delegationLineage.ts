/**
 * Delegation jobs as nodes of pw-lineage's tree (pw-lineage DESIGN.md
 * section 2.2): kind "job", id `job:<job id>`, parent the chat that hired it
 * (`chat:<session id>`) or, for a job a job's own chat hired, that job's node.
 * Its usage is the job's spend: tokens are not reported, the cost is marked as
 * the agent marked it. Opening a job node opens the job's own chat.
 *
 * pw-lineage owns the tree and the panel (src/renderer/src/lineage.ts on its
 * branch). This file only answers its two hooks; the types below follow that
 * contract structurally so this branch builds without it. At the merge, one
 * line wires it: `connectDelegationLineage({ registerLineageJobs, registerLineageJobOpener })`.
 */

import { descendantsOf, isEnded, rootOf, type DelegationJobView, type DelegationState } from "../../shared/delegation.js";
import { currentDelegationJobs, openJobChat } from "./delegationJobs.js";

export interface JobLineageNode {
  readonly id: string;
  readonly kind: "job";
  readonly parentId: string | null;
  readonly rootId: string;
  readonly title: string;
  readonly agent: { readonly kind: string; readonly model?: string };
  readonly state: "running" | "waiting" | "done" | "failed" | "stopped" | "idle";
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly usage: { readonly costUsd?: number; readonly mark: "reported" | "estimated" | "missing"; readonly costMark?: "reported" | "estimated" };
  readonly open: { readonly kind: "job"; readonly jobId: string };
}

export function lineageState(state: DelegationState): JobLineageNode["state"] {
  switch (state) {
    case "needs_approval": return "waiting";
    case "starting": case "working": return "running";
    case "delivered": return "done";
    case "failed": case "over_cap": return "failed";
    case "declined": case "cancelled": return "stopped";
  }
}

/** The jobs the given chats hired, and every job under those, as lineage nodes. */
export function jobLineageNodes(all: readonly DelegationJobView[], sessionIds: readonly string[]): JobLineageNode[] {
  const wanted = new Set(sessionIds);
  const picked = new Map<string, DelegationJobView>();
  for (const job of all) {
    if (!wanted.has(job.parentSessionId)) continue;
    picked.set(job.id, job);
    for (const below of descendantsOf(all, job.id)) picked.set(below.id, below);
  }
  return [...picked.values()].sort((a, b) => a.createdAt - b.createdAt).map(job => {
    const line = job.text.split("\n")[0]!.trim();
    return {
      id: `job:${job.id}`, kind: "job",
      parentId: job.parentJobId !== null ? `job:${job.parentJobId}` : `chat:${job.parentSessionId}`,
      rootId: `chat:${rootOf(all, job).parentSessionId}`,
      title: line.length > 80 ? `${line.slice(0, 79)}…` : line,
      agent: { kind: job.agent },
      state: lineageState(job.state),
      startedAt: job.createdAt,
      ...(isEnded(job.state) && job.endedAt !== null ? { endedAt: job.endedAt } : {}),
      usage: job.spend.mark === "missing" ? { mark: "missing" } : { mark: "missing", costUsd: job.spend.usd, costMark: job.spend.mark },
      open: { kind: "job", jobId: job.id },
    };
  });
}

/** Answer pw-lineage's two hooks from the live job list. */
export function connectDelegationLineage(api: {
  readonly registerLineageJobs: (provider: ((sessionIds: readonly string[]) => readonly JobLineageNode[]) | null) => void;
  readonly registerLineageJobOpener: (opener: ((jobId: string) => void) | null) => void;
}): () => void {
  api.registerLineageJobs(sessionIds => jobLineageNodes(currentDelegationJobs(), sessionIds));
  api.registerLineageJobOpener(jobId => {
    const child = currentDelegationJobs().find(job => job.id === jobId)?.childSessionId;
    if (child != null) openJobChat(child);
  });
  return () => { api.registerLineageJobs(null); api.registerLineageJobOpener(null); };
}
