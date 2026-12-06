/**
 * The bounds every goal started from the app carries.
 *
 * The daemon enforces both a spend cap and a deadline, but the renderer sent
 * neither, so a goal ran until it finished, failed, or someone stopped it: one
 * soak goal reached $17.61 in an hour and would have gone to about $25 on its
 * own (#196). Goals that behave cost $4.80 to $11.70 and take 11 to 29
 * minutes, so the defaults here are meant to be invisible to a healthy run and
 * to catch the one that has stopped making progress.
 */
export const DEFAULT_GOAL_MAX_COST_USD = 20;
export const DEFAULT_GOAL_MAX_HOURS = 3;

export interface GoalBounds {
  readonly maxCostUsd?: number;
  readonly deadlineAt?: string;
}

/**
 * A zero or negative bound means "no bound": the caps are a safety net the
 * operator may remove, and sending 0 would ask the daemon to cancel at once.
 */
export function goalRunBounds(
  options: {
    readonly maxCostUsd?: number;
    readonly maxHours?: number;
    readonly startedAtMs: number;
  },
): GoalBounds {
  const cost = options.maxCostUsd ?? DEFAULT_GOAL_MAX_COST_USD;
  const hours = options.maxHours ?? DEFAULT_GOAL_MAX_HOURS;
  return {
    ...(Number.isFinite(cost) && cost > 0 ? { maxCostUsd: cost } : {}),
    ...(Number.isFinite(hours) && hours > 0
      ? { deadlineAt: new Date(options.startedAtMs + hours * 3_600_000).toISOString() }
      : {}),
  };
}
