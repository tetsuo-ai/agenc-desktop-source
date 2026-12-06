export const piRoomAgents = {
  "pi-openai": "Pi (OpenAI API key)",
  "pi-anthropic": "Pi (Anthropic API key)",
  "pi-opencode": "Pi (OpenCode API key)",
  "pi-opencode-go": "Pi (OpenCode Go plan)",
} as const;

export type PiRoomAgent = keyof typeof piRoomAgents;

export function isPiRoomAgent(value: unknown): value is PiRoomAgent {
  return typeof value === "string" && Object.hasOwn(piRoomAgents, value);
}
