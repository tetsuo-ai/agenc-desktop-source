import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MarketSettings } from "../src/renderer/src/components/market/MarketSettings.js";

const SENTENCE =
  "On AgenC's connection, Market's requests carry a random id of this install, used only to share out the connection's limits. Your own key sends none.";

describe("Settings > Market's Solana connection row", () => {
  it("says plainly that AgenC's connection carries a random id of this install and an own key sends none", async () => {
    const settings = await import("../src/renderer/src/components/market/MarketSettings.js");
    expect((settings as Record<string, unknown>)["MARKET_CONNECTION_INSTALL_ID_NOTE"]).toBe(SENTENCE);
    const html = renderToStaticMarkup(createElement(MarketSettings));
    expect(html.replace(/&#x27;/g, "'")).toContain(SENTENCE);
    expect(SENTENCE).not.toMatch(/—/);
  });
});
