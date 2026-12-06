import type { RememberedGoalItem } from "./goalNarrationStore.js";
import type { SessionMeta } from "./sessionMeta.js";

const RUN_ID = /^wf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Recover legacy completed runs from their saved result item, not its prose. */
export function goalChatRunId(
  meta: SessionMeta | undefined,
  items: readonly RememberedGoalItem[],
  liveRunId?: string,
): string | undefined {
  if (typeof liveRunId === "string" && RUN_ID.test(liveRunId)) return liveRunId;
  if (typeof meta?.goalRunId === "string" && RUN_ID.test(meta.goalRunId)) return meta.goalRunId;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (!item.id.startsWith("goal-result:")) continue;
    const runId = item.id.slice("goal-result:".length);
    if (RUN_ID.test(runId)) return runId;
  }
  return undefined;
}
