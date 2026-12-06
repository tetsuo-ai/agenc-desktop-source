// Money review 12: the give for a shortfall asked for whole cents, turned back into lamports at a fresh
// rate, so it could fall short; and the open card kept an old quote after the need changed.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";

const asked: unknown[] = [];
vi.mock("./ConnectedJobPanels.js", () => ({
  TransferDecision: (props: { request: unknown }) => { asked.push(props.request); return null; },
}));

it("asks the transfer for the exact lamports the agent is short, never cents at a new rate", async () => {
  const { ShortOfMoneyNote, shortLamports } = await import("./MarketWorkerJobs.js");
  const agent = { id: "a1", name: "My assistant" } as AgentView;
  const short = { jobs: 1, needs: { lamports: "8000000", usdCents: 120 }, add: "$1.20" };
  renderToStaticMarkup(createElement(ShortOfMoneyNote, { agent, short, refresh: () => {} }));
  expect(asked).toEqual([{ kind: "fund", agentId: "a1", amount: { lamports: "8000000" } }]);
  expect(shortLamports({ jobs: 1, needs: { lamports: "0", usdCents: 0 }, add: "$0.00" })).toBeNull();
});

it("keys the give card by the need, so a new need drops the old quote", () => {
  const source = readFileSync(new URL("./MarketWorkerJobs.tsx", import.meta.url), "utf8");
  expect(source).toMatch(/<TransferDecision key=\{lamports\}/u);
});
