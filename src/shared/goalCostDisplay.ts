export type GoalCostUnknown = "unavailable" | "unpriced" | "unresolved";

export interface GoalCostDisplay {
  readonly costUsd?: number;
  readonly costEstimated?: boolean;
  readonly costUnknown?: GoalCostUnknown;
}

/** A positive charge must never be rounded to a claim of zero spend. */
export function goalCostText(input: GoalCostDisplay): string {
  if (input.costUnknown === "unpriced") return "Cost unavailable: some usage is unpriced.";
  if (input.costUnknown === "unresolved") return "Cost unavailable: some charges are unresolved.";
  if (input.costUnknown !== undefined || input.costUsd === undefined
    || !Number.isFinite(input.costUsd) || input.costUsd < 0) return "Cost unavailable.";
  const amount = input.costUsd > 0 && input.costUsd < 0.01 ? "<$0.01" : `$${input.costUsd.toFixed(2)}`;
  return `${input.costEstimated ? "Estimated cost" : "Cost"}: ${amount}.`;
}
