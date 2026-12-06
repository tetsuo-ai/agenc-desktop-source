import type { PermissionDecisionPayload } from "./types.js";

/** The deny Desktop sends for a request it skips on the person's behalf; its line says "Skipped". */
export const SKIPPED_IN_DESKTOP = "skipped in AgenC Desktop";

/**
 * A resolution that ended the request without the person's answer: the turn
 * ended, Core or another client settled it, the connection went. Its card
 * says the request is no longer active; it is not an answered ask.
 */
export function askEndedWithoutAnswer(decision: PermissionDecisionPayload): boolean {
  return decision.behavior === "deny" &&
    /turn ended|no longer active|settled by (core|the daemon)|connection|disconnected|cancelled (in|from) AgenC Desktop|terminated/i
      .test(decision.reason ?? "");
}
