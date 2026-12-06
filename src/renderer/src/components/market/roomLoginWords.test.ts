// 0.1.24, a tester's PC, 2026-12-04: with Claude Code's login 12 minutes from its end, every check before a claim
// refused and Market said why nowhere; after it was renewed, "The job room is not ready. No job was taken." stood on
// the agent for 30 s after Take job while the claim went on to land. Held here, in the panel: the agent's row says why
// its job room got no login, said once in Settings; Open jobs says the room's own line in place of "No eligible jobs";
// and the agent's line says the take's step while a take is tried.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { roomLoginWords } from "../../../../shared/paidAgent.js";
import type { MarketEarningState } from "../../../../shared/market.js";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";
import { earnLine } from "./MarketHome.js";
import { saidByAgentRow } from "./MarketSettings.js";
import { PaidAgentRow } from "./PaidAgentRow.js";
import { sendingWords } from "./takeWords.js";
import { emptyOpenJobsLine } from "./workPages.js";

const WAIT = roomLoginWords({ code: "wait", agent: "claude-code", at: Date.UTC(2026, 11, 4, 7, 42) });

it("the agent's row in Settings says why the job room got no login, and the Take jobs row does not say it twice", () => {
  const html = renderToStaticMarkup(createElement(PaidAgentRow, { state: { choice: "claude-code", available: true, loginLine: WAIT }, onSaved: () => {} }));
  expect(html).toContain("Uses your Claude Code login on this computer.");
  expect(html).toContain(WAIT);
  expect(renderToStaticMarkup(createElement(PaidAgentRow, { state: { choice: "claude-code", available: true }, onSaved: () => {} }))).not.toContain("Paid jobs wait");
  // A refused login says how to fix it instead (0.1.25: in plain words, with no sign-in of its own), never the wait.
  const refused = renderToStaticMarkup(createElement(PaidAgentRow, { state: { choice: "claude-code", available: true, refused: true, loginLine: WAIT }, onSaved: () => {} }));
  expect(refused).toContain("Paid jobs could not use your saved Claude Code login. Open Claude Code and sign in. If Claude Code is not installed, install it first. Then pick another agent here, then Claude Code again.");
  expect(refused).not.toContain(WAIT);
  const state = { takeJobs: true, environment: null, effective: "open", room: { available: true }, jobFailure: WAIT, paidAgent: { choice: "claude-code", available: true, loginLine: WAIT } } as unknown as MarketEarningState;
  expect(saidByAgentRow(state, WAIT)).toBe(true);
  expect(saidByAgentRow(state, "The selected agent needs its job room login.")).toBe(false);
});

it("Open jobs says why while the agent is stuck, as Market shows it on the agent now, never a copy kept with the page", () => {
  const agent = (state: string, lastError: string | null) => ({ earn: { state, lastError } });
  expect(emptyOpenJobsLine("", agent("error", WAIT))).toBe(WAIT);
  // Review of 0.1.24: a line kept from an earlier list came back on a later error; it is read from the agent each time.
  expect(emptyOpenJobsLine("", agent("error", "The selected agent needs its job room login."))).toBe("The selected agent needs its job room login.");
  expect(emptyOpenJobsLine("", agent("watching", null))).toBe("No eligible jobs on this page.");
  expect(emptyOpenJobsLine("", agent("watching", WAIT))).toBe("No eligible jobs on this page.");
  // A job looked up by address keeps the words about that job.
  expect(emptyOpenJobsLine("This job is closed.", agent("error", WAIT))).toBe("This job is closed.");
});

it("the agent's line says the take's step while a take is tried, and the room's sentence when it failed", () => {
  const agent = (earn: Partial<AgentView["earn"]> & { taking?: boolean }) => ({ earn: { enabled: true, ...earn } }) as unknown as AgentView;
  expect(earnLine(agent({ state: "watching", lastError: null, taking: true }))).toBe(sendingWords("claim"));
  expect(earnLine(agent({ state: "watching", lastError: null }))).toBe("Looking for jobs");
  expect(earnLine(agent({ state: "error", lastError: WAIT }))).toBe(WAIT);
  expect(earnLine(agent({ state: "working", lastError: null }))).toBe("Working on a job");
});
