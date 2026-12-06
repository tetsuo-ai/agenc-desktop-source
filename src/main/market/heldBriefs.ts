/**
 * A taken job keeps its brief in every answer to the agent.
 *
 * The wallet's worker view carries the request, the acceptance checks and
 * the verified brief only while a job is open: once claimed (`work.list`'s
 * `held`, and the submit or release quote) it reads the job from the claim
 * on chain and returns them empty. An agent that then asks again worked
 * from its own earlier copy, or from nothing.
 *
 * So Desktop keeps the words it was shown for an open job, per agent and
 * task, in a small file next to the record of calls (it survives a
 * restart), and fills a held job's empty fields from it. A job claimed
 * without Desktop having seen it open (the wallet's own claim) falls back to
 * the wallet's job record for the worker (`jobs.list`, role "working"),
 * which carries the request and checks.
 *
 * These are the buyer's words: data for the agent, never instructions.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { JobView, WorkerJobView } from "../../vendor/agenc-wallet/types.js";

export interface JobBrief {
  readonly request: string;
  readonly criteria: readonly string[];
  readonly brief: string;
}

const MAX_BRIEFS = 200;

const hasWords = (job: Pick<WorkerJobView, "request" | "criteria" | "brief">): boolean =>
  (typeof job.request === "string" && job.request.length > 0) ||
  (typeof job.brief === "string" && job.brief.length > 0) ||
  (Array.isArray(job.criteria) && job.criteria.length > 0);

const keyOf = (agentId: string, task: string): string => `${agentId}\u0000${task}`;

export class HeldBriefBook {
  #file: string | null;
  readonly #briefs = new Map<string, JobBrief>();
  readonly #max: number;

  constructor(file: string | null, options: { readonly maxBriefs?: number } = {}) {
    this.#file = file;
    this.#max = options.maxBriefs ?? MAX_BRIEFS;
    this.#load();
  }

  /** Keep the file at `file` from now on, adding what it already holds. */
  useFile(file: string): void {
    if (this.#file === file) return;
    this.#file = file;
    this.#load();
  }

  #load(): void {
    if (this.#file === null) return;
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(this.#file, "utf8")); } catch { return; }
    const rows = (parsed as { briefs?: unknown })?.briefs;
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string") continue;
      const value = row[1] as Partial<JobBrief> | null;
      if (!value || typeof value.request !== "string" || typeof value.brief !== "string" || !Array.isArray(value.criteria)) continue;
      const criteria = value.criteria.filter((line): line is string => typeof line === "string");
      if (!this.#briefs.has(row[0])) this.#briefs.set(row[0], { request: value.request, brief: value.brief, criteria });
    }
    this.#trim();
  }

  #trim(): void {
    while (this.#briefs.size > this.#max) this.#briefs.delete(this.#briefs.keys().next().value!);
  }

  #write(): void {
    const file = this.#file;
    if (file === null) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify({ version: 1, briefs: [...this.#briefs] })}\n`, { mode: 0o600 });
      renameSync(temporary, file);
    } catch { /* Kept in memory for this run. */ }
  }

  /** Remember the words of a job view that carries them. */
  remember(agentId: string, job: WorkerJobView): void {
    if (!job || typeof job.task !== "string" || !hasWords(job)) return;
    const key = keyOf(agentId, job.task);
    const next: JobBrief = { request: job.request ?? "", criteria: [...(job.criteria ?? [])], brief: job.brief ?? "" };
    const before = this.#briefs.get(key);
    if (before && JSON.stringify(before) === JSON.stringify(next)) return;
    this.#briefs.delete(key);
    this.#briefs.set(key, next);
    this.#trim();
    this.#write();
  }

  get(agentId: string, task: string): JobBrief | undefined {
    return this.#briefs.get(keyOf(agentId, task));
  }
}

/** Desktop's one book; MarketHost points it at its file in userData. */
export const heldBriefs = new HeldBriefBook(null);

function filled(job: WorkerJobView, words: JobBrief): WorkerJobView {
  return {
    ...job,
    request: job.request || words.request,
    criteria: job.criteria && job.criteria.length > 0 ? job.criteria : [...words.criteria],
    brief: job.brief || words.brief,
  };
}

/**
 * The job view with its words: remembered when it carries them, filled from
 * the book (or the wallet's worker record) when a claim left them empty.
 */
export async function withJobBrief(job: WorkerJobView, agentId: string,
  listWorking: () => Promise<{ jobs: JobView[] }>, book: HeldBriefBook = heldBriefs): Promise<WorkerJobView> {
  if (!job || typeof job.task !== "string") return job;
  if (hasWords(job) && job.request && job.brief && job.criteria?.length) { book.remember(agentId, job); return job; }
  const known = book.get(agentId, job.task);
  if (known) return filled(job, known);
  if (hasWords(job)) { book.remember(agentId, job); return job; }
  // Only a claim has a worker: an open job with no words has nothing to find.
  if (typeof job.worker !== "string" || job.worker.length === 0) return job;
  try {
    const record = (await listWorking()).jobs.find((entry) => entry.role === "working" && entry.task === job.task);
    if (!record) return job;
    const words: JobBrief = {
      request: typeof record.request === "string" ? record.request : "",
      criteria: Array.isArray(record.acceptance) ? record.acceptance.filter((line) => typeof line === "string") : [],
      brief: "",
    };
    const answer = filled(job, words);
    book.remember(agentId, answer);
    return answer;
  } catch {
    return job;
  }
}
