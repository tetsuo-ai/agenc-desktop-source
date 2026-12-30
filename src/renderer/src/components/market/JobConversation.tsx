import { shownWords } from "../../../../shared/strangersWords.js";
import { useCallback, useId, useMemo, useState } from "react";
import type { ConversationKind, JobMessage } from "../../../../vendor/agenc-wallet/job-exchange.js";

export interface JobConversationProps {
  entries: readonly { author: string; message: JobMessage }[];
  me: string;
  isPrivate?: boolean;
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
const AUTHORS = ["All", "Mine", "Others"] as const;

export function JobConversation({ entries, me, isPrivate = false, deadline, waiting, onSend, onEarlier }: JobConversationProps) {
  const [body, setBody] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [from, setFrom] = useState<(typeof AUTHORS)[number]>("All");
  const previewId = useId();
  const audienceId = useId();
  const audience = isPrivate ? audienceId : undefined;
  const describedBy = [reply && previewId, audience].filter(Boolean).join(" ") || undefined;
  // Look up the question in the full thread even when Mine hides it.
  const preview = useMemo(() => {
    if (reply === null) return null;
    const asked = entries.find(({ author, message }) => message.id === reply && message.kind === "question" && author !== me);
    return asked ? questionPreview(asked.message.body) : null;
  }, [entries, me, reply]);
  const send = useCallback<JobConversationProps["onSend"]>(async (kind, content, parent) => {
    setBusy(true);
    try { await onSend(kind, content, parent); setBody(""); setReply(null); setError(""); }
    catch { setError("The message could not be sent. Retry while the job is open."); }
    finally { setBusy(false); }
  }, [onSend]);
  const messages = useMemo(() => {
    const shown = from === "All" ? entries : entries.filter(({ author }) => (author === me) === (from === "Mine"));
    return shown.map(({ author, message }, index) => <li key={index + ":" + message.id}>
      <small>{author === me ? "You" : author} · {message.kind}</small>
      <p>{shownWords(message.body)}</p>
      {author !== me && message.kind === "question" && <button type="button" className="market-link" onClick={() => setReply(message.id)}>Reply</button>}
      {author !== me && message.kind !== "ack" && <button type="button" className="market-link" disabled={busy} onClick={() => void send("ack", "Acknowledged", message.id)}>Acknowledge</button>}
    </li>);
  }, [entries, me, from, busy, send]);
  return <section aria-label={isPrivate ? "Private job conversation" : "Job conversation"} className="market-card market-conversation">
    <h4>Job conversation</h4>
    <p>{waiting === "waitingForBuyer" ? "Waiting for buyer. " : waiting === "waitingForRoom" ? "Waiting for room. " : ""}Work is due {new Date(deadline).toLocaleString()}.</p>
    {onEarlier && <button type="button" className="market-link" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await onEarlier(); setError(""); }
      catch { setError("Earlier messages could not be loaded. Retry."); }
      finally { setBusy(false); }
    }}>Earlier messages</button>}
    {entries.length > 0 && <div className="market-mode" role="group" aria-label="Filter the loaded messages">
      {AUTHORS.map(name => <button key={name} type="button" aria-pressed={from === name} onClick={() => setFrom(name)}>{name}</button>)}
    </div>}
    <ol>{messages}</ol>
    {entries.length > 0 && !messages.length && <p role="status">No loaded messages match this filter.</p>}
    {from === "Mine" && preview !== null && <p>This filter hides the message you are replying to.</p>}
    {reply && <p id={previewId} className="market-muted">{preview !== null ? <>Replying to: <bdi>{preview}</bdi></> : "The question you are answering is not in the messages shown."}</p>}
    <label className="market-field">{reply ? "Your reply" : "Your message"}
      <textarea maxLength={8000} aria-describedby={describedBy} value={body} onChange={e => setBody(e.target.value)} />
    </label>
    <div className="market-actions">
      {reply ? <button type="button" className="market-button" aria-describedby={audience} disabled={busy || !body.trim()} onClick={() => void send("reply", body, reply)}>Send reply</button> :
        <><button type="button" className="market-button" aria-describedby={audience} disabled={busy || !body.trim()} onClick={() => void send("question", body, null)}>Ask a question</button>
          <button type="button" className="market-link" aria-describedby={audience} disabled={busy || !body.trim()} onClick={() => void send("progress", body, null)}>Share progress</button></>}
      {isPrivate && <small className="market-muted" id={audience}>Private to this job’s buyer and worker.</small>}
    </div>
    {error && <p role="alert">{error}</p>}
  </section>;
}
