import { shownWords } from "../../../../shared/strangersWords.js";
import { useId, useState } from "react";
import type { ConversationKind, JobMessage } from "../../../../vendor/agenc-wallet/job-exchange.js";

export interface JobConversationProps {
  entries: readonly { author: string; message: JobMessage }[];
  me: string;
  deadline: number;
  waiting: "waitingForBuyer" | "waitingForRoom" | null;
  onEarlier?: () => Promise<void>;
  onSend: (kind: ConversationKind, body: string, parent: string | null) => Promise<void>;
}
const MESSAGE_LIMIT = 8000;
export function JobConversation({ entries, me, deadline, waiting, onSend, onEarlier }: JobConversationProps) {
  const [body, setBody] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const countId = useId();
  const left = MESSAGE_LIMIT - body.length;
  async function send(kind: ConversationKind, content: string, parent: string | null) {
    setBusy(true);
    try { await onSend(kind, content, parent); setBody(""); setReply(null); setError(""); }
    catch { setError("The message could not be sent. Retry while the job is open."); }
    finally { setBusy(false); }
  }
  // A clipping card keeps its fixed proportions and hides what outgrows them; unclipped, it grows instead,
  // and long links or addresses then have to wrap or they would be drawn past its edge.
  return <section aria-label="Private job conversation" className="market-card" style={{ overflow: "visible", overflowWrap: "anywhere" }}>
    <h4>Job conversation</h4>
    <p>{waiting === "waitingForBuyer" ? "Waiting for buyer. " : waiting === "waitingForRoom" ? "Waiting for room. " : ""}Work is due {new Date(deadline).toLocaleString()}.</p>
    {onEarlier && <button type="button" className="market-link" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await onEarlier(); setError(""); }
      catch { setError("Earlier messages could not be loaded. Retry."); }
      finally { setBusy(false); }
    }}>Earlier messages</button>}
    <ol>{entries.map(({ author, message }) => <li key={message.id}><small>{author === me ? "You" : author} · {message.kind}</small>
      <p>{shownWords(message.body)}</p>{author !== me && message.kind === "question" && <button type="button" className="market-link" onClick={() => setReply(message.id)}>Reply</button>}
      {author !== me && message.kind !== "ack" && <button type="button" className="market-link" disabled={busy} onClick={() => void send("ack", "Acknowledged", message.id)}>Acknowledge</button>}</li>)}</ol>
    <label>{reply ? "Your reply" : "Your message"}<textarea maxLength={MESSAGE_LIMIT} aria-describedby={countId} value={body} onChange={e => setBody(e.target.value)} /></label>
    <small id={countId} className="market-muted">{left.toLocaleString("en-US")} {left === 1 ? "character" : "characters"} left</small>
    {reply ? <button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("reply", body, reply)}>Send reply</button> :
      <><button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("question", body, null)}>Ask a question</button>
        <button type="button" className="market-link" disabled={busy || !body.trim()} onClick={() => void send("progress", body, null)}>Share progress</button></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
