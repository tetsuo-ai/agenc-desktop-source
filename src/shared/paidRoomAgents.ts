import { piRoomAgents, type PiRoomAgent } from "./piRoomAgents.js";

export const paidRoomAgents = {
  "claude-code": "Claude Code",
  grok: "Grok Build",
  opencode: "OpenCode (API key)",
  "opencode-go": "OpenCode (Go plan)",
  hermes: "Hermes Agent",
  antigravity: "Antigravity CLI (Gemini API key)",
  "antigravity-business": "Google business (Antigravity login)",
  "codex-api": "Codex (OpenAI API key)",
  "codex-plan": "ChatGPT plan (Codex login)",
  ...piRoomAgents,
} as const;

export type PaidRoomAgent = keyof typeof paidRoomAgents;
export type PaidAgentChoice = "core" | PaidRoomAgent;
export type CodexRoomAgent = "codex-api" | "codex-plan";
export type ModelRoomAgent = Exclude<PaidRoomAgent, "claude-code" | CodexRoomAgent>;
export type AcpRoomAgent = Exclude<ModelRoomAgent, PiRoomAgent>;

export function isPaidRoomAgent(value: unknown): value is PaidRoomAgent {
  return typeof value === "string" && Object.hasOwn(paidRoomAgents, value);
}

export const paidAgentProviders = {
  "claude-code": "anthropic", grok: "xai", opencode: "opencode", "opencode-go": "opencode",
  hermes: "nous", antigravity: "gemini", "antigravity-business": "vertex",
  "codex-api": "openai", "codex-plan": "chatgpt",
  "pi-openai": "openai", "pi-anthropic": "anthropic", "pi-opencode": "opencode", "pi-opencode-go": "opencode",
} as const satisfies Record<PaidRoomAgent, string>;
