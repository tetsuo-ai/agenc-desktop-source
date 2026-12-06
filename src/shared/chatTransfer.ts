import type { WireChatTurn } from "./chatTurn.js";
import type { TranscriptSnapshot } from "./types.js";

/** A finished segment of the conversation in its original engine. */
export interface ChatSegment {
  readonly snapshot: TranscriptSnapshot;
  readonly outsideTurns?: readonly WireChatTurn[];
}
