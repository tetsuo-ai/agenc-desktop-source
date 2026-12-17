import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ReviewTimeLeft, reviewRowWarning } from "./MarketJobs.js";

it("shows the buyer countdown and warns only under twelve hours", () => {
  const render = (autoApproveAt: number | null, role: "working" | "buying" = "buying") =>
    renderToStaticMarkup(createElement(ReviewTimeLeft, { job: { status: "delivered", role, autoApproveAt }, now: 0 }));
  expect(render(43_200_000)).toContain("Review time left: 12h");
  expect(render(43_200_000)).not.toContain("market-warn");
  expect(render(43_199_999)).toContain("market-warn");
  expect(render(3_660_000)).toContain("1h 1m");
  expect(render(1)).toContain("1m");
  expect(render(0)).toContain("Review time ended");
  expect(render(null)).toBe("");
  expect(render(1000, "working")).toBe("");
});

it("tints only live buyer rows strictly inside the warning window", () => {
  const job = { role: "buying", status: "delivered", autoApproveAt: 43_200_000 } as const;
  expect(reviewRowWarning(job, 0)).toBe(false);
  expect(reviewRowWarning(job, 1)).toBe(true);
  expect(reviewRowWarning(job, job.autoApproveAt)).toBe(false);
  expect(reviewRowWarning({ ...job, role: "working" }, 1)).toBe(false);
  expect(reviewRowWarning({ ...job, status: "paid" }, 1)).toBe(false);
});
