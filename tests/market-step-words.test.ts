/**
 * Market steps in a chat's work fold, by what they did (rt11-b: they read
 * "Completed a step", and market_open_tasks read "Read files" with "$ sea"),
 * for a Core chat and an outside agent alike.
 */
import { describe, expect, it } from "vitest";
import { activityVerb } from "../src/renderer/src/components/Transcript.js";
import { stepCommand, stepLabel } from "../src/renderer/src/components/ActivityGroup.js";
import type { ToolItem } from "../src/renderer/src/sessionProjection.js";
import { stepSummary } from "../src/renderer/src/timeline.js";

const step = (toolName: string, input: unknown, state: "running" | "done" = "done"): ToolItem =>
  ({ kind: "tool", id: `t-${toolName}`, requestId: `r-${toolName}`, toolName, input, state, settled: true, succeeded: true }) as unknown as ToolItem;

const NAMES = (tool: string) => [tool, `mcp.agenc-desktop-control.${tool}`, `mcp__agenc-market__${tool}`, `mcp__agenc-desktop-control__${tool}`];

describe("a Market step says what it did", () => {
  const cases: [string, unknown, string][] = [
    ["market_open_tasks", { query: "sea" }, "Looked for open jobs"],
    ["market_find", { query: "haiku" }, "Looked for services"],
    ["market_post", { request: "One sentence.", reward_usd: 0.1 }, "Asked to post a request"],
    ["market_hire", { service: "x", request: "A haiku." }, "Asked to hire a service"],
    ["market_work", { action: "list" }, "Looked for open jobs"],
    ["market_work", { action: "claim", task: "t" }, "Asked to take a job"],
    ["market_work", { action: "submit", task: "t" }, "Asked to submit the room's result"],
    ["market_work", { action: "release", task: "t" }, "Asked to give a job back"],
    ["market_work", { action: "setup" }, "Asked to set up taking work"],
    ["market_status", {}, "Checked on jobs"],
    ["market_balance", {}, "Checked the balance"],
    ["market_offer", { action: "create" }, "Asked to offer a service"],
  ];
  for (const [tool, input, words] of cases) {
    it(`${tool} ${JSON.stringify(input)} reads "${words}" in every chat`, () => {
      for (const name of NAMES(tool)) expect(stepLabel(step(name, input), true)).toBe(words);
    });
  }

  it("a running one says it in the present", () => {
    expect(stepLabel(step("mcp__agenc-market__market_open_tasks", { query: "sea" }, "running"), true)).toBe("Looking for open jobs");
  });

  it("a search's words are not shown as a command", () => {
    for (const name of NAMES("market_open_tasks")) expect(stepCommand(step(name, { query: "sea" }))).toBeNull();
    expect(stepCommand(step("Grep", { pattern: "sea" }))).toBe("sea");
  });

  it("the fold counts a Market step as a tool used, never a file read", () => {
    const tools = NAMES("market_open_tasks").slice(0, 2).map((name) => step(name, { query: "sea" }));
    expect(stepSummary(tools, activityVerb)).toBe("Used 2 tools");
  });

  it("delegation keeps its own words", () => {
    expect(stepLabel(step("mcp.agenc-desktop-control.market_delegate", { agent: "codex" }), true)).toMatch(/^Handed a job/);
  });
});
