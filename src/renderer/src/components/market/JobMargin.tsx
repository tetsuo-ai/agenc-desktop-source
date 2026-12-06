import { dollarsOnly, SolDetails } from "./DollarsFirst.js";
import type { Money } from "../../../../vendor/agenc-wallet/types.js";
import { modelCostText, spendText } from "./jobWords.js";

export function JobMargin({ credit, usage }: {
  credit: Money | null;
  usage: { costUsd: number | null; reservedCents: number; unknownReservedCents?: number; budgetCents?: number; runs: number } | null;
}) {
  const cost = usage?.costUsd;
  // The whole job's limit, as the claim quote named it (rt5 A 6: "At most $0.05" beside a $0.10 quote).
  const limitCents = usage ? usage.budgetCents ?? usage.unknownReservedCents ?? usage.reservedCents : 0;
  const usd = credit?.quotedUsd !== undefined ? Number(credit.quotedUsd) : credit?.usdCents != null ? credit.usdCents / 100 : null;
  return <><dl className="market-costs">
    <div><dt>Settled seller credit</dt><dd>{credit ? dollarsOnly(credit) : "Awaiting settlement"}</dd></div>
    <div><dt>Model cost</dt><dd>{modelCostText(cost, usage?.runs)}</dd></div>
    {usage && cost == null && <div><dt>Model spending limit for this job</dt><dd>At most {spendText(limitCents / 100)}</dd></div>}
    <div><dt>Credit after model cost</dt><dd>{cost != null && usd !== null ? spendText(usd - cost)
      : usd !== null && usage ? `At least ${spendText(Math.max(0, usd - limitCents / 100))}` : "Not known yet"}</dd></div>
  </dl>
  {credit && <SolDetails rows={[["Settled seller credit", credit]]}/>}</>;
}
