// rt7 bug 2: the chat's work fold said "2 failed" for market_work list answering
// "Turn on Earns for this agent to choose work" and "1 failed" for "The user
// declined this request. Nothing was spent.". Those are answers, not failures.
import { describe, expect, it } from "vitest";
import type { ToolItem } from "./sessionProjection.js";
import type { TimelineGroup } from "./timeline.js";
import { liveWorkSummary } from "./components/TimelineWork.js";
import { expectedMarketNo } from "./marketExpectedNo.js";

let n = 0;
function tool(toolName: string, output: unknown, isError = true): ToolItem {
  const id = `t${++n}`;
  return { kind: "tool", id, requestId: id, toolName, state: "done", settled: true, isError, output: typeof output === "string" ? output : JSON.stringify(output) } as ToolItem;
}
function group(...items: ToolItem[]): TimelineGroup {
  return { kind: "group", id: "g", live: false, steps: items.map((item) => ({ kind: "tool", id: item.id, item })) };
}
const verb = () => "using market";

const earnsOff = { ok: false, message: "Turn on Earns for this agent to choose work. Call market_work with action setup to ask the person for it on a card in this chat.", next_step: "Call market_work with action setup.", browse: "market_open_tasks" };
const declined = { ok: false, message: "The user declined this request. Nothing was spent.", job: { id: "job_1" } };

describe("a Market tool's expected no in the work fold", () => {
  it("counts the person's own no and an expected not yet as answered steps", () => {
    const summary = liveWorkSummary(group(
      tool("mcp__agenc-market__market_work", earnsOff),
      tool("market_work", earnsOff),
      tool("mcp__agenc-market__market_post", declined),
      tool("market_offer", { ok: false, outcome: "declined", message: "The user said no. Nothing was sent." }),
    ), verb);
    expect(summary?.failed).toBe(0);
  });

  it("still counts real errors", () => {
    const summary = liveWorkSummary(group(
      tool("market_hire", { ok: false, outcome: "unknown", message: "Market did not say whether the hire went through." }),
      tool("market_post", { ok: false, message: "reward_usd is required." }),
      tool("market_work", { ok: false, message: "Select a task from the jobs list." }),
      tool("Bash", "exit 1"),
      tool("market_status", declined),
    ), verb);
    expect(summary?.failed).toBe(5);
  });

  it("reads a bounded output that was cut", () => {
    const cut = `${JSON.stringify(declined).slice(0, -4)}`;
    expect(expectedMarketNo(tool("market_post", cut))).toBe(true);
    expect(expectedMarketNo(tool("market_post", JSON.stringify({ ok: false, outcome: "unknown", message: "The user declined this request. Nothing was spent." }).slice(0, 60)))).toBe(false);
  });

});
