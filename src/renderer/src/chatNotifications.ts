import { toolDisplayName } from "../../shared/toolNames.js";
import type { IpcEvent } from "../../shared/types.js";

function firstLine(text: string): string {
  const line = text.trim().split(/[\r\n]/, 1)[0] ?? "";
  return Array.from(line).slice(0, 100).join("");
}

export function chatNotice(event: IpcEvent) {
  if (event.kind === "permission-request") {
    const { sessionId, pendingId, toolName } = event.permission;
    return { sessionId, pendingId, body: "Needs your approval: " + (toolName ? toolDisplayName(toolName) : "a tool") };
  }
  if (event.kind === "turn-error") {
    return { sessionId: event.sessionId, body: "Stopped: " + (firstLine(event.message) || "error") };
  }
  if (event.kind === "turn-result") {
    const { stopReason, finalMessage } = event.result;
    return {
      sessionId: event.sessionId,
      body: stopReason === "completed" ? firstLine(finalMessage) || "Turn finished" : "Stopped: " + stopReason,
    };
  }
  return undefined;
}

// Some providers emit the error first, and events from different chats can interleave.
export function createChatNoticeReader() {
  const notifiedTurns = new Set<string>();
  return (event: IpcEvent) => {
    if (event.kind === "turn-result" || event.kind === "turn-error") {
      const turnId = event.operationId ?? event.turnId ?? event.clientMessageId;
      if (turnId !== undefined) {
        const key = JSON.stringify([event.sessionId, turnId]);
        if (notifiedTurns.has(key)) return undefined;
        notifiedTurns.add(key);
        if (notifiedTurns.size > 128) {
          const oldest = notifiedTurns.values().next();
          if (!oldest.done) notifiedTurns.delete(oldest.value);
        }
      }
    }
    return chatNotice(event);
  };
}
