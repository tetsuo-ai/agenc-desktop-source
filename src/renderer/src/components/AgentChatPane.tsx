import type { SessionInfo } from "../../../shared/types.js";
import type { TranscriptItem } from "../sessionProjection.js";
import { useOutsideTurns } from "../outsideTurns.js";
import { useSessionExtras } from "../turnExtras.js";
import { AgentMark, agentLabel } from "./AgentPicker.js";
import { timelineStepTitle } from "./TimelineWork.js";
import { useAskHistory, type AskActions } from "./timeline/askHistory.js";
import { Transcript } from "./Transcript.js";

export function AgentChatPane({ session, items, running, open, close, askActions, showMessageTimes = false }: {
  session: SessionInfo; items: readonly TranscriptItem[]; running: boolean;
  open: () => void; close: () => void; askActions: AskActions; showMessageTimes?: boolean;
}) {
  const agent = session.outsideAgent ?? "agenc";
  const label = agent === "agenc" ? "AgenC" : agentLabel(agent);
  const outside = useOutsideTurns(session.sessionId, agent !== "agenc", running, timelineStepTitle);
  const asks = useAskHistory(session.sessionId, true);
  const extras = useSessionExtras(session.sessionId, true);
  return <section className="panel agent-chat-pane" aria-label={label}>
    <header>
      <button className="btn-secondary" onClick={open} title={`Open ${label} chat`}><AgentMark agent={agent} />{label}</button>
      <button className="btn-secondary" onClick={close} aria-label={`Close ${label} pane`}>×</button>
    </header>
    <Transcript items={outside?.items.length ? outside.items : items} sessionKey={session.sessionId} streaming={running}
      timeline timelineExtras={extras} asks={asks} askActions={askActions} showMessageTimes={showMessageTimes}
      {...(session.cwd ? { cwd: session.cwd } : {})} {...(outside?.turns.length ? { timelineTurns: outside.turns } : {})} />
  </section>;
}
