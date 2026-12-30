/**
 * What this module remembers about the bot's jobs and nobody else knows: which conversation has a job, when its text was
 * handed out, that the bot wants to give it back, and which step was begun. Whether a job is ours, delivered or paid is
 * always read from the wallet service. A lost or damaged file costs nothing but these notes.
 */
import { renameSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Amount, BotPaths } from "../contract.js";
import { readWhole, writeWhole } from "../store/lines.js";
import { answerLimit, type AnswerLimit } from "./result.js";
import { deliveryDeadline } from "../../../../shared/marketJobs.js";
import { finishBy, type HeldTimes } from "./times.js";

export type Step =
  /** A claim may be on its way. */
  | "taking"
  /** Ours, to be done. */
  | "held"
  | "sending" | "returning"
  /** With the buyer. */
  | "delivered"
  /** The buyer said no and the owner may dispute it. */
  | "turned_down"
  | "ended";

/** What a job wants, as its buyer wrote it. */
export interface Brief { request: string; acceptance: readonly string[] }

export interface Row {
  job: string;
  task: string;
  /** Wallet identities. Older notes acquire these from the held claim. */
  agentId?: string;
  worker?: string;
  buyer?: string;
  claimId?: string;
  from: "open" | "service";
  /** The buyer's words. */
  title: string;
  /** What reaches the bot's wallet when it is paid, and the deposit of the claim. */
  pay: Amount | null;
  deposit: Amount | null;
  step: Step;
  /** 0 for the first delivery, then how often the buyer asked for changes. */
  round: number;
  /** The conversation that has it, "" for the first that asks, and when it last asked about it. */
  session: string;
  seenAt: number;
  takenAt: number;
  /** The network says that the claim is final. Before that nothing of the job reaches a bot. */
  final: boolean;
  /** When a bot was handed the text of this round, or was told of the turn-down. Null: no bot knows yet. */
  givenAt: number | null;
  /** Unix seconds inside, by the marketplace's clock. Right after a claim they come from its quote, until `exact`. */
  times: HeldTimes | null;
  exact: boolean;
  reviewSecs: number | null;
  deliveredAt: number | null;
  /** The bot said that it cannot do this one. */
  cannot: string | null;
  /** The buyer's checks as they stand in the job, with the line that lists agreed files. */
  acceptance: string[];
  /** The buyer's words and checks as they were read for the claim, until the wallet service has them itself (`briefOf`). */
  brief?: Brief;
  /** Initial service delivery in the signed brief, independent of the claim and any later revisions. */
  agreedBy?: number;
  /** What the buyer wants changed. */
  note: string | null;
  /** What the bot says to a turn-down, for the reviewers. */
  plea: string | null;
  /** A turn-down that is with the reviewers: when they have to decide (ms, 0 when that is not known), and the bond that is out until then. */
  dispute?: { until: number; bond: Amount | null };
  /** The person accepted the turn-down, so nothing opens this job again. */
  accepted?: true;
  /** The delivery has to name a pull request. */
  pullRequest: boolean;
  /** Requested in the submission itself. Older journals did not record this. */
  taskInText?: boolean;
  /** A length reminder follows one exact answer in one round, including after a restart. */
  answerLimit?: AnswerLimit | null;
  reminded?: { round: number; hash: string };
  /** How often sending what was handed in was tried in this round without an answer that settles it. */
  tries: number;
  /** The signed step that was begun and whose end is not known yet. */
  op: { id: string; what: "claim" | "deliver" | "give_back" } | null;
  outcome: string | null;
  endedAt: number | null;
}

/**
 * What the job of this row wants. The wallet service writes that down only when the work begins, a moment after the claim is
 * final, and until then its own view of the job is empty. Null: nobody has read it yet, and then no bot gets the job.
 */
export const briefOf = (row: Pick<Row, "brief">, view: Brief): Brief | null => view.request.trim() ? view : row.brief ?? null;

/** Keep the requirements from the same brief the bot reads. The PR description alone is a separate request. */
export function rememberBrief(row: Pick<Row, "acceptance" | "taskInText" | "answerLimit">, view: Brief): void {
  row.acceptance = [...view.acceptance];
  row.answerLimit = answerLimit(view.request, view.acceptance);
  const brief = view.request.replace(/\s+/g, " ");
  row.taskInText = /\b(?:deliver|submit) (?:a )?(?:readable )?(?:public )?text result (?:through AgenC Market )?with the PR URL, (?:the )?full (?:Market )?task address\b/i.test(brief)
    || /(?:^|[.!?] )(?:include|put) the full (?:Market )?task address in (?:the|your) (?:submission|delivery) text[.!]?(?: |$)/i.test(brief);
}

/** The order deadline and the earlier reminder to leave time to send or return the job. */
export function orderDeadline(row: Row): number {
  return row.from === "service" && row.round === 0 ? deliveryDeadline(row.agreedBy, row.times?.deadline) : 0;
}
export function finishWorkBy(row: Row, now: number): number | null {
  if (!row.times) return null;
  const deadline = orderDeadline(row);
  return finishBy(deadline ? { ...row.times, deadline } : row.times, now);
}

const KEEP_ENDED = 200;

export class Journal {
  readonly #file: string;
  #rows: Row[] = [];

  constructor(paths: Pick<BotPaths, "events">, log: (line: string) => void = () => {}) {
    this.#file = join(dirname(paths.events), "work.json");
    // A row without the buyer's checks is from an earlier version: its text is handed out once more, which reads them.
    try { this.#rows = (readWhole<{ v: 1; jobs: Row[] }>(this.#file)?.jobs ?? []).map(row => row.acceptance ? row : { ...row, acceptance: [], givenAt: null }); }
    catch (error) {
      // The wallet service knows every job that matters. The notes start again.
      log(`the notes on jobs could not be read: ${(error as Error).message}`);
      renameSync(this.#file, this.#file + ".damaged");
    }
  }

  /** Not ended, the oldest first. */
  open(): Row[] { return this.#rows.filter(row => row.step !== "ended").map(row => ({ ...row })); }
  /** The newest first. */
  ended(limit = 5): Row[] { return this.#rows.filter(row => row.step === "ended").slice(-limit).reverse(); }
  get(job: string): Row | null {
    const row = this.#rows.find(entry => entry.job === job);
    return row ? { ...row } : null;
  }
  tasks(): Set<string> { return new Set(this.#rows.map(row => row.task)); }

  put(row: Row): void {
    const at = this.#rows.findIndex(entry => entry.job === row.job);
    if (at >= 0 && JSON.stringify(this.#rows[at]) === JSON.stringify(row)) return;
    if (at >= 0) this.#rows[at] = { ...row }; else this.#rows.push({ ...row });
    this.#save();
  }
  drop(job: string): void {
    this.#rows = this.#rows.filter(row => row.job !== job);
    this.#save();
  }

  #save(): void {
    const ended = this.#rows.filter(row => row.step === "ended").slice(-KEEP_ENDED);
    this.#rows = this.#rows.filter(row => row.step !== "ended" || ended.includes(row));
    writeWhole(this.#file, JSON.stringify({ v: 1, jobs: this.#rows }) + "\n");
  }
}
