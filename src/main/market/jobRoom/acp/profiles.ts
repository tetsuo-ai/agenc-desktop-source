import { CALL_TOKEN_CEILING, googleInputCap, googleCallTokens, googleLimits } from "./googleLimits.js";
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { piFirstCallPrices, piProfiles } from "../pi/profiles.js";
import type { AcpRoomAgent, ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";

export const gatewayHost = "127.0.0.1:18321";
export const chatPath = "/v1/chat/completions";
export const geminiModel = "gemini-3.8-flash";
export const geminiPath = "/v1beta/models/" + geminiModel;
export const isGoogleAgent = (id: ModelRoomAgent) => id === "antigravity" || id === "antigravity-business";
const flash = {
  model: geminiModel,
  context: googleInputCap,
  input: 15000,
  cached: 1500,
  output: 75000,
  tool: "run_command",
};
const kimi = {
  model: "kimi-k2.7-code",
  context: 262144,
  input: 9500,
  cached: 1900,
  output: 40000,
  tool: "bash",
};

// Rates are integer ticks per token. One dollar is ten billion ticks.
// Use the highest applicable input tier when reserving the whole window.
export const acpProfiles = {
  grok: {
    model: "grok-4.7",
    context: 500000,
    input: 40000,
    cached: 10000,
    output: 120000,
    url: "https://api.x.ai/v1/chat/completions",
    tool: "run_terminal_command",
  },
  opencode: { ...kimi, url: "https://opencode.ai/inference/openai/v1/chat/completions" },
  "opencode-go": { ...kimi, url: "https://opencode.ai/inference/go/openai/v1/chat/completions" },
  hermes: {
    model: "qwen/qwen3-32b",
    context: 131072,
    input: 800,
    cached: 800,
    output: 2800,
    url: "https://inference-api.nousresearch.com/v1/chat/completions",
    tool: "terminal",
  },
  antigravity: {
    ...flash,
    url: "https://generativelanguage.googleapis.com" + geminiPath + ":generateContent",
  },
  "antigravity-business": { ...flash, url: "https://aiplatform.googleapis.com" },
} as const satisfies Record<
  AcpRoomAgent,
  {
    model: string;
    context: number;
    input: number;
    cached: number;
    output: number;
    url: string;
    tool: string | null;
  }
>;

// The wallet can reject a verified offer before committing the seller's deposit.
export const acpFirstCallPrices = Object.fromEntries(
  (Object.keys(acpProfiles) as AcpRoomAgent[]).map(id => {
    const p = acpProfiles[id];
    const price = isGoogleAgent(id)
      ? { baseTicks: googleInputCap * p.input + googleLimits.output * p.output,
          tokenHold: googleCallTokens, inputTicksPerByte: 0 }
      : { baseTicks: p.context * Math.max(p.input, p.output), tokenHold: p.context, inputTicksPerByte: 0 };
    return [id, { ...price, ...(id === "antigravity-business" && { needsExpiry: true }) }];
  }),
);

export function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export function count(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

export const fitsClaimTokenLimit = (id: ModelRoomAgent) =>
  (isPiRoomAgent(id) ? piFirstCallPrices[id] : acpFirstCallPrices[id])!.tokenHold <= CALL_TOKEN_CEILING;
export function modelProfile(id: ModelRoomAgent) {
  return isPiRoomAgent(id) ? { ...piProfiles[id], tool: "room_bash" } : acpProfiles[id];
}
