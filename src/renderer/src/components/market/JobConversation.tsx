import { shownWords } from "../../../../shared/strangersWords.js";
import { useId, useRef, useState } from "react";
import type { ConversationKind, JobMessage } from "../../../../vendor/agenc-wallet/job-exchange.js";

export interface JobConversationProps {
  entries: readonly { author: string; message: JobMessage }[];
  me: string;
  deadline: number;
  waiting: "waitingForBuyer" | "waitingForRoom" | null;
  onEarlier?: () => Promise<void>;
  onSend: (kind: ConversationKind, body: string, parent: string | null) => Promise<void>;
}
/** One line of the question, cut by whole characters. */
function excerpt(body: string) {
  const characters = Array.from(body.replace(/\s+/g, " ").trim());
  return characters.length > 80 ? `${characters.slice(0, 79).join("")}…` : characters.join("");
}
export function JobConversation({ entries, me, deadline, waiting, onSend, onEarlier }: JobConversationProps) {
  const [body, setBody] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dropped, setDropped] = useState(false);
  const message = useRef<HTMLTextAreaElement>(null);
  const targetId = useId();
  const target = entries.find(e => e.message.id === reply && e.author !== me && e.message.kind === "question")?.message;
  // A question that left the list is forgotten, so it cannot come back as the target by itself.
  if (reply && !target) { setReply(null); setDropped(true); }
  async function send(kind: ConversationKind, content: string, parent: string | null) {
    setBusy(true);
    try {
      await onSend(kind, content, parent);
      // A question chosen while this was being sent stays chosen.
      setBody(""); setReply(current => current === reply ? null : current); setDropped(false); setError("");
    }
    catch { setError("The message could not be sent. Retry while the job is open."); }
    finally { setBusy(false); }
  }
  return <section aria-label="Private job conversation" className="market-card market-conversation">
    <h4>Job conversation</h4>
    <p>{waiting === "waitingForBuyer" ? "Waiting for buyer. " : waiting === "waitingForRoom" ? "Waiting for room. " : ""}Work is due {new Date(deadline).toLocaleString()}.</p>
    {onEarlier && <button type="button" className="market-link" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await onEarlier(); setError(""); }
      catch { setError("Earlier messages could not be loaded. Retry."); }
      finally { setBusy(false); }
    }}>Earlier messages</button>}
    <ol>{entries.map(({ author, message }) => <li key={message.id} aria-current={message.id === target?.id ? "true" : undefined}><small>{author === me ? "You" : author} · {message.kind}</small>
      <p>{shownWords(message.body)}</p>{author !== me && message.kind === "question" && <button type="button" className="market-link" onClick={() => { setReply(message.id); setDropped(false); }}>Reply</button>}
      {author !== me && message.kind !== "ack" && <button type="button" className="market-link" disabled={busy} onClick={() => void send("ack", "Acknowledged", message.id)}>Acknowledge</button>}</li>)}</ol>
    {/* Cancel stays on the first line, above the text box, so a second click there cannot reach a send button. */}
    {target && <p className="market-reply-target"><span id={targetId}>Replying to: “{excerpt(shownWords(target.body))}”</span><button type="button" className="market-link" disabled={busy}
      onClick={() => { setReply(null); message.current?.focus(); }}>Cancel reply</button></p>}
    <div role="status">{dropped && <p>The question you were replying to is no longer shown. Your draft is kept.</p>}</div>
    <label>{target ? "Your reply" : "Your message"}<textarea ref={message} aria-describedby={target ? targetId : undefined} maxLength={8000} value={body} onChange={e => setBody(e.target.value)} /></label>
    {target ? <button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("reply", body, target.id)}>Send reply</button> :
      <><button type="button" className="market-button" disabled={busy || !body.trim()} onClick={() => void send("question", body, null)}>Ask a question</button>
        <button type="button" className="market-link" disabled={busy || !body.trim()} onClick={() => void send("progress", body, null)}>Share progress</button></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
