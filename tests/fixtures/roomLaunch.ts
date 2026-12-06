import type { RoomLaunch } from "../../src/main/market/roomLaunch.js";

let nextPid = 1;

/** A separate wallet-launched process for each simulated job. */
export function roomLaunch(executor = "core", own = false): RoomLaunch {
  return { pid: nextPid++, agent: "agent_1", task: "T".repeat(43), deadline: Number.MAX_SAFE_INTEGER, own, executor };
}
