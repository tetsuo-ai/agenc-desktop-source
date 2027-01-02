import { afterEach, expect, it, vi } from "vitest";
import type { CsvReviewSummaryInfo } from "../src/shared/types.js";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const jobs = ["job-a", "job-b"].map(jobId => ({
  jobId, sessionId: "session", cwd: null, toolName: "csv", seenAt: "2026-01-01T00:00:00Z",
}));
const row = (itemId: string, rowIndex: number): CsvReviewSummaryInfo => ({
  itemId, rowIndex, status: "pending", attemptCount: 1, resultAvailability: "available",
});

let unmount: () => Promise<void>;
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

async function openQueue() {
  const { document, window } = installMiniDom();
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ReviewsPanel } = await import("../src/renderer/src/components/ReviewsPanel.js");
  const reads: PromiseWithResolvers<readonly CsvReviewSummaryInfo[]>[] = [];
  const csvReviews = vi.fn(() => {
    const read = Promise.withResolvers<readonly CsvReviewSummaryInfo[]>();
    reads.push(read);
    return read.promise;
  });
  const csvJobs = vi.fn(), csvReviewDetail = vi.fn(), csvResolve = vi.fn();
  window.agenc = { csvJobs, csvReviews, csvReviewDetail, csvResolve };
  const root = createRoot(document.createElement("div") as unknown as Element);
  unmount = async () => { await act(async () => root.unmount()); };
  await act(async () => root.render(createElement(ReviewsPanel, { jobs, onClose() {} })));

  const select = document.querySelector("select")!;
  const choose = (jobId: string) => act(async () => {
    select.value = jobId;
    select.dispatchEvent(new MiniEvent("change"));
  });
  const expectSelections = (...ids: string[]) => {
    expect(csvReviews.mock.calls).toEqual(ids.map(id => [id]));
    expect(csvJobs).not.toHaveBeenCalled();
    expect(csvReviewDetail).not.toHaveBeenCalled();
    expect(csvResolve).not.toHaveBeenCalled();
    expect(select.value).toBe(ids.at(-1));
  };
  const items = () => document.querySelectorAll(".review-id").map(node => node.textContent);
  const text = () => document.body.textContent;
  return { act, reads, choose, items, text, expectSelections };
}

it.each(["rows", "an error"])("keeps job B's rows when job A returns %s late", async result => {
  const { act, reads, choose, items, text, expectSelections } = await openQueue();
  await choose("job-b");
  await act(async () => reads[1].resolve([row("item-b", 7)]));
  expect(items()).toEqual(["item-b"]);

  await act(async () => {
    if (result === "rows") reads[0].resolve([row("item-a", 3)]);
    else reads[0].reject(new Error("Job A failed"));
  });
  expect(items()).toEqual(["item-b"]);
  expect(text()).toContain("row 7");
  expect(text()).not.toContain("Job A failed");
  expect(text()).not.toContain("loading…");
  expectSelections("job-a", "job-b");
});

it("shows only the new loading state and error after returning to job A", async () => {
  const { act, reads, choose, items, text, expectSelections } = await openQueue();
  await choose("job-b");
  await choose("job-a");
  await act(async () => reads[1].resolve([row("item-b", 7)]));
  expect(text()).toContain("loading…");
  expect(items()).toEqual([]);

  await act(async () => reads[2].reject(new Error("Current read failed")));
  expect(text()).toContain("Current read failed");
  expect(text()).not.toContain("loading…");
  await act(async () => reads[0].resolve([row("old-item-a", 3)]));
  expect(items()).toEqual([]);
  expect(text()).toContain("Current read failed");
  expectSelections("job-a", "job-b", "job-a");
});
