import { expect, it } from "vitest";
import type { WorkerJobView } from "../../../../vendor/agenc-wallet/types.js";
import { nextWorkPage } from "./workPages.js";

const job = (task: string) => ({ task, title: task }) as unknown as WorkerJobView;
const page = (tasks: string[], extra: { next?: number | null; relisted?: boolean } = {}) =>
  ({ jobs: tasks.map(job), next: null, held: null, ...extra });

// Review 0.1.17 money 8, MAJOR 1: Show more jobs after the wallet listed again must not keep the old page.
it("adds the next page of the same list, and replaces the jobs shown when the wallet listed again", () => {
  const first = page(["a", "b"], { next: 2 ** 20 + 2 });
  expect(nextWorkPage(first, page(["c"]), first.next!).jobs.map(j => j.task)).toEqual(["a", "b", "c"]);
  expect(nextWorkPage(first, page(["x", "a"], { relisted: true }), first.next!).jobs.map(j => j.task)).toEqual(["x", "a"]);
  expect(nextWorkPage(first, page(["y"]), 0).jobs.map(j => j.task)).toEqual(["y"]);
});

it("keeps the reason an outside job cannot be opened beside the other pages", () => {
  const outside = { task: "a", code: "policy", message: "The buyer keeps this job outside the marketplace.", retryable: false };
  const first = { ...page(["b"]), leftOut: [outside] };
  expect(nextWorkPage(first, { ...page(["c"]), leftOut: [] }, 1).leftOut).toEqual([outside]);
  expect(nextWorkPage(first, { ...page(["c"]), leftOut: [] }, 0).leftOut).toEqual([]);
});
