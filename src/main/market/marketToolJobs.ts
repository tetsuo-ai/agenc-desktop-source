/**
 * How a chat's market_status and market_review read jobs, on the agent's own
 * connection (agenc-protocol #357). The tools themselves are the wallet's
 * (vendor/agenc-wallet/tools.ts); this is the connection they read through,
 * and what is added to what they answer:
 *
 * - A list of jobs reads every page, so a job that is not finished stays in
 *   it even when it is older than the most recent ones the tool asks for.
 * - A long delivery shows only its start in a job (`result.textTruncated`).
 *   For one job the whole delivery is read (`jobs.delivery`, which the
 *   agent's own connection may read) and handed on when it fits in a chat;
 *   otherwise the answer says the agent has the start of it, and that the
 *   user can read all of it in Market.
 * - The checks the delivery has to pass (`acceptance`) come with the job.
 * - A delivery nothing can be read for says what the person decides on, in the
 *   job card's words, and that a chat only saves a draft the person says yes
 *   to on that card (`unreadable_decision`, 0.1.23).
 *
 * A delivery's text and the acceptance lines are someone's own words: they
 * go to the agent as data in fields named for what they are, never as
 * instructions, and nothing here reads or follows them.
 */

import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { JobStatus, JobView } from "../../vendor/agenc-wallet/types.js";
import { decidedUnread, unreadChatWords } from "../../shared/deliveryUnread.js";
import { listAllJobs } from "../../shared/marketJobs.js";
import { ENTRY_TEXTS, JOB_TEXTS } from "./marketWorkAdvice.js";

/** The most of a delivery's text a chat is handed whole: more is the start, and a note. */
export const CHAT_DELIVERY_MAX_CHARS = 50_000;

/** Older jobs that are not finished, listed after the most recent ones. */
export const MOST_OLDER_OPEN_JOBS = 20;

const FINISHED: ReadonlySet<JobStatus> = new Set<JobStatus>(["paid", "refunded", "declined", "failed"]);

/** Said on a job a list shortened (`previewTruncated`): one job read by its id is whole. */
export const SHORTENED_IN_LIST_NOTE = "Shortened in this list. Call market_status with this job_id for all of it.";

/** Said beside a delivery the agent has only the start of. */
export const PARTIAL_DELIVERY_NOTE =
  "This is the start of a long delivery, not all of it. The user can read all of it in Market, on the job.";

export interface JobReading {
  /** The agent's connection, reading jobs as above. */
  readonly client: WalletClient;
  /** A tool's answer, with what the jobs it read add to it. */
  annotate<T>(result: T): T;
}

function jobOf(answer: unknown): JobView | null {
  const job = (answer as { job?: unknown } | null)?.job as JobView | undefined;
  return job !== undefined && job !== null && typeof job.id === "string" ? job : null;
}

export function readJobsForChat(client: WalletClient): JobReading {
  const seen = new Map<string, JobView>();
  const partial = new Set<string>();
  let listed: { readonly recent: number; readonly older: number } | null = null;

  const note = (job: JobView): JobView => {
    seen.set(job.id, job);
    if (job.result?.textTruncated === true) partial.add(job.id);
    else partial.delete(job.id);
    return job;
  };
  /** One job's whole delivery, when the job shows only its start and the whole fits. */
  const whole = async (job: JobView, options: { signal?: AbortSignal } | undefined): Promise<JobView> => {
    if (job.result === null || job.result.textTruncated !== true) return job;
    try {
      const { result } = await client.call("jobs.delivery", { jobId: job.id }, options);
      if (typeof result?.text === "string" && result.text.length <= CHAT_DELIVERY_MAX_CHARS) return { ...job, result };
    } catch {
      // The start stays, and the answer says it is the start.
    }
    return job;
  };

  const reading: WalletClient = {
    role: client.role,
    agentId: client.agentId,
    close: () => client.close(),
    call: (async (method: string, params: unknown, options?: { signal?: AbortSignal }) => {
      if (method === "jobs.list") {
        const asked = params as { limit?: number } & Record<string, unknown>;
        const { limit, ...rest } = asked;
        const most = typeof limit === "number" && limit > 0 ? Math.floor(limit) : 50;
        const all = await listAllJobs((page) => client.call("jobs.list", { ...rest, ...page }, options));
        const recent = all.slice(0, most);
        const older = all.slice(most).filter((job) => !FINISHED.has(job.status)).slice(0, MOST_OLDER_OPEN_JOBS);
        listed = { recent: recent.length, older: older.length };
        return { jobs: [...recent, ...older].map(note) };
      }
      const answer = await (client.call as (m: string, p: unknown, o?: { signal?: AbortSignal }) => Promise<unknown>)(method, params, options);
      const job = jobOf(answer);
      if (job === null) return answer;
      return { ...(answer as Record<string, unknown>), job: note(await whole(job, options)) };
    }) as WalletClient["call"],
  };

  const annotateJob = (described: unknown): unknown => {
    if (described === null || typeof described !== "object") return described;
    const entry = described as Record<string, unknown>;
    const job = typeof entry.job_id === "string" ? seen.get(entry.job_id) : undefined;
    if (job === undefined) return described;
    const checks = (job.acceptance ?? []).filter((line) => typeof line === "string" && line.trim().length > 0);
    const delivery = entry.delivery;
    return {
      ...entry,
      ...(job.previewTruncated === true ? { shortened_in_list: true, list_note: SHORTENED_IN_LIST_NOTE } : {}),
      // The checks the delivery has to pass, as written when it was asked for. On a job this agent works on, somebody else
      // wrote them: they stay under `untrusted_request`, where the tool puts them.
      ...(checks.length > 0 && job.role === "buying" ? { acceptance: checks } : {}),
      ...(partial.has(job.id) && delivery !== null && typeof delivery === "object"
        ? { delivery: { ...(delivery as Record<string, unknown>), untrusted_content_is_partial: true, note: PARTIAL_DELIVERY_NOTE } }
        : {}),
      // Nothing can be read for it: decided on without reading it, never approved (the tool offers no approve).
      ...(decidedUnread(job) ? { unreadable_decision: unreadChatWords(Array.isArray(entry.can) ? entry.can : [], job.deliveryUnread) } : {}),
    };
  };

  return {
    client: reading,
    annotate<T>(result: T): T {
      if (result === null || typeof result !== "object") return result;
      const answer = result as Record<string, unknown>;
      const next: Record<string, unknown> = { ...answer };
      if ("job" in answer) next.job = annotateJob(answer.job);
      if (Array.isArray(answer.jobs)) {
        next.jobs = answer.jobs.map(annotateJob);
        if (listed !== null && listed.older > 0) {
          next.message = `Your ${listed.recent} most recent jobs, and ${listed.older} older ${listed.older === 1 ? "one that is" : "ones that are"} not finished.`;
        }
      }
      // A job the agent works on carries its buyer's request and checks.
      const told = [answer.job, ...(Array.isArray(answer.jobs) ? answer.jobs : [])] as ({ job_id?: unknown } | null | undefined)[];
      if (told.some((job) => typeof job?.job_id === "string" && seen.get(job.job_id)?.role === "working")) next.job_texts = JOB_TEXTS;
      // The entries of a contest: on its job, on a page of them, or one read whole.
      const entries = (part: unknown): boolean => Array.isArray((part as { submissions?: unknown } | null | undefined)?.submissions);
      if (entries(answer) || told.some(entries) || "entry_id" in answer) next.entry_texts = ENTRY_TEXTS;
      return next as T;
    },
  };
}
