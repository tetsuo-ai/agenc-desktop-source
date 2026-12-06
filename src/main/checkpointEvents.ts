import type { IpcEvent } from "../shared/types";
import { toolEdits, type FileEdit } from "./checkpointEdits";

/** Both engines send completion before a turn-result. Only successful calls
 * with a known chat and message identity may claim a file. */
export function checkpointEvents(save: (chat: string, turn: string, edits: FileEdit[]) => Promise<void>) {
  type Tracking = { message: string; turnId?: string; calls: Map<string, FileEdit[]>; edits: Map<string, FileEdit[]>; outsideDiff?: FileEdit[] };
  const chats = new Map<string, Tracking>();
  return {
    begin(chat: string, message: string) {
      chats.set(chat, { message, calls: new Map(), edits: new Map() });
    },
    async observe(event: IpcEvent) {
      if (event.kind === "turn-state") {
        const chat = chats.get(event.turn.sessionId);
        if (chat && chat.message === event.turn.clientMessageId && event.turn.turnId) chat.turnId = event.turn.turnId;
        return;
      }
      if (!("sessionId" in event) || typeof event.sessionId !== "string") return;
      const chat = chats.get(event.sessionId);
      if (!chat) return;
      if (event.kind === "outside-turn" && event.turn.id === chat.turnId) {
        for (const part of event.parts) {
          if (part.type === "step" && part.state === "done") chat.edits.set(part.id, toolEdits(part.tool, part.input));
          if (part.type === "changes" && part.from === "tools" && part.diff) {
            chat.outsideDiff = toolEdits("apply_patch", part.diff);
          }
        }
      } else if ("clientMessageId" in event && event.clientMessageId === chat.message) {
        if (event.kind === "turn-event") {
          const data = event.event;
          if (data.type === "tool_call") chat.calls.set(data.requestId, toolEdits(data.toolName, data.input));
          if (data.type === "tool_result" && !data.isError && !data.approvalDenied) {
            chat.edits.set(data.requestId, chat.calls.get(data.requestId) ?? []);
          }
        } else if (event.kind === "turn-result" || event.kind === "turn-error") {
          chats.delete(event.sessionId);
          const edits = [...chat.edits.values()].flat();
          // Some engines give a finished diff in place of edit-tool input.
          if (edits.length) await save(event.sessionId, chat.message, edits);
          else if (chat.outsideDiff?.length) await save(event.sessionId, chat.message, chat.outsideDiff);
        }
      }
    },
  };
}
