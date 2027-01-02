import { afterEach, expect, it, vi } from "vitest";
import type { ServiceView } from "../src/vendor/agenc-wallet/types.js";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { installMiniDom } from "./helpers/mini-dom.js";

afterEach(() => { vi.unstubAllGlobals(); });

const term = "Keep the original names.";
const longTerm = `Include every reference: ${"title, author & date. ".repeat(20)}End of list.`;
const title = "The provider's own terms";

it.each([
  { name: "omits the heading for no provider terms", terms: [], count: null },
  { name: "counts one provider term in the heading", terms: [term], count: "1 term" },
  { name: "counts repeated terms and keeps their full text in order", terms: [term, term, longTerm], count: "3 terms" },
])("$name", async ({ terms, count }) => {
  const { window, document } = installMiniDom();
  const drafts = installDraftDB();
  const marketCall = vi.fn();
  window.agenc = { marketCall };
  vi.stubGlobal("fetch", vi.fn());
  const submit = vi.fn();
  document.addEventListener("submit", submit);
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ServiceDetails } = await import("../src/renderer/src/components/market/ServiceDetails.js");
  const service: ServiceView = {
    listing: "listing", provider: "seller", name: "Brief", summary: null, description: "A short brief.",
    category: "writing", tags: [], inputs: ["Notes"], outputs: ["Draft", "Outline"], terms: [...terms],
    details: "ready", price: { lamports: "2000000", usdCents: 20 }, marketFee: null,
    rating: null, ratingCount: 0, jobsDone: 0, paid: { lamports: "0", usdCents: 0 }, buyers: 0,
    record: "unavailable", offeredBy: null, deliverySecs: 600,
  };
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  try {
    await act(async () => root.render(createElement(ServiceDetails, { service })));
    const section = document.querySelector(".market-service-terms");
    if (count === null) {
      expect(section).toBeNull();
      expect(document.body.textContent).not.toContain(title);
    } else {
      const heading = section!.querySelector("h4")!;
      expect(heading.textContent).toBe(`${title} ${count}`);
      expect(heading.querySelector(".market-service-count")?.textContent).toBe(count);
      expect(section!.querySelectorAll("li").map(item => item.textContent)).toEqual(terms);
    }
  } finally {
    await act(async () => root.unmount());
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(marketCall).not.toHaveBeenCalled();
  expect(drafts.books.size).toBe(0);
  expect(submit).not.toHaveBeenCalled();
});
