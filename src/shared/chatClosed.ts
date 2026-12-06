/**
 * A chat Core closed for good, and said why in its own sentence (the chat
 * look). Core with agenc-core #3613 refuses to reopen a chat whose saved
 * compaction summary fails its digest: `-32000`, `data.code:
 * "COMPACTION_RECORD_DAMAGED"`, "This chat cannot be opened because the
 * summary saved when it was compacted is damaged." No retry can open it.
 *
 * The main process throws `ChatClosedByCore` with Core's sentence when a
 * chat's reopen gets that code. Electron hands the renderer only the error's
 * `name: message` ("Error invoking remote method 'agenc:transcript':
 * ChatClosedByCore: This chat cannot be opened ..."), so the name is the mark.
 */
export const COMPACTION_RECORD_DAMAGED = "COMPACTION_RECORD_DAMAGED";

const NAME = "ChatClosedByCore";

export class ChatClosedByCore extends Error {
  constructor(sentence: string) {
    super(sentence);
    this.name = NAME;
  }
}

/** Core's sentence when an error (as the IPC call hands it on) says Core closed the chat; else undefined. */
export function chatClosedSentence(error: unknown): string | undefined {
  if (error instanceof Error && error.name === NAME) return error.message;
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const match = /^(?:Error invoking remote method '[^']+': )?ChatClosedByCore: ([^\r\n]+)$/.exec(text);
  const sentence = match?.[1]?.trim();
  return sentence !== undefined && sentence.length > 0 ? sentence : undefined;
}
