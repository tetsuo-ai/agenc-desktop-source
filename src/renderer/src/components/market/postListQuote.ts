import { shownExact } from "./displayAmount.js";
import { formatUsd, parseUsdc, USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { checkOutputAgreement, DEFAULT_OUTPUT_AGREEMENT, outputAgreementCriterion } from "../../../../vendor/agenc-wallet/job-exchange.js";
import type { MethodParams } from "../../../../vendor/agenc-wallet/protocol.js";
import type { ApprovalView, Money, WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { balancesBusy, marketDollars, parseDollars } from "../../market.js";
import { centsOf } from "./chatCardWords.js";
import { hireMovesNow } from "./hireFormWords.js";
import { toSeconds } from "./JobTerms.js";
import type { PublicFields } from "./marketDraftStore.js";

export const BAD_QUOTE = "The quote does not match this request. Edit it and check the details.";
export const EXPIRED = "The quote expired. Check the list again.";
export const DEADLINE_PASSED = "The deadline has passed. Edit the request.";
const BAD_BALANCE = "Market could not check your balance.";

/** Exact wallet units and the quoted dollar cost. The database holds no reusable quote. */
export interface PostCost {
  sol: string;
  usdCents?: number; // Older lists saved only the exact units.
  usdc: string;
  reward: string;
  back: string;
  /** Part of `sol` until this person has posted once: their record on the marketplace. Only the first request pays it. */
  record?: string;
}

export function totals(rows: readonly { cost: PostCost }[]) {
  let sol = 0n, usdc = 0n, back = 0n;
  let usdCents: number | undefined = 0;
  for (const { cost } of rows) {
    sol += BigInt(cost.sol);
    if (cost.usdc === "0" && usdCents !== undefined)
      usdCents = cost.usdCents === undefined ? undefined : usdCents + cost.usdCents;
    usdc += BigInt(cost.usdc);
    back += BigInt(cost.back);
  }
  return { sol, usdc, back, usdCents };
}

/** What each price counts for the person's record, although only the first request pays it. */
export function recordOnce(rows: readonly { cost: PostCost }[]) {
  return rows.reduce((most, { cost }) => BigInt(cost.record ?? 0) > most ? BigInt(cost.record!) : most, 0n);
}

export const solText = (value: string | bigint) => shownExact({ lamports: String(value), usdCents: null });
const usdcText = (value: string | bigint) => shownExact({ mint: USDC_MINT, decimals: 6, lamports: String(value), usdCents: null });
export function costText({ usdc, sol, usdCents }: PostCost | ReturnType<typeof totals>, join = " + ") {
  if (BigInt(usdc)) return usdcText(usdc) + join + solText(sol);
  return usdCents !== undefined && Number.isFinite(usdCents) ? marketDollars({ lamports: String(sol), usdCents }) : null;
}
export function rewardText(cost: PostCost, reward: string) {
  if (cost.usdc !== "0") return usdcText(cost.usdc);
  const cents = parseDollars(reward);
  return cents ? formatUsd(cents) : "unavailable";
}

function units(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= 0xffffffffffffffffn;
}

function amount(money: Money, token = false) {
  if (!money || !units(money.lamports) || (money.units ?? money.lamports) !== money.lamports ||
      (token ? money.mint !== USDC_MINT || money.decimals !== 6 : money.mint != null || (money.decimals ?? 9) !== 9))
    throw new Error(BAD_QUOTE);
  return BigInt(money.lamports);
}

export function sameReward(price: Money, cost: PostCost) {
  try { return amount(price, cost.usdc !== "0") === BigInt(cost.reward); }
  catch { return false; }
}

export function validCost(cost: PostCost, token: boolean) {
  return !!cost && units(cost.sol) && units(cost.usdc) && units(cost.reward) && units(cost.back) &&
    (cost.record === undefined || units(cost.record)) && cost.reward !== "0" && cost.sol !== "0" && (token ? cost.usdc === cost.reward : cost.usdc === "0") &&
    BigInt(cost.back) + (token ? 0n : BigInt(cost.reward)) <= BigInt(cost.sol);
}

export function costsMore(now: PostCost, shown: PostCost) {
  return (now.usdc === "0" && (shown.usdCents == null || now.usdCents == null || now.usdCents > shown.usdCents)) ||
    BigInt(now.sol) > BigInt(shown.sol) || BigInt(now.usdc) > BigInt(shown.usdc) ||
    BigInt(now.reward) > BigInt(shown.reward) || BigInt(now.back) < BigInt(shown.back);
}

/** Rebuild the public, single-worker subset of PostRequestForm. Never spread a saved object into a wallet call. */
export function postParams(f: PublicFields): MethodParams<"wallet.quotePost"> {
  const request = f.request.trim();
  const acceptance = f.criteria.split("\n").map(line => line.trim()).filter(Boolean);
  const reviewWindowSecs = Number(toSeconds(f.reviewText, f.reviewUnit));
  const deadline = f.date ? Date.parse(f.date + "Z") / 1000 : undefined;
  const minReputation = Number(f.reputation);
  const requiredCapabilities = f.mask!;
  const requiredFiles = f.fileNames!.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  const cents = parseDollars(f.reward!);
  const reward = f.usdc ? parseUsdc(f.reward!) : cents ? { usdCents: cents } : null;
  if (!request || !reward || f.slots !== "1" || acceptance.length > 8 || acceptance.some(line => line.length > 300) ||
      !Number.isInteger(reviewWindowSecs) || reviewWindowSecs < 1 || reviewWindowSecs > 604800 ||
      !/^\d{1,5}$/.test(f.reputation!) || minReputation > 10000 ||
      !/^[1-9]\d{0,19}$/.test(requiredCapabilities) || !units(requiredCapabilities)) throw new Error(BAD_QUOTE);
  if (deadline !== undefined && (!Number.isSafeInteger(deadline) || deadline * 1000 <= Date.now()))
    throw new Error(DEADLINE_PASSED);
  return {
    request, reward, acceptance, reviewWindowSecs, minReputation, requiredCapabilities,
    ...(deadline === undefined ? { deadlineDays: Number(f.days) } : { deadline }),
    ...(requiredFiles.length && { outputs: checkOutputAgreement({ requiredFiles, allowTextOnly: false }) }),
  };
}

export function usable(q: ApprovalView) {
  return Number.isFinite(q.expiresAt) && q.expiresAt > Date.now() && !!q.terms &&
    Number.isSafeInteger(q.terms.deadline) && q.terms.deadline * 1000 > Date.now();
}

/** The wallet appends the public output agreement. Older previews omit the default one. */
export function checkedCost(f: PublicFields, q: ApprovalView | null): PostCost {
  const p = postParams(f);
  const t = q?.terms;
  const criteria = p.acceptance!.map(line => line.replace(/\s+/g, " ").normalize("NFKC").trim());
  const checks = [...criteria, outputAgreementCriterion(p.outputs ?? DEFAULT_OUTPUT_AGREEMENT)];
  if (!q || typeof q.id !== "string" || !q.id || typeof q.jobId !== "string" || !q.jobId ||
      q.kind !== "request" || q.agentId !== "" || q.service !== null || q.request !== p.request ||
      !t || t.hire || t.contest || t.inquiry || q.contestCosts || t.admission || t.listingDurationSecs !== null ||
      t.eligibility?.minReputation !== p.minReputation || t.eligibility?.requiredCapabilities !== p.requiredCapabilities ||
      t.reviewWindowSecs !== p.reviewWindowSecs ||
      (JSON.stringify(q.acceptance ?? []) !== JSON.stringify(checks) &&
        (p.outputs || JSON.stringify(q.acceptance ?? []) !== JSON.stringify(criteria)))) throw new Error(BAD_QUOTE);
  if (!usable(q)) throw new Error(EXPIRED);
  // Days run from the marketplace clock, sampled before the wallet finished reading costs.
  if (p.deadline !== undefined ? t.deadline !== p.deadline :
      !Number.isFinite(q.createdAt) || Math.abs(t.deadline - p.deadlineDays! * 86400 - q.createdAt / 1000) > 120)
    throw new Error(BAD_QUOTE);
  const reward = amount(q.price, f.usdc);
  if ("units" in p.reward ? q.price.lamports !== p.reward.units :
      !("usdCents" in p.reward) || q.price.usdCents !== p.reward.usdCents ||
      (q.maxPriceCents !== undefined && q.maxPriceCents !== p.reward.usdCents)) throw new Error(BAD_QUOTE);
  const deposits = amount(q.deposits);
  const fees = amount(q.fees);
  // Use the wallet's full total even if it includes more than the breakdown.
  // Never rely on a total below either the parts or the debit to this wallet.
  const parts = deposits + (f.usdc ? 0n : reward);
  const total = q.total ? amount(q.total) : parts;
  const fromMain = amount(q.fromMain);
  if (fromMain < parts || fromMain > total) throw new Error(BAD_QUOTE);
  // Only subtract a future cancellation cost when it is accounted for in the fees.
  if (q.networkFees && q.retainedRent && q.cancellationRent &&
      amount(q.networkFees) + amount(q.retainedRent) + amount(q.cancellationRent) !== fees)
    throw new Error(BAD_QUOTE);
  const moves = hireMovesNow(q);
  const sol = amount(moves);
  const usdCents = f.usdc || moves.usdCents == null ? null : centsOf(moves);
  if (!f.usdc && (usdCents === null || usdCents <= 0)) throw new Error(BAD_QUOTE);
  const back = q.refundableDeposit ? amount(q.refundableDeposit) : deposits - fees;
  const record = q.firstRecordRent ? amount(q.firstRecordRent) : 0n;
  const cost = { sol: String(sol), ...(usdCents !== null && { usdCents }), usdc: f.usdc ? String(reward) : "0", reward: String(reward), back: String(back), ...(record > 0n && { record: String(record) }) };
  if (back !== deposits - fees || !validCost(cost, !!f.usdc)) throw new Error(BAD_QUOTE);
  return cost;
}

export function balanceProblem(scope: string, overview: WalletOverview, need: ReturnType<typeof totals>) {
  const { network, main } = overview;
  if (!main) return BAD_BALANCE;
  if (scope !== network + ":" + main.address) return "Another balance is in use now. Open the list again.";
  if (balancesBusy(overview)) return "The connection is busy. Check the balance again in a moment.";
  if (overview.offline || !main.balanceKnown) return BAD_BALANCE;
  if (need.usdc && (main.usdcFrozen || !overview.usdcEnabled || !main.usdcBalance)) return "The USDC balance is unavailable.";
  try {
    const sol = amount(main.balance);
    const usdc = need.usdc ? amount(main.usdcBalance!, true) : 0n;
    if (sol < need.sol || usdc < need.usdc) {
      const have = (need.usdc ? usdcText(usdc) + " and " : "") + solText(sol);
      return "The balance does not cover the list. You have " + have + ".";
    }
  } catch { return BAD_BALANCE; }
  return "";
}
