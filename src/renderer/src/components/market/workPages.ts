import type { KeptWorkPage } from "./openJobsMemory.js";
import { marketMessage } from "../../market.js";

type WorkPage = Pick<KeptWorkPage, "jobs" | "next" | "held" | "leftOut"> & { relisted?: boolean };

/**
 * "Show more jobs" adds the next page to the jobs shown. When the wallet no
 * longer had that page's list, it answers with page 1 of a new list
 * (`relisted`), which replaces what was shown (review 0.1.17 money 8, MAJOR 1).
 */
export function nextWorkPage<P extends WorkPage>(previous: P | null, next: P, offset: number): P {
  if (offset <= 0 || !previous || next.held || next.relisted === true) return next;
  const leftOut = previous.leftOut?.filter(row => !next.jobs.some(job => job.task === row.task) &&
    !next.leftOut?.some(other => other.task === row.task));
  return { ...next, ...(leftOut?.length && { leftOut: [...leftOut, ...(next.leftOut ?? [])] }), jobs: [...previous.jobs, ...next.jobs.filter(j => !previous.jobs.some(p => p.task === j.task))] };
}

/**
 * What Open jobs says when a page shows no job: the wallet's words about one job looked up by address
 * (`eligibility`), else, while the agent is stuck, why, as Market shows it on the agent now (the room's newest check
 * for the login chosen now, said by the main process: `presentRoomStates`), else that there is none. Read each time it
 * is shown, never kept with the page (review of 0.1.24: an old line came back on a later error). 0.1.24 (a tester's PC):
 * "No eligible jobs on this page." stood alone while every check before a claim refused.
 */
export function emptyOpenJobsLine(eligibility: string, agent: { readonly earn: { readonly state?: string; readonly lastError?: string | null } }): string {
  return eligibility || (agent.earn.state === "error" ? marketMessage(agent.earn.lastError ?? "") : "") || "No eligible jobs on this page.";
}
