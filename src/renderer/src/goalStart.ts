import { providerMeta } from "./providerCatalog.js";
import { goalFailureReason, isGoalProviderConnectionFailure } from "./goalFailure.js";
import type { GoalRunRequest } from "../../shared/types.js";
import { LOST, NO_AUTOMATION } from "../../shared/chatRefusals.js";
import { resolveActiveSessionModel } from "./activeSessionModel.js";
import {
  resolveDefaultSessionModel,
  type DefaultSessionModelSettings,
  type DefaultSessionModelSnapshot,
} from "./defaultSessionModel.js";

export interface GoalModelSource {
  readonly settings: DefaultSessionModelSettings & { readonly defaultLightMode?: boolean };
  readonly snapshot: DefaultSessionModelSnapshot;
  /** Absent for the home composer, even while its narration chat is created. */
  readonly session?: Parameters<typeof resolveActiveSessionModel>[0]["session"];
  readonly stored?: Parameters<typeof resolveActiveSessionModel>[0]["stored"];
  readonly confirmed?: Parameters<typeof resolveActiveSessionModel>[0]["created"];
}

export function goalStartModel(source: GoalModelSource): { provider: string; model: string } {
  const defaults = resolveDefaultSessionModel(source.settings, source.snapshot);
  const selected = source.session == null ? defaults : resolveActiveSessionModel({
    // An accepted live switch can precede the next React render.
    stored: source.confirmed ?? source.stored,
    created: source.stored,
    session: source.session,
    defaults,
  });
  return { provider: selected.provider, model: selected.model ?? "" };
}

/** Read once at dispatch, after repository, chat creation and trust awaits. */
export function sendGoalStart(
  start: (request: GoalRunRequest) => Promise<{ readonly runId: string }>,
  request: Omit<GoalRunRequest, "provider" | "model">,
  readSource: () => GoalModelSource,
): Promise<{ readonly runId: string }> {
  const source = readSource();
  const { provider, model } = goalStartModel(source);
  return start({
    ...request,
    ...(source.settings.defaultLightMode !== undefined ? { lightMode: source.settings.defaultLightMode } : {}),
    ...(provider.length > 0 ? { provider } : {}),
    ...(model.length > 0 && model !== "default" ? { model } : {}),
  });
}

/** Never display transport wrappers, model IDs or unknown runtime prose. */
export function goalStartErrorNotice(error: unknown, provider?: string): { tone: "error"; text: string } {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  // The chat itself refuses: another model would not help.
  const refused = [NO_AUTOMATION, LOST].find((text) => message.includes(text));
  if (refused !== undefined) return { tone: "error", text: refused };
  // The SDK forwards socket errors directly; provider failures arrive as RPC
  // errors. Electron preserves that name in its invoke error wrapper.
  const isRpcError = (error instanceof Error && error.name === "AgencRpcError")
    || /\bAgencRpcError:/.test(message);
  let text = "The Goal could not start. Try again. If it still fails, choose another model.";
  const reason = goalFailureReason(message);
  const missing = /\b([a-z][a-z0-9-]*) provider requires credentials\. Set [A-Z0-9_]+/.exec(message);
  if (reason !== null) {
    text = `The Goal stopped: ${reason}.`;
  } else if (missing !== null && (provider === undefined || missing[1] === provider)) {
    text = /AGENC_GOAL_LEGACY_CREDENTIALS/.test(message)
      ? `${providerMeta(missing[1]!)?.name ?? missing[1]} has no API key in the AgenC daemon. Add it in Settings > Providers, then use Restart daemon in Settings > Providers and retry.`
      : `${providerMeta(missing[1]!)?.name ?? missing[1]} has no API key in AgenC. Add it in Settings > Providers, then try again.`;
  } else if (/belongs to provider|explicitly selected provider/i.test(message)) {
    text = "The selected model and provider do not match. Choose the model again, then start the Goal.";
  } else if (/AgenC daemon connection (?:is )?closed/i.test(message)
    || (!isRpcError && /disconnected|not connected|connection (?:is )?closed|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(message))) {
    text = "The Goal could not connect to AgenC. Reconnect in Settings, then try again.";
  } else if (/api.?key|credential|unauthorized|authentication|not signed in|HTTP 401/i.test(message)) {
    text = "The selected provider rejected authentication. Check its sign-in or API key in Settings > Providers.";
  } else if (isGoalProviderConnectionFailure(message)) {
    text = "The Goal could not connect to the selected provider. Check your connection and try again.";
  } else if (/(?:unknown|unsupported|unavailable|not found).*\b(?:model|provider)\b|\b(?:model|provider)\b.*(?:unknown|unsupported|unavailable|not found|not configured|not available)/i.test(message)) {
    text = "The selected model is not available. Choose another model, then start the Goal.";
  } else if (/provider.*(?:reject|error)|HTTP (?:400|403|5\d\d)/i.test(message)) {
    text = "The provider rejected the Goal request. Try again later or choose another model.";
  } else if (/permission|project trust/i.test(message)) {
    text = "The Goal could not start with these permissions. Check the project's trust and permission settings, then try again.";
  } else if (/not a git repository|requires? a git repository/i.test(message)) {
    text = "The Goal needs a Git repository. Choose a project folder with a repository, then try again.";
  } else if (/disconnected|not connected|connection closed|ECONNREFUSED/i.test(message)) {
    text = "The Goal could not connect to AgenC. Reconnect in Settings, then try again.";
  }
  return { tone: "error", text };
}
