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
/** The most of a question shown beside the reply, in Unicode code points, the mark for the rest included. */
const PREVIEW_POINTS = 120;
/** A question in one line: nothing unseen in it, and cut between characters, never inside one. */
function questionPreview(body: string): string {
  const points = Array.from(shownWords(body).replace(/\s+/gu, " ").trim());
  return points.length <= PREVIEW_POINTS ? points.join("") : `${points.slice(0, PREVIEW_POINTS - 1).join("").trimEnd()}…`;
}
export function JobConversation({ entries, me, deadline, waiting, onSend, onEarlier }: JobConversationProps) {
  const [body, setBody] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const previewId = useId();
  // Found by its ID each time: its place in the list moves when earlier messages load.
  const asked = reply === null ? undefined : entries.find(({ author, message }) => message.id === reply && message.kind === "question" && author !== me);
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
    {reply && <p id={previewId} className="market-muted">{asked ? <>Replying to: <bdi>{questionPreview(asked.message.body)}</bdi></> : "The question you are answering is not in the messages shown."}</p>}
    <label>{reply ? "Your reply" : "Your message"}<textarea maxLength={8000} aria-describedby={reply ? previewId : undefined} value={body} onChange={e => setBody(e.target.value)} /></label>
    {reply ? <button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("reply", body, reply)}>Send reply</button> :
      <><button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("question", body, null)}>Ask a question</button>
        <button type="button" className="market-link" disabled={busy || !body.trim()} onClick={() => void send("progress", body, null)}>Share progress</button></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
