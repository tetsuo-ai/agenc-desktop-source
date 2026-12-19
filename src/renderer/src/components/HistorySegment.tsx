import { useMemo } from "react";
import type { ChatSegment } from "../../../shared/chatTransfer.js";
import { outsideTurnView } from "../outsideTurns.js";
import { readCompactionMarks } from "../compactionMarks.js";
import { createSessionProjection, materializeTranscript, reduceSessionProjection } from "../sessionProjection.js";
import { reduceTranscriptSnapshot } from "../turnExtras.js";
import { timelineStepTitle } from "./TimelineWork.js";
import { Transcript } from "./Transcript.js";

/** Render the archived engine's own rows with its own session identity. */
export function HistorySegment({ segment, linkPreviews, showMessageTimes = false }: {
  segment: ChatSegment; linkPreviews: boolean; showMessageTimes?: boolean;
}) {
  const data = useMemo(() => {
    const { snapshot, outsideTurns } = segment;
    if (outsideTurns?.length) {
      const { items, turns } = outsideTurnView(outsideTurns, false, timelineStepTitle);
      return { items, timelineTurns: turns };
    }
    const requestId = snapshot.sessionId;
    const pending = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId });
    // The lines of the automatic compactions this app saw in that chat, as the chat drew them.
    const loaded = reduceSessionProjection(pending, { type: "hydrate_succeeded", requestId, snapshot,
      compactions: readCompactionMarks(snapshot.sessionId) });
    const extras = reduceTranscriptSnapshot({}, snapshot)[requestId];
    return { items: materializeTranscript(loaded), ...(extras ? { timelineExtras: extras } : {}) };
  }, [segment]);
  return <div className="previous-chat-segment"><Transcript {...data} sessionKey={segment.snapshot.sessionId}
    streaming={false} timeline linkPreviews={linkPreviews} showMessageTimes={showMessageTimes} /></div>;
}
