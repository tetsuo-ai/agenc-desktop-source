import { useRef, useState } from "react";
import type { ConversationKind, JobMessage } from "../../../../vendor/agenc-wallet/job-exchange.js";

export interface JobConversationProps {
  entries: readonly { author: string; message: JobMessage }[];
  me: string;
  deadline: number;
  waiting: "waitingForBuyer" | "waitingForRoom" | null;
  onEarlier?: () => Promise<void>;
  onSend: (kind: ConversationKind, body: string, parent: string | null) => Promise<void>;
}
export function JobConversation({ entries, me, deadline, waiting, onSend, onEarlier }: JobConversationProps) {
  const [body, setBody] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Revision of the editor draft+context. Any edit or target change bumps
  // it, so a send that resolves later can tell whether the submitted
  // draft/context is still current — including edit-away-and-back and
  // target-only changes where the text itself is unchanged.
  const draftRevision = useRef(0);
  function editBody(next: string) { draftRevision.current += 1; setBody(next); }
  function chooseReply(next: string | null) { draftRevision.current += 1; setReply(next); }
  async function send(kind: ConversationKind, content: string, parent: string | null) {
    const submittedRevision = draftRevision.current;
    setBusy(true);
    try {
      await onSend(kind, content, parent);
      // An acknowledgement is about another message, never the editor: it
      // must not clear unsent text or the selected reply parent. A sent
      // draft clears text and context together, and only while that exact
      // draft/context is still current; any edit, retarget, or cancel in
      // flight preserves both.
      if (kind !== "ack" && draftRevision.current === submittedRevision) {
        setBody("");
        setReply(null);
      }
      setError("");
    }
    catch { setError("The message could not be sent. Retry while the job is open."); }
    finally { setBusy(false); }
  }
  const replyTarget = reply === null ? null : entries.find(entry => entry.message.id === reply) ?? null;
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
      <p>{message.body}</p>{author !== me && message.kind === "question" && <button type="button" className="market-link" onClick={() => chooseReply(message.id)}>Reply</button>}
      {author !== me && message.kind !== "ack" && <button type="button" className="market-link" disabled={busy} onClick={() => void send("ack", "Acknowledged", message.id)}>Acknowledge</button>}</li>)}</ol>
    {reply && <div className="job-reply-context"><span className="job-reply-context-text">{replyTarget ? `Replying to ${replyTarget.author === me ? "You" : replyTarget.author}: ${replyTarget.message.body}` : "Replying to a question"}</span>
      <button type="button" className="market-button job-reply-cancel" onClick={() => chooseReply(null)}>Cancel reply</button></div>}
    <label>{reply ? "Your reply" : "Your message"}<textarea maxLength={8000} value={body} onChange={e => editBody(e.target.value)} /></label>
    {reply ? <button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("reply", body, reply)}>Send reply</button> :
      <><button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("question", body, null)}>Ask a question</button>
        <button type="button" className="market-link" disabled={busy || !body.trim()} onClick={() => void send("progress", body, null)}>Share progress</button></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
