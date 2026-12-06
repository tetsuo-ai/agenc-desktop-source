/**
 * Real tests 8 and 9: a paid hire with no stars stays open an hour so the buyer can still rate it, and its
 * deposits come back when it closes. Right after the payment only the fee change came back, which read as
 * missing money. The paid job says when the deposits come back.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { PaidJobControls } from "../src/renderer/src/components/market/ConnectedJobPanels.js";

const job = (over: Partial<JobView>) => ({ id: "j1", role: "buying", kind: "hire", status: "paid", canRate: true, rating: null,
  title: "Sea haiku", ...over } as unknown as JobView);
const LINE = "The job's deposits come back when it closes: as soon as you rate it, or within an hour.";

it("says when a paid hire's deposits come back while it can still be rated", () => {
  expect(renderToStaticMarkup(createElement(PaidJobControls, { job: job({}), refresh() {} }))).toContain(LINE.replace("'", "&#x27;"));
});

it("says nothing once it is rated, closed, or not the buyer's", () => {
  for (const over of [{ rating: 5 }, { canRate: false }, { role: "working" }, { status: "working" }] as Partial<JobView>[]) {
    expect(renderToStaticMarkup(createElement(PaidJobControls, { job: job(over), refresh() {} }))).not.toContain("deposits come back when it closes");
  }
});
