/**
 * The two tools through which an agent may ask to use Messages (messages/agentTools.ts). Each call shows the person
 * a native question with the exact words, and nothing leaves or enters without it. So that question is the one
 * approval, as the card is for the Market tools: Desktop answers the agent's own tool prompt itself.
 */
export const MESSAGE_TOOL_NAMES = ["desktop_messages_send", "desktop_messages_receive"] as const;

// Core's local sampling profile only discovers non-reserved live MCP
// names. The signed Desktop exception covers controls, not Messages.
export const MESSAGE_SERVER = "agenc-messages";
export const localToolProfile = (provider?: string) =>
  provider === "lmstudio" || provider === "ollama" || provider === "openai-compatible";

export const agentsOff = "Agents can't use Messages. You can change this in Settings, Messages.";
