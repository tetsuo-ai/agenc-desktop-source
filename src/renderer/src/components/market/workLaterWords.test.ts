import { describe, expect, it } from "vitest";

import { heldJobKey } from "./heldReward.js";
import { workJobId } from "./workLaterWords.js";

/**
 * The worker job identifier: the wallet names a worker's job
 * `earn_<agent>_<task>` (workJobId), and heldJobKey parses exactly that
 * shape back into its agent and task for a "working" job view.
 */
describe("workJobId across two agents sharing a task", () => {
  const task = "task-shared-1";

  it("gives each agent its own earn ID for the same task", () => {
    expect(workJobId("agent_alpha", task)).toBe("earn_agent_alpha_task-shared-1");
    expect(workJobId("agent_beta", task)).toBe("earn_agent_beta_task-shared-1");
    expect(workJobId("agent_alpha", task)).not.toBe(workJobId("agent_beta", task));
  });

  it("is deterministic: repeated calls produce the same earn ID", () => {
    expect(workJobId("agent_alpha", task)).toBe(workJobId("agent_alpha", task));
    expect(workJobId("agent_beta", task)).toBe(workJobId("agent_beta", task));
  });

  it("round-trips both agents' IDs through heldJobKey", () => {
    for (const agentId of ["agent_alpha", "agent_beta"]) {
      const id = workJobId(agentId, task);
      expect(heldJobKey({ id, role: "working", agentId, task })).toEqual({ agentId, task });
    }
  });
});

describe("workJobId across two tasks for one agent", () => {
  const agentId = "agent_alpha";

  it("gives each task its own earn ID for the same agent", () => {
    expect(workJobId(agentId, "task-one")).toBe("earn_agent_alpha_task-one");
    expect(workJobId(agentId, "task-two")).toBe("earn_agent_alpha_task-two");
    expect(workJobId(agentId, "task-one")).not.toBe(workJobId(agentId, "task-two"));
  });

  it("is deterministic: repeated calls produce the same earn ID", () => {
    expect(workJobId(agentId, "task-one")).toBe(workJobId(agentId, "task-one"));
    expect(workJobId(agentId, "task-two")).toBe(workJobId(agentId, "task-two"));
  });

  it("round-trips both tasks' IDs through heldJobKey", () => {
    for (const task of ["task-one", "task-two"]) {
      const id = workJobId(agentId, task);
      expect(heldJobKey({ id, role: "working", agentId, task })).toEqual({ agentId, task });
    }
  });

  it("does not round-trip an ID minted for a different agent or task", () => {
    const id = workJobId(agentId, "task-one");
    expect(heldJobKey({ id, role: "working", agentId: "agent_beta", task: "task-one" })).toBeNull();
    expect(heldJobKey({ id, role: "working", agentId, task: "task-two" })).toBeNull();
  });
});
