/**
 * Every job the wallet lists, page by page (agenc-protocol #357): `before`
 * names the last job of the page before, and a short page is the last.
 */
import { describe, expect, it } from "vitest";
import { JOBS_PAGE, listAllJobs, type JobsPage } from "./marketJobs.js";

const jobs = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `job_${String(count - index).padStart(3, "0")}` }));

/** A wallet that pages as #357 does: newest first, after the job `before` names. */
function pagingWallet(all: readonly { id: string }[]) {
  const asked: JobsPage[] = [];
  const read = async (page: JobsPage) => {
    asked.push(page);
    const from = page.before === undefined ? 0 : all.findIndex((job) => job.id === page.before) + 1;
    return { jobs: all.slice(from, from + page.limit) };
  };
  return { asked, read };
}

describe("reading every job, page by page", () => {
  it("goes on after the last job of each page until a short page", async () => {
    const all = jobs(61);
    const wallet = pagingWallet(all);
    await expect(listAllJobs(wallet.read)).resolves.toEqual(all);
    expect(wallet.asked).toEqual([{ limit: JOBS_PAGE }, { limit: JOBS_PAGE, before: all[49]!.id }]);
  });

  it("reads one page when there is less than a page, and asks once more after a full last page", async () => {
    const few = pagingWallet(jobs(3));
    expect(await listAllJobs(few.read)).toHaveLength(3);
    expect(few.asked).toHaveLength(1);
    const full = pagingWallet(jobs(JOBS_PAGE));
    expect(await listAllJobs(full.read)).toHaveLength(JOBS_PAGE);
    expect(full.asked).toHaveLength(2);
  });

  it("reads a wallet from before paging once, though it gives the first page again", async () => {
    const all = jobs(80);
    const asked: JobsPage[] = [];
    // It leaves `before` out and answers with its newest jobs every time.
    const read = async (page: JobsPage) => {
      asked.push(page);
      return { jobs: all.slice(0, page.limit) };
    };
    const read80 = await listAllJobs(read);
    expect(read80).toEqual(all.slice(0, JOBS_PAGE));
    expect(asked).toHaveLength(2);
  });

  it("reads every page of a long list, past 5,000 jobs", async () => {
    const all = jobs(999).concat(Array.from({ length: 4_002 }, (_, index) => ({ id: `old_${String(index).padStart(5, "0")}` })));
    const wallet = pagingWallet(all);
    const read = await listAllJobs(wallet.read);
    expect(read).toHaveLength(5_001);
    expect(read.at(-1)).toEqual(all.at(-1));
    expect(wallet.asked).toHaveLength(Math.ceil(5_001 / JOBS_PAGE));
  });

  it("stops at a page limit when one is given, and passes a failure on", async () => {
    const all = jobs(500);
    const wallet = pagingWallet(all);
    expect(await listAllJobs(wallet.read, { pageSize: 10, maxPages: 3 })).toHaveLength(30);
    expect(wallet.asked).toHaveLength(3);
    const gone = async (page: JobsPage) => {
      if (page.before !== undefined) throw new Error("That job cursor no longer exists. Refresh the list.");
      return { jobs: all.slice(0, page.limit) };
    };
    await expect(listAllJobs(gone)).rejects.toThrow(/cursor/);
  });
});
