import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MARKET_ROWS, SHARED_READS_IDLE_NOTE, SHARED_READS_NOTE, SharedReadsRow } from "./MarketSettings.js";

it("names the row and says in plain words what it does and what the server sees", () => {
  expect(MARKET_ROWS.sharedReads.name).toBe("Read shared data from AgenC");
  expect(SHARED_READS_NOTE).toContain("which wallet addresses you ask about");
  expect(SHARED_READS_NOTE).toContain("Turn this off");
  for (const text of [SHARED_READS_NOTE, SHARED_READS_IDLE_NOTE]) {
    expect(text).not.toMatch(/—|\breal\b/i);
  }
});

it("renders the row without a switch until the state is read", () => {
  const html = renderToStaticMarkup(createElement(SharedReadsRow));
  expect(html).toContain("Read shared data from AgenC");
  expect(html).not.toContain('role="switch"');
});
