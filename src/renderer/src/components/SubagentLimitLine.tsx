import type { ReactNode } from "react";
import { EFFORT_LEVELS } from "../effort.js";
import {
  SUBAGENT_LOWEST_EFFORT,
  SUBAGENT_STANDARD_SPEED,
  subagentEffortLevels,
  subagentOffersFast,
  type SubagentLimit,
} from "../subagentLimits.js";
import { Select, type SelectOption } from "./Select.js";

const SPEED_OPTIONS: readonly SelectOption[] = [
  { value: SUBAGENT_STANDARD_SPEED, label: "Standard" },
  { value: "fast", label: "Fast" },
];

/**
 * A provider card's line for the effort and speed of every sub-agent that
 * runs on that provider. The first effort is each model's lowest, which is
 * Core's default, so choosing it clears the stored limit. A model can ask
 * for less, never more.
 */
export function SubagentLimitLine({
  provider,
  providerName,
  limit,
  saving,
  error,
  onChange,
}: {
  readonly provider: string;
  readonly providerName: string;
  readonly limit: SubagentLimit;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onChange: (field: "effort" | "speed", value: string) => void;
}): ReactNode {
  const efforts = subagentEffortLevels(provider);
  const fast = subagentOffersFast(provider);
  if (efforts.length === 0 && !fast) return null;
  const effortOptions: SelectOption[] = efforts.map((level, index) => ({
    value: index === 0 ? SUBAGENT_LOWEST_EFFORT : level.value,
    label: level.label,
  }));
  const storedEffort = limit.effort === undefined || limit.effort === efforts[0]?.value
    ? SUBAGENT_LOWEST_EFFORT : limit.effort;
  // A limit set outside the app that no listed model has still shows as set.
  if (!effortOptions.some((option) => option.value === storedEffort)) {
    effortOptions.push({ value: storedEffort, label: EFFORT_LEVELS.find((level) => level.value === storedEffort)?.label ?? storedEffort });
  }
  return (
    <>
      <div
        className="prov-line prov-subagent-line"
        title={`Sub-agents on ${providerName} run at this effort and speed. The agent can ask for less, never more.`}
      >
        <div className="prov-line-text">
          <div className="prov-line-title">Sub-agents</div>
        </div>
        <div className="prov-subagent-controls" aria-busy={saving}>
          {efforts.length > 0 && (
            <Select
              ariaLabel={`Sub-agent effort on ${providerName}`}
              value={storedEffort}
              options={effortOptions}
              onChange={(value) => { if (!saving) onChange("effort", value); }}
            />
          )}
          {fast && (
            <Select
              ariaLabel={`Sub-agent speed on ${providerName}`}
              value={limit.speed ?? SUBAGENT_STANDARD_SPEED}
              options={SPEED_OPTIONS}
              onChange={(value) => { if (!saving) onChange("speed", value); }}
            />
          )}
        </div>
      </div>
      {error !== null && <div className="prov-line prov-error" role="alert" title={error}>{error}</div>}
    </>
  );
}
