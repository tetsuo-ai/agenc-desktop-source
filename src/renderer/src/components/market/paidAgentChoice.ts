import { imageId } from "../../../../shared/agentRoomImage.js";
import type { PaidRoomAgent } from "../../../../shared/paidRoomAgents.js";
import type { MarketEarningState } from "../../../../shared/market.js";

type PaidState = NonNullable<MarketEarningState["paidAgent"]>;

/** The agent's room is offered for download here and is not installed (yet). */
export const roomMissing = (state: PaidState, agent: PaidRoomAgent) =>
  !!state.images?.some((image) => image.id === imageId(agent) && !image.installed);

/** An agent that needs no paste field: its own login (Claude Code, ChatGPT plan) or an own key on this computer. */
export const usesOwnCredential = (state: PaidState, agent: PaidRoomAgent) =>
  agent === "claude-code" || agent === "codex-plan" || agent === "antigravity-business" || !!state.profiles?.some((p) => p.id === agent && p.own);

/** The exact answer of the main process when agy's login holds no Google Cloud project (`AGY_NEEDS_PROJECT`). */
export const NEEDS_PROJECT_LINE = "Enter the Google Cloud project ID.";

/** What the Antigravity business row shows after a refused save: the project form only for exactly that line. */
export function businessRefusalView(message: string, refusal: { signIn: boolean } | null): "project-form" | "line-with-sign-in" | "line" {
  if (message === NEEDS_PROJECT_LINE) return "project-form";
  return refusal?.signIn === true ? "line-with-sign-in" : "line";
}
