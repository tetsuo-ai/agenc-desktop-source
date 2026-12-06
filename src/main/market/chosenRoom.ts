import type { MarketNetwork } from "../../shared/market.js";

interface ExecutorShape {
  readonly jobRoom?: boolean;
  readonly mode?: string;
  readonly readiness?: unknown;
}

/**
 * Whether the wallet's start line names the "Take jobs" setting it reads live
 * for hand-picked work. Real money: only with a ready job room that takes
 * anyone's jobs. Practice money: whenever its way to run a job has a check,
 * since practice jobs come from the practice town and need no room, and a
 * practice wallet cannot start again without losing its marketplace, so a
 * switch turned on later must apply at once.
 */
export function namesChosenRoom(
  network: MarketNetwork,
  executor: ExecutorShape | null,
  roomExecutor: ExecutorShape | null,
  roomOpen: boolean,
): boolean {
  if (roomExecutor?.jobRoom && roomExecutor.readiness && roomOpen) return true;
  return network === "sandbox" && (executor ?? roomExecutor)?.mode === "sandboxed" && Boolean((executor ?? roomExecutor)?.readiness);
}
