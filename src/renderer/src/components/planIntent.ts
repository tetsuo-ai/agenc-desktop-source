/**
 * Whether typed text is asking for plan mode.
 *
 * Only a leading plan word counts: "plan this", "Plan: add caching",
 * "planning the rollout", "planea la migracion", "planifica el despliegue".
 * The word anywhere else ("write docs/PLAN.md", "the pricing plans table",
 * "planning poker") is the user's subject, not a request, and arming a
 * sticky stance from it silently changed what the daemon received (#179).
 * The "+" menu is the explicit path and is unaffected.
 */
const LEADING_PLAN_WORD = /^\s*(?:plan|planning|planea|planifica)\b/i;

export function textAsksForPlan(text: string): boolean {
  return LEADING_PLAN_WORD.test(text);
}
