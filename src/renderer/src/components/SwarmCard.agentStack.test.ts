import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ToolItem } from "../sessionProjection.js";
import {
  AgentStack,
  agentStackCounts,
  filterAgentLanes,
  shouldShowAgentStackFilters,
  type AgentLane,
} from "./SwarmCard.js";

function makeSpawn(
  id: string,
  name: string,
  overrides: Partial<ToolItem> = {},
): ToolItem {
  return {
    id,
    kind: "tool",
    requestId: id,
    timestamp: 1,
    toolName: "spawn_agent",
    state: "done",
    input: { task_name: name, message: `Work on ${name}` },
    ...overrides,
  } as ToolItem;
}

describe("AgentStack filters and stable lane ID matching", () => {
  it("hides filters when fewer than three lanes exist and shows All, Running, Failed with counts for three or more lanes", () => {
    const twoItems: ToolItem[] = [
      makeSpawn("s1", "alpha"),
      makeSpawn("s2", "beta", { isError: true, output: "boom" }),
    ];
    const twoHtml = renderToStaticMarkup(createElement(AgentStack, { items: twoItems, turnOver: false }));
    expect(twoHtml).not.toContain("agent-stack-filters");

    const threeItems: ToolItem[] = [
      makeSpawn("s1", "alpha"),
      makeSpawn("s2", "beta", { isError: true, output: "boom" }),
      makeSpawn("s3", "gamma", { agent: { status: "completed", result: "done ok" } }),
    ];
    const threeHtml = renderToStaticMarkup(createElement(AgentStack, { items: threeItems, turnOver: false }));
    expect(threeHtml).toContain("agent-stack-filters");
    expect(threeHtml).toContain('aria-pressed="true">All (3)</button>');
    expect(threeHtml).toContain('aria-pressed="false">Running (1)</button>');
    expect(threeHtml).toContain('aria-pressed="false">Failed (1)</button>');
    // Preserves original lane order
    expect(threeHtml.indexOf("alpha")).toBeLessThan(threeHtml.indexOf("beta"));
    expect(threeHtml.indexOf("beta")).toBeLessThan(threeHtml.indexOf("gamma"));
  });

  it("filters mixed states while preserving original order and updates counts as a running lane finishes", () => {
    const runningLanes: AgentLane[] = [
      { id: "l1", name: "first", kind: "agent", task: "t1", state: "running" },
      { id: "l2", name: "second", kind: "agent", task: "t2", state: "done", failed: true, output: "err 2" },
      { id: "l3", name: "third", kind: "agent", task: "t3", state: "running" },
      { id: "l4", name: "fourth", kind: "agent", task: "t4", state: "done", output: "ok 4" },
    ];

    expect(shouldShowAgentStackFilters(runningLanes)).toBe(true);
    expect(agentStackCounts(runningLanes)).toEqual({ all: 4, running: 2, failed: 1 });
    expect(filterAgentLanes(runningLanes, "running").map((l) => l.id)).toEqual(["l1", "l3"]);
    expect(filterAgentLanes(runningLanes, "failed").map((l) => l.id)).toEqual(["l2"]);
    expect(filterAgentLanes(runningLanes, "all").map((l) => l.id)).toEqual(["l1", "l2", "l3", "l4"]);

    // Running lane l1 finishes and fails; l3 finishes successfully
    const updatedLanes: AgentLane[] = [
      { id: "l1", name: "first", kind: "agent", task: "t1", state: "done", failed: true, output: "timed out" },
      runningLanes[1]!,
      { id: "l3", name: "third", kind: "agent", task: "t3", state: "done", output: "finished" },
      runningLanes[3]!,
    ];
    expect(agentStackCounts(updatedLanes)).toEqual({ all: 4, running: 0, failed: 2 });
    expect(filterAgentLanes(updatedLanes, "running")).toEqual([]);
    expect(filterAgentLanes(updatedLanes, "failed").map((l) => l.id)).toEqual(["l1", "l2"]);
  });

  it("keeps duplicate agent names as separate lanes and filters them by stable lane ID", () => {
    const duplicateNameLanes: AgentLane[] = [
      { id: "lane-a", name: "researcher", kind: "agent", task: "part 1", state: "done", output: "Output from lane A" },
      { id: "lane-b", name: "researcher", kind: "agent", task: "part 2", state: "done", failed: true, output: "Output from lane B" },
      { id: "lane-c", name: "writer", kind: "agent", task: "part 3", state: "running" },
    ];

    expect(filterAgentLanes(duplicateNameLanes, "failed").map((lane) => lane.id)).toEqual(["lane-b"]);
    expect(filterAgentLanes(duplicateNameLanes, "running").map((lane) => lane.id)).toEqual(["lane-c"]);
    expect(filterAgentLanes(duplicateNameLanes, "all").map((lane) => lane.id)).toEqual(["lane-a", "lane-b", "lane-c"]);

    const html = renderToStaticMarkup(
      createElement(AgentStack, {
        items: [],
        turnOver: false,
        lanesOverride: duplicateNameLanes,
      }),
    );
    expect(html.match(/swarm-lane-name">researcher</g)?.length).toBe(2);
    expect(html).toContain("part 1");
    expect(html).toContain("part 2");
    expect(html).toContain("writer");
    // Lane disclosure stays collapsed until the lane itself is opened.
    expect(html).not.toContain("Output from lane A");
    expect(html).not.toContain("Output from lane B");
    expect(html).toContain('class="swarm-lane-head"');
    expect(html).not.toContain("aria-expanded");
    expect(html).not.toContain("data-lane-id");
  });

  it("renders an easy-to-reset empty state when no lanes match the active filter and restores all lanes on All", () => {
    const allDoneLanes: AgentLane[] = [
      { id: "d1", name: "a1", kind: "agent", task: "t1", state: "done", output: "ok 1" },
      { id: "d2", name: "a2", kind: "agent", task: "t2", state: "done", output: "ok 2" },
      { id: "d3", name: "a3", kind: "agent", task: "t3", state: "done", output: "ok 3" },
    ];

    const emptyRunningHtml = renderToStaticMarkup(
      createElement(AgentStack, {
        items: [],
        turnOver: true,
        lanesOverride: allDoneLanes,
        initialFilter: "running",
      }),
    );
    expect(emptyRunningHtml).toContain("No running agents.");
    expect(emptyRunningHtml).toContain("Show all (3)");

    const emptyFailedHtml = renderToStaticMarkup(
      createElement(AgentStack, {
        items: [],
        turnOver: true,
        lanesOverride: allDoneLanes,
        initialFilter: "failed",
      }),
    );
    expect(emptyFailedHtml).toContain("No failed agents.");
    expect(emptyFailedHtml).toContain("Show all (3)");

    // Returning to All renders all 3 lanes in original order
    const allHtml = renderToStaticMarkup(
      createElement(AgentStack, {
        items: [],
        turnOver: true,
        lanesOverride: allDoneLanes,
        initialFilter: "all",
      }),
    );
    expect(allHtml).not.toContain("agent-stack-empty");
    expect(allHtml).toContain("a1");
    expect(allHtml).toContain("a2");
    expect(allHtml).toContain("a3");
  });
});
