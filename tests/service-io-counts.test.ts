import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ServiceDetails } from "../src/renderer/src/components/market/ServiceDetails.js";
import type { ServiceView } from "../src/vendor/agenc-wallet/types.js";

function service(inputs: string[], outputs: string[]): ServiceView {
  return {
    listing: "Listing1111",
    provider: "Seller1111",
    name: "Brief",
    summary: "A short brief.",
    description: "The provider writes the brief in your words.",
    category: "writing",
    tags: [],
    inputs,
    outputs,
    terms: ["Keep the original names."],
    details: "ready",
    price: { lamports: "2000000", usdCents: 20 },
    marketFee: null,
    rating: null,
    ratingCount: 0,
    jobsDone: 0,
    paid: { lamports: "0", usdCents: 0 },
    buyers: 0,
    record: "unavailable",
    offeredBy: null,
    deliverySecs: 600,
  } as ServiceView;
}

function markup(inputs: string[], outputs: string[]): string {
  return renderToStaticMarkup(createElement(ServiceDetails, {
    service: service(inputs, outputs),
    inquiries: createElement("p", null, "Availability unknown"),
  }));
}

it("omits an empty input or output list and keeps the description and terms", () => {
  const html = markup([], []);
  expect(html).not.toContain("Send with your request");
  expect(html).not.toContain("What you get back");
  expect(html).toContain("The provider writes the brief in your words.");
  expect(html).toContain("The provider&#x27;s own terms");
  expect(html).toContain("Keep the original names.");
  expect(html).toContain("Availability unknown");
});

it("counts one side and keeps a repeated label in order", () => {
  const inputsOnly = markup(["A topic"], []);
  expect(inputsOnly).toContain("Send with your request");
  expect(inputsOnly).toContain("1 input");
  expect(inputsOnly).not.toContain("What you get back");
  expect(inputsOnly).toContain("<li>A topic</li>");

  const outputsOnly = markup([], ["One haiku"]);
  expect(outputsOnly).toContain("1 output");
  expect(outputsOnly).not.toContain("Send with your request");
});

it("counts mixed lists from the service being shown, including repeats", () => {
  const first = markup(["Notes", "Notes"], ["A draft", "A title"]);
  expect(first).toContain("2 inputs");
  expect(first).toContain("2 outputs");
  expect(first.match(/<li>Notes<\/li>/g)).toHaveLength(2);
  expect(first.indexOf("<li>A draft</li>")).toBeLessThan(first.indexOf("<li>A title</li>"));

  const next = markup(["One file"], ["A page", "A caption", "A source"]);
  expect(next).toContain("1 input");
  expect(next).toContain("3 outputs");
  expect(next).not.toContain("2 inputs");
  expect(next).toContain("The provider writes the brief in your words.");
});
