import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom } from "./helpers/mini-dom.js";
import { SellerStars, sellerRowStars } from "../src/renderer/src/components/market/SellerStars.js";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderSellerStars(job: Pick<JobView, "role" | "rating">): Promise<string | null> {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(host as unknown as Element);
  try {
    await act(async () => {
      root.render(createElement(SellerStars, { job }));
    });
    const el = host.querySelector(".market-seller-stars");
    return el ? el.textContent : null;
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
}

it("shows valid buyer ratings 1 through 5 with preserved wording on both seller views", async () => {
  expect(sellerRowStars({ role: "working", rating: 1 })).toBe("1 star from the buyer");
  expect(await renderSellerStars({ role: "working", rating: 1 })).toBe("The buyer gave this job 1 star of 5.");

  expect(sellerRowStars({ role: "working", rating: 5 })).toBe("5 stars from the buyer");
  expect(await renderSellerStars({ role: "working", rating: 5 })).toBe("The buyer gave this job 5 stars of 5.");
});

it.each([
  ["zero", { role: "working" as const, rating: 0 }],
  ["negative", { role: "working" as const, rating: -1 }],
  ["fraction", { role: "working" as const, rating: 3.5 }],
  ["NaN", { role: "working" as const, rating: Number.NaN }],
  ["positive infinity", { role: "working" as const, rating: Number.POSITIVE_INFINITY }],
  ["negative infinity", { role: "working" as const, rating: Number.NEGATIVE_INFINITY }],
  ["above range", { role: "working" as const, rating: 6 }],
  ["missing", { role: "working" as const, rating: undefined }],
  ["non-worker (hiring)", { role: "hiring" as const, rating: 5 }],
])("hides invalid buyer rating (%s) on both seller views", async (_label, job) => {
  expect(sellerRowStars(job)).toBeNull();
  expect(await renderSellerStars(job)).toBeNull();
});
