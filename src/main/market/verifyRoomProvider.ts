import { isCodexChoice, roomLoginRecord } from "../../shared/paidAgent.js";
import type { PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { keepProviderAdmission, markPaidAgentRefused, paidLoginCurrent, paidSelectionEpoch, paidTokenMatches, parkPaidEntitlement } from "./paidAgent.js";
import { verifyAcpLogin } from "./jobRoom/acp/verification.js";
import { CODEX_LOGIN_CHANGED, codexCheckEnd, codexCheckHeld, ROOM_CHANGED } from "./jobRoom/checkLease.js";
import { checkCodexKey, checkCodexPlan, type PlanModel } from "./jobRoom/connected/codex/responses.js";
import { keepPlanModel } from "./jobRoom/connected/codex/planModel.js";

import { checkClaudeLogin } from "./jobRoom/connected/provider.js";
import { RoomUnavailable } from "./jobRoom/room.js";

type ReadRoomLogin = () => Promise<{ id: PaidRoomAgent; version?: string; token: string | null } | undefined>;

/** Claude can rotate its token during a check without changing the saved generation. */
export async function checkClaudeAdmission(folder: string, generation: string, token: string, signal: AbortSignal, readLogin: ReadRoomLogin, send?: typeof fetch) {
  const epoch = paidSelectionEpoch(folder);
  const result = await checkClaudeLogin(token, signal, send);
  signal.throwIfAborted();
  const latest = await readLogin();
  signal.throwIfAborted();
  if (latest?.id !== "claude-code" || latest.version !== generation || latest.token !== token ||
      !paidLoginCurrent(folder, generation, epoch, token) || !paidTokenMatches(folder, generation, token)) throw new RoomUnavailable(ROOM_CHANGED);
  if (result === "ok") keepProviderAdmission(folder, generation, token);
  return result;
}

/** Only fixed provider routes are checked. The room receives the outcome. */
export async function verifyRoomProvider(folder: string, id: PaidRoomAgent, generation: string, token: string, stop: AbortSignal, readLogin: ReadRoomLogin, send?: typeof fetch) {
  const epoch = paidSelectionEpoch(folder);
  const lease = { signal: stop, current: () => !stop.aborted && paidLoginCurrent(folder, generation, epoch, token) };
  if (!lease.current()) return isCodexChoice(id) ? CODEX_LOGIN_CHANGED : ROOM_CHANGED;
  const refused = () => markPaidAgentRefused(folder, generation, token, undefined, id);
  if (isCodexChoice(id)) {
    let planModel: PlanModel | undefined;
    let denied = false;
    let problem: string | null = null;
    const onRefusal = () => { denied = true; };
    try {
      if (id === "codex-plan") planModel = await checkCodexPlan(token, stop, onRefusal, send);
      else await checkCodexKey(token, stop, onRefusal, send);
    } catch (error) { problem = codexCheckEnd(error, lease).reason; }
    stop.throwIfAborted();
    const latest = await readLogin();
    codexCheckHeld(lease);
    if (latest?.id !== id || latest.version !== generation || latest.token !== token ||
        !paidTokenMatches(folder, generation, token)) return CODEX_LOGIN_CHANGED;
    if (denied) refused();
    if (problem) return problem;
    if (planModel) keepPlanModel(folder, generation, planModel, token);
    else keepProviderAdmission(folder, generation, token);
  } else if (id === "claude-code") {
    const result = await checkClaudeAdmission(folder, generation, token, stop, readLogin, send);
    if (!lease.current()) return ROOM_CHANGED;
    if (result === "refused") {
      refused();
      return roomLoginRecord({ code: "sign-in", agent: id });
    }
    if (result !== "ok") return "The provider could not verify this login and model.";
  } else {
    const result = await verifyAcpLogin(id, token, send, lease);
    if (!lease.current()) return ROOM_CHANGED;
    if (result === "missing-entitlement") parkPaidEntitlement(folder, generation, id);
    if (result === "refused") refused();
    if (result !== "ok") return "The provider could not verify this login and model.";
  }
  return null;
}
