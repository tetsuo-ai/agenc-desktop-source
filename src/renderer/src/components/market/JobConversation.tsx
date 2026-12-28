import { shownWords } from "../../../../shared/strangersWords.js";
import { useState } from "react";
import type { ConversationKind, JobMessage } from "../../../../vendor/agenc-wallet/job-exchange.js";

/** Compact audience label shown by the composer only when the conversation is explicitly private. It says who can read the replies and promises no encryption. */
export const PRIVATE_REPLY_AUDIENCE_LABEL = "Private: only the buyer and worker on this job can read these replies.";
export const PRIVATE_REPLY_AUDIENCE_ID = "job-conversation-private-audience";

export interface JobConversationProps {
  entries: readonly { author: string; message: JobMessage }[];
  me: string;
  deadline: number;
  waiting: "waitingForBuyer" | "waitingForRoom" | null;
  onEarlier?: () => Promise<void>;
  onSend: (kind: ConversationKind, body: string, parent: string | null) => Promise<void>;
  /** True only when the conversation is explicitly private. Ordinary conversations show no audience label. */
  isPrivate?: boolean;
}
export function JobConversation({ entries, me, deadline, waiting, onSend, onEarlier, isPrivate = false }: JobConversationProps) {
  const [body, setBody] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function send(kind: ConversationKind, content: string, parent: string | null) {
    setBusy(true);
    try { await onSend(kind, content, parent); setBody(""); setReply(null); setError(""); }
    catch { setError("The message could not be sent. Retry while the job is open."); }
    finally { setBusy(false); }
  }
  return <section aria-label="Private job conversation" className="market-card">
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
    <label>{reply ? "Your reply" : "Your message"}<textarea maxLength={8000} aria-describedby={isPrivate ? PRIVATE_REPLY_AUDIENCE_ID : undefined} value={body} onChange={e => setBody(e.target.value)} /></label>
    {reply ? <button type="button" className="market-button" disabled={busy || !body.trim()} aria-describedby={isPrivate ? PRIVATE_REPLY_AUDIENCE_ID : undefined} onClick={() => void send("reply", body, reply)}>Send reply</button> :
      <><button type="button" className="market-button" disabled={busy || !body.trim()} aria-describedby={isPrivate ? PRIVATE_REPLY_AUDIENCE_ID : undefined} onClick={() => void send("question", body, null)}>Ask a question</button>
        <button type="button" className="market-link" disabled={busy || !body.trim()} aria-describedby={isPrivate ? PRIVATE_REPLY_AUDIENCE_ID : undefined} onClick={() => void send("progress", body, null)}>Share progress</button></>}
    {isPrivate && <small className="market-muted" id={PRIVATE_REPLY_AUDIENCE_ID}>{PRIVATE_REPLY_AUDIENCE_LABEL}</small>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
