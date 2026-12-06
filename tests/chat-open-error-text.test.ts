import { describe, expect, it } from "vitest";
import { describeChatOpenFailure } from "../src/renderer/src/chatOpenErrorText.js";

// A chat that could not be opened showed the bridge's raw error in the
// transcript, wrapped by Electron: "(Error invoking remote method
// 'agenc:transcript': Error: Session conv-muil5t87 could not verify its agent
// after a resume attempt. ...)" and Core's own wording such as "agent.create
// resume rollout is unreadable" (2026-09-26 RC live checks). The chat says
// what it means instead; the app log keeps the details.
const wrapped = (message: string) => new Error(`Error invoking remote method 'agenc:transcript': Error: ${message}`);

describe("the notice for a chat that could not be opened", () => {
  it("says the local service is reconnecting while the daemon is away", () => {
    for (const error of [
      wrapped("AgenC daemon is not connected"),
      wrapped("AgenC daemon is shutting down"),
      wrapped("Session resume superseded by a daemon reconnect"),
    ]) {
      expect(describeChatOpenFailure(error)).toBe(
        "This chat is waiting for AgenC's local service, which is reconnecting. Sending resumes when it is back.");
    }
  });

  it("names no internal call, session id or Electron wrapper for other failures", () => {
    for (const error of [
      wrapped("Session conv-muil5t87 could not verify its agent after a resume attempt. Retry opening the conversation."),
      new Error("agent.create resume rollout is unreadable"),
      "AgenC daemon agent recovered without a live runtime: conv-muil5t87",
    ]) {
      const text = describeChatOpenFailure(error);
      expect(text).toBe("Couldn't open this chat.");
      expect(text).not.toMatch(/Error invoking|agent\.create|conv-|daemon agent|—/);
    }
  });
});
