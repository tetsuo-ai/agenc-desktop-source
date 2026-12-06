import type {
  RuntimeInventoryReadiness,
  RuntimeReadiness,
} from "../../shared/firstRun.js";

export interface FirstRunProgressStage {
  readonly label: string;
  readonly percent: number;
}

export const FIRST_RUN_PROGRESS_STEP_MS = 600;
export const FIRST_RUN_PROGRESS_SETTLE_MS = 460;

/**
 * A tester's captions (2026-09-11, kept on 2026-11-21), one per milestone of
 * Core's startup barrier: Core answering its health check, then the
 * providers, the chats, the plugins and the skills it lists, then ready.
 * Setup waits for nothing else: the speech model is downloaded later, only
 * when the person asks for it.
 */
export const FIRST_RUN_PROGRESS_STAGES = [
  { percent: 0, label: "getting things ready" },
  { percent: 20, label: "setting up the essentials" },
  { percent: 40, label: "preparing your workspace" },
  { percent: 60, label: "bringing your tools together" },
  { percent: 80, label: "taking care of the details" },
  { percent: 95, label: "making sure everything is ready" },
  { percent: 100, label: "you're all set" },
] as const satisfies readonly FirstRunProgressStage[];

const INVENTORY_ORDER = [
  "health",
  "providers",
  "sessions",
  "plugins",
  "skills",
] as const satisfies readonly (keyof RuntimeInventoryReadiness)[];

export const READY_PROGRESS_STAGE_INDEX = FIRST_RUN_PROGRESS_STAGES.length - 1;

/**
 * Map Core's authoritative startup barrier to a monotonic milestone. Only a
 * real `ready` phase may reach 100%. Inventory is read as a contiguous prefix
 * so a malformed or out-of-order event cannot overstate progress.
 */
export function firstRunProgressStageIndex(readiness: RuntimeReadiness): number {
  if (
    readiness.phase === "ready" &&
    INVENTORY_ORDER.every((key) => readiness.inventory[key])
  ) {
    return READY_PROGRESS_STAGE_INDEX;
  }
  if (readiness.phase === "starting") return 0;

  let completed = 0;
  for (const key of INVENTORY_ORDER) {
    if (!readiness.inventory[key]) break;
    completed += 1;
  }
  return completed;
}

export function firstRunProgressStage(index: number): FirstRunProgressStage {
  const normalized = Number.isFinite(index) ? Math.trunc(index) : 0;
  const bounded = Math.max(0, Math.min(READY_PROGRESS_STAGE_INDEX, normalized));
  return FIRST_RUN_PROGRESS_STAGES[bounded];
}

export interface FirstRunProgressView extends FirstRunProgressStage {
  /** What the progressbar announces to assistive technology. */
  readonly valueText: string;
}

/**
 * The bar and caption for one frame of the preparing phase. When setup is
 * stuck, `headline` says so in place of the step caption, so the line under
 * the bar never claims progress that is not happening; the bar stays where
 * the real steps left it.
 */
export function firstRunProgressView(stageIndex: number, headline: string | null = null): FirstRunProgressView {
  const stage = firstRunProgressStage(stageIndex);
  const label = headline ?? stage.label;
  return { percent: stage.percent, label, valueText: label };
}
