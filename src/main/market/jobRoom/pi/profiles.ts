import type { PiRoomAgent } from "../../../../shared/piRoomAgents.js";

// One dollar is ten billion ticks. OpenAI counts the exact request before inference.
export const piOpenAiOutput = 8192;
const kimi = { model: "kimi-k2.7-code", context: 262144, input: 9500, cached: 1900, output: 40000 };
export const piProfiles = {
  "pi-openai": {
    model: "gpt-6-luna",
    context: 128000,
    input: 1375,
    cached: 110,
    output: 5500,
    url: "https://api.openai.com/v1/responses",
  },
  "pi-anthropic": {
    model: "claude-haiku-4-5-20251001",
    context: 200000,
    input: 10000,
    cached: 10000,
    output: 50000,
    url: "https://api.anthropic.com/v1/chat/completions",
  },
  "pi-opencode": { ...kimi, url: "https://opencode.ai/inference/openai/v1/chat/completions" },
  "pi-opencode-go": { ...kimi, url: "https://opencode.ai/inference/go/openai/v1/chat/completions" },
} as const satisfies Record<
  PiRoomAgent,
  {
    model: string;
    context: number;
    input: number;
    cached: number;
    output: number;
    url: string;
  }
>;

export function piCallTicks(id: PiRoomAgent) {
  const p = piProfiles[id];
  return id === "pi-openai"
    ? p.context * p.input + piOpenAiOutput * p.output
    : p.context * Math.max(p.input, p.output);
}

export const piFirstCallPrices = Object.fromEntries(
  (Object.keys(piProfiles) as PiRoomAgent[]).map((id) => [
    id,
    { baseTicks: piCallTicks(id), inputTicksPerByte: 0,
      tokenHold: piProfiles[id].context + (id === "pi-openai" ? piOpenAiOutput : 0) },
  ]),
);

export function piApiKey(id: PiRoomAgent, key: string): boolean {
  if (!/^[A-Za-z0-9_~-]{16,8192}$/.test(key)) return false;
  return id === "pi-anthropic" ? key.startsWith("sk-ant-api") : !key.startsWith("sk-ant-");
}
