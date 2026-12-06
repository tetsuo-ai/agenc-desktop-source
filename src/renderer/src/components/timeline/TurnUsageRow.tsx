import type { TurnUsage } from "../../../../shared/chatTurn.js";
import { outsideModelLabel } from "../../../../shared/outsideAgents.js";

/**
 * A turn's time stays on the line. Its token breakdown is available by pointer or keyboard.
 * A turn whose messages ran on another model than the one picked says so: "ran on sonnet 5.5".
 */
export function TurnUsageRow({ usage, duration, ranOn }: {
  readonly usage: TurnUsage; readonly duration?: string | undefined; readonly ranOn?: readonly string[] | undefined;
}) {
  const valid = (n?: number): n is number => n !== undefined && Number.isFinite(n) && n >= 0;
  const tokens = (["input", "output", "cached", "reasoning", "total"] as const)
    .filter(key => usage.mark !== "missing" && valid(usage[key]))
    .map(key => `${usage[key]!.toLocaleString("en-US")} ${key}`);
  const amount = usage.costUsd;
  let cost: string | undefined;
  if (usage.planCall) cost = "Plan sign-in";
  else if (usage.mark !== "missing" && valid(amount)) {
    cost = amount > 0 && amount < 0.0001 ? "< $0.0001" : `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
    if (usage.costMark === "estimated") cost = `≈ ${cost}`;
  }
  const detail = tokens.length ? `${usage.mark === "estimated" ? "Estimated tokens" : "Tokens"} · ${tokens.join(" · ")}` : undefined;
  const elsewhere = ranOn !== undefined && ranOn.length > 0 ? `ran on ${ranOn.map(outsideModelLabel).join(", ")}` : undefined;
  const label = [duration, cost, elsewhere].filter(Boolean).join(" · ") || (detail ? "usage" : "");
  if (!label) return null;
  return detail ? <details className="tl-usage" aria-label="Turn usage">
    <summary title={detail}>{label}</summary>
    <span>{detail}</span>
  </details> : <span className="tl-usage" aria-label="Turn usage">{label}</span>;
}
