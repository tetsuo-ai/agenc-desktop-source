/**
 * rt5 tester C bug 1: a live service whose agent's own money could not fund
 * the hire it was given failed with only a log line, while Home said "Looking
 * for jobs". Home and Settings > Market now name the service and the exact
 * amount, with one way to add it.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import { ServiceNeedsMoney, fundAmount, needsMoneyNotes } from "../src/renderer/src/components/market/ServiceNeedsMoney.js";

const TEXT = "Sea haiku cannot take jobs: My assistant needs $0.96 more to start the job it was hired for. Add it and the job starts by itself.";
const overview = (enabled: boolean, needsMoney: unknown) => ({
  agents: [{ id: "agent_1", name: "My assistant", earn: { enabled, state: "watching", ...(needsMoney !== undefined && { needsMoney }) } }],
}) as unknown as Pick<WalletOverview, "agents">;
const short = { service: "Sea haiku", amount: { lamports: "9532800", usdCents: 95.33 }, text: TEXT };

it("names the service and the exact amount, with one action to add it", () => {
  const html = renderToStaticMarkup(createElement(ServiceNeedsMoney, { overview: overview(true, short), refresh: () => {} }));
  expect(html).toContain(TEXT);
  // Rounded up to a whole cent, so the amount named is always enough.
  expect(html).toContain(">Add $0.96 to My assistant</button>");
  expect(html).not.toContain("—");
  expect(html).not.toMatch(/lamport|SOL/);
  expect(needsMoneyNotes(overview(true, short))[0]).toMatchObject({ agentId: "agent_1", lamports: "9532800" });
  // The quote is asked for the same cents the button names, so it says $0.96 too, never $0.95.
  expect(fundAmount(needsMoneyNotes(overview(true, short))[0]!)).toEqual({ usdCents: 96 });
  expect(fundAmount({ cents: null, lamports: "9532800" })).toEqual({ lamports: "9532800" });
});

it("says nothing once the money is there or Earns is off", () => {
  expect(renderToStaticMarkup(createElement(ServiceNeedsMoney, { overview: overview(true, null), refresh: () => {} }))).toBe("");
  expect(renderToStaticMarkup(createElement(ServiceNeedsMoney, { overview: overview(true, undefined), refresh: () => {} }))).toBe("");
  expect(needsMoneyNotes(overview(false, short))).toEqual([]);
  expect(needsMoneyNotes(overview(true, { ...short, amount: { lamports: "0", usdCents: 0 } }))).toEqual([]);
});

it("is shown on Home under the agents and in Settings > Market", () => {
  const home = readFileSync("src/renderer/src/components/market/MarketHome.tsx", "utf8");
  const settings = readFileSync("src/renderer/src/components/market/MarketSettings.tsx", "utf8");
  expect(home).toContain("<ServiceNeedsMoney overview={data.overview} refresh={refresh} />");
  expect(settings).toContain("<ServiceNeedsMoneyLive />");
});
