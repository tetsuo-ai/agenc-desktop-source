import { shownWords } from "../../../../shared/strangersWords.js";
import { useState } from "react";
import type { ConversationKind, JobMessage } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { plural } from "./parts.js";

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
  async function send(kind: ConversationKind, content: string, parent: string | null) {
    setBusy(true);
    try { await onSend(kind, content, parent); setBody(""); setReply(null); setError(""); }
    catch { setError("The message could not be sent. Retry while the job is open."); }
    finally { setBusy(false); }
  }
  const counts = { question: 0, reply: 0, progress: 0 };
  for (const { message } of entries) {
    if (message.kind !== "ack") counts[message.kind]++;
  }
  return <section aria-label="Private job conversation" className="market-card market-conversation">
    <h4>Job conversation</h4>
    <small role="status" aria-label="Job conversation summary">
      Loaded messages · {plural(counts.question, "question", "questions")} · {plural(counts.reply, "reply", "replies")} · {plural(counts.progress, "progress update", "progress updates")}
    </small>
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
    <label>{reply ? "Your reply" : "Your message"}<textarea maxLength={8000} value={body} onChange={e => setBody(e.target.value)} /></label>
    {reply ? <button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("reply", body, reply)}>Send reply</button> :
      <><button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("question", body, null)}>Ask a question</button>
        <button type="button" className="market-link" disabled={busy || !body.trim()} onClick={() => void send("progress", body, null)}>Share progress</button></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
