// The least one ChatGPT plan call can cost, in cents: the price of the smallest first call the room's check admits
// (`checkCodexPlan` in main/market/jobRoom/connected/codex/responses.ts), at the reviewed rate (`CODEX_PRICE`).
// Settings > Market says the same amount from here (review of 0.1.25: it still said $0.78, the figure of 0.1.22).
import { CODEX_PRICE, codexMinimum } from "../vendor/agenc-wallet/codex-allowance.js";

export const PLAN_MIN_CENTS = Math.ceil(codexMinimum(true, 0, false).units / CODEX_PRICE.cent);

/** What Settings > Market says a ChatGPT plan call needs, while the person picks the plan. */
export const PLAN_CALL_LINE = `Each call needs at least $${(PLAN_MIN_CENTS / 100).toFixed(2)} of model allowance.`;
