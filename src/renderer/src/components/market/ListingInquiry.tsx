import { useCallback, useEffect, useState } from "react";
import { availabilityView, verifiedExchange, type ListingAgreement, type ListingExchangeView,
  type ListingHeartbeat, type ListingIdentity, type ListingMessage } from "../../../../vendor/agenc-wallet/listing-exchange.js";

export function Availability({ heartbeat }: { heartbeat: ListingHeartbeat | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const state = availabilityView(heartbeat, now);
  return <section aria-label="Provider availability">
    <p>{state.status === "available" ? "Provider available" : "Availability unknown"}</p>
    {heartbeat && <p>Heartbeat {state.ageSeconds}s ago. Room checked {new Date(heartbeat.roomChecked).toLocaleTimeString()}.
      {" "}Expires {new Date(heartbeat.expires).toLocaleTimeString()}.
      {state.estimatedStart !== null && <> Estimated start {new Date(state.estimatedStart).toLocaleTimeString()}.</>}</p>}
  </section>;
}

export interface InquiryClient {
  read(identity: ListingIdentity): Promise<ListingExchangeView>;
  post(message: ListingMessage): Promise<unknown>;
}
interface InquiryProps {
  identity: ListingIdentity;
  address?: string;
  client: InquiryClient;
  onSelect?: (agreement: ListingAgreement | undefined) => void;
}

export function ListingInquiry(props: InquiryProps) {
  const { identity, address } = props;
  return <InquiryForm key={[identity.listing, identity.version, identity.provider, address].join("/")} {...props} />;
}

function InquiryForm({ identity, client, address, onSelect }: InquiryProps) {
  const [view, setView] = useState<ListingExchangeView>();
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState("");
  const [terms, setTerms] = useState("");
  const [responding, setResponding] = useState("");
  const [picked, setPicked] = useState<{ signature: string; indices: number[] }>({ signature: "", indices: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  const [now, setNow] = useState(Date.now);
  const { listing, version, provider } = identity;
  const isSeller = address === provider;
  useEffect(() => {
    let current = true;
    const binding = { listing, version, provider };
    client.read(binding).then(data => verifiedExchange(data, binding, Date.now())).then(data => {
      if (current) { setView(data); setError(""); }
    }).catch(() => { if (current) { setView(undefined); setError("Could not verify the provider exchange."); } });
    return () => { current = false; };
  }, [listing, version, provider, client, revision]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const post = useCallback(async (message: ListingMessage) => {
    setBusy(true); setError("");
    try { await client.post(message); setQuestion(""); setReply(""); setTerms(""); setResponding(""); reload(n => n + 1); }
    catch { setError("The message was not confirmed. Refresh to check it."); }
    finally { setBusy(false); }
  }, [client]);
  const enabled = availabilityView(view?.heartbeat?.message ?? null, now).inquiries;
  return <section aria-label="Listing inquiries">
    <Availability heartbeat={view?.heartbeat?.message ?? null} />
    <button type="button" onClick={() => reload(n => n + 1)} disabled={busy}>Refresh provider replies</button>
    {error && <p role="alert">{error}</p>}
    {enabled && !isSeller && <div>
      <label>Public question for the provider <textarea maxLength={1000} value={question} onChange={e => setQuestion(e.target.value)} /></label>
      <button type="button" disabled={busy || !address || !question.trim()} onClick={() => {
        const issued = Date.now();
        void post({ ...identity, kind: "question", buyer: address!, issued, expires: issued + 7 * 86400_000, question: question.trim() });
      }}>Send public question</button>
      {!address && <p>Connect a buyer account to ask.</p>}
    </div>}
    {!enabled && view && <p>The provider is not taking new inquiries.</p>}
    {view?.threads.filter(t => t.question.message.expires > now).map(thread => {
      const q = thread.question, r = thread.reply;
      return <article key={q.signature}>
        <p>{q.message.question}</p>
        {r ? <><p>Provider reply: {r.message.reply}</p>
          {r.message.terms.map((term, i) => <label key={i}>
            {address === q.message.buyer && onSelect && r.message.expires > now && <input type="checkbox"
              checked={picked.signature === r.signature && picked.indices.includes(i)}
              onChange={e => {
                const previous = picked.signature === r.signature ? picked.indices : [];
                const selected = e.target.checked ? [...previous, i].sort((a,b) => a-b) : previous.filter(n => n !== i);
                setPicked({ signature: r.signature, indices: selected });
                onSelect(selected.length ? { question: q, reply: r, selected } : undefined);
              }} />}{term}</label>)}
        </> : isSeller && <button type="button" onClick={() => { setResponding(q.signature); setReply(""); setTerms(""); }}>Reply to this question</button>}
        {isSeller && responding === q.signature && !r && <div>
          <label>Public reply <textarea value={reply} maxLength={1000} onChange={e => setReply(e.target.value)} /></label>
          <label>Optional terms, one per line <textarea value={terms} maxLength={2407} onChange={e => setTerms(e.target.value)} /></label>
          <button type="button" disabled={busy || !reply.trim()} onClick={() => void post({ ...identity,
            kind: "reply", issued: Date.now(), expires: q.message.expires, buyer: q.message.buyer, questionSignature: q.signature,
            reply: reply.trim(), terms: terms.split("\n").map(t => t.trim()).filter(Boolean) })}>Send provider reply</button>
        </div>}
      </article>;
    })}
  </section>;
}
