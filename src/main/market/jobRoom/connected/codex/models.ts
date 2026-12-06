/** The model of a paid job on an OpenAI API key (`codex-api`): the dated snapshot the API serves. */
export const MODEL = "gpt-5.4-mini-2026-03-17";
/**
 * The models a ChatGPT plan login (`codex-plan`) may run paid jobs on, most preferred first: the smallest tier,
 * newest first, then the API key's snapshot if a plan still lists it. The room's check before a claim takes the
 * first one the plan's own catalog lists (`planModelIn`), and that claim's job runs on that model only.
 */
export const PLAN_MODELS = ["gpt-6-luna", "gpt-5.6-luna", MODEL] as const;
export type PlanModel = (typeof PLAN_MODELS)[number];
export const isPlanModel = (v: unknown): v is PlanModel => (PLAN_MODELS as readonly unknown[]).includes(v);
