import type { IpcEvent, PromptRequest } from "../shared/types.js";
import { agentText, personalData } from "./messages/agentTools.js";

type Display = (reply: Extract<IpcEvent, { kind: "message-reply" }>) => void;
const submissions = new WeakMap<PromptRequest, { text: string; display: Display }>();

// Only the trusted shell's composer marks a request. Delegation uses the same
// prompt methods, but cannot supply provenance through a field or a copied ID.
export function markComposerRequest(request: PromptRequest, display: Display): void {
  const text = request?.composerText;
  if (typeof text === "string" && text.trim() &&
      typeof request.content === "string" && request.content.includes(text)) {
    submissions.set(request, { text, display });
  }
}

export function takeComposerRequest(request: PromptRequest) {
  const source = submissions.get(request);
  submissions.delete(request);
  return source;
}

export type ComposerRequest = ReturnType<typeof takeComposerRequest>;

export class MessageChat {
  #display?: Display;

  // At grant time keep only the route back to the shell. The words belong to this turn.
  goal(source: ComposerRequest): string | undefined {
    if (!source || !agentText(source.text, true) || personalData(source.text)) return;
    this.#display = source.display;
    return source.text;
  }

  show(sessionId: string, text: string, idlePaused?: boolean): void {
    if (agentText(text, true) && !personalData(text)) this.#display?.({ kind: "message-reply", sessionId, text, ...(idlePaused && { idlePaused }) });
  }
}
