// The provider and model for an agent Desktop asks Core to make without one.
//
// With no provider named, Core takes its own default (xAI Grok). On a computer
// whose only key is DeepSeek's, Core refused such an agent for the Grok key
// ("grok provider requires credentials"). So, as for paid jobs, Desktop names
// a provider it has a key for, with the same chooser (`paidJobModel.ts`):
// Core's default when it can be reached, else the first provider with a key.
// A provider or model the caller named is left alone, and with no key at all
// nothing is added.

import { paidJobModelNow } from "./market/paidJobModelNow.js";

export function keyedAgentModel(
  requested: { readonly provider?: string; readonly model?: string },
  env: Readonly<Record<string, string>>,
  agencHome: string,
): { provider?: string; model?: string } {
  if ((requested.provider ?? "").trim().length > 0 || (requested.model ?? "").trim().length > 0) return {};
  const choice = paidJobModelNow(env, agencHome, true);
  if (choice === null) return {};
  return { provider: choice.provider, ...(choice.model !== null ? { model: choice.model } : {}) };
}
