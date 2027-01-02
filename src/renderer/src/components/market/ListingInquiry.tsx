import { shownWords } from "../../../../shared/strangersWords.js";
import { useCallback, useEffect, useState } from "react";
import { availabilityView, sellerOnline, verifiedExchange, type ListingAgreement, type ListingExchangeView,
  type ListingHeartbeat, type ListingIdentity, type ListingMessage } from "../../../../vendor/agenc-wallet/listing-exchange.js";
import { withinWords } from "./plainWords.js";
import { timeAgo, useNow } from "../../market.js";

/**
 * Whether the seller's computer is there, in one line. The report counts that was read for this service itself; without
 * one, the time that the list of services has. `lastReport` null: no report is on file. Undefined: nobody has asked yet.
 */
export function Availability({ heartbeat, lastReport }: { heartbeat: ListingHeartbeat | null; lastReport?: number | null | undefined }) {
  return <SellerStatus heartbeat={heartbeat} lastReport={lastReport} now={useNow(10_000)} />;
}

function SellerStatus({ heartbeat, lastReport, now }: { heartbeat: ListingHeartbeat | null; lastReport?: number | null | undefined; now: number }) {
  const seen = heartbeat?.issued ?? lastReport;
  if (seen === undefined) return null;
  const ready = availabilityView(heartbeat, now).status === "available";
  return <section className="market-provider-status" aria-label="Seller status">
    {ready ? <OnlineNow>{`Online now, starts ${withinWords(heartbeat!.startSeconds)}`}</OnlineNow>
      : sellerOnline(seen, now) ? <OnlineNow />
      : <span>{seen === null ? "No sign of the seller being online in the last 7 days" : `Last seen online ${timeAgo(seen, now)}`}</span>}
  </section>;
}

export function OnlineNow({ children = "Online now" }: { children?: string }) {
  return <span className="market-online">{children}</span>;
}

export interface InquiryClient {
  read(identity: ListingIdentity): Promise<ListingExchangeView>;
  post(message: ListingMessage): Promise<unknown>;
}
interface InquiryProps {
  identity: ListingIdentity;
  address?: string;
  client: InquiryClient;
  snapshot?: ListingHeartbeat | null;
  /** When the list last saw the seller's computer, shown until its own report is read. */
  lastReport?: number | null | undefined;
  /** The service can be hired where this is shown. Questions being off must never read as "cannot be hired". */
  hireable?: boolean;
  onSelect?: (agreement: ListingAgreement | undefined) => void;
}

export function ListingInquiry(props: InquiryProps) {
  const { identity, address } = props;
  return <InquiryForm key={[identity.listing, identity.version, identity.provider, address].join("/")} {...props} />;
}

function InquiryForm({ identity, client, address, snapshot, lastReport, hireable, onSelect }: InquiryProps) {
  const [view, setView] = useState<ListingExchangeView>();
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState("");
  const [terms, setTerms] = useState("");
  const [responding, setResponding] = useState("");
  const [picked, setPicked] = useState<{ signature: string; indices: number[] }>({ signature: "", indices: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  const now = useNow(1000);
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
  const post = useCallback(async (message: ListingMessage) => {
    setBusy(true); setError("");
    try { await client.post(message); setQuestion(""); setReply(""); setTerms(""); setResponding(""); reload(n => n + 1); }
    catch { setError("The message was not confirmed. Refresh to check it."); }
    finally { setBusy(false); }
  }, [client]);
  const availability = availabilityView(view?.heartbeat?.message ?? null, now);
  return <section className="market-inquiry" aria-label="Listing inquiries">
    {/* Keep the listing's times while the exchange is unavailable. Only a verified heartbeat can enable questions. */}
    {view || error ? <SellerStatus heartbeat={view ? view.heartbeat?.message ?? null : snapshot ?? null} lastReport={view ? lastReport ?? null : lastReport} now={now} />
      : <div className="market-provider-status"><span><span className="market-meta-loading" role="status" aria-label="Checking whether the seller is online" /></span></div>}
    <div className="market-inline">
      <button type="button" className="market-button" onClick={() => reload(n => n + 1)} disabled={busy}>Refresh provider replies</button>
      {availability.status === "available" && !availability.inquiries &&
        <span className="market-muted">Public questions are off.{hireable && !isSeller && " You can still hire."}</span>}
    </div>
    {error && <p className="market-error" role="alert">{error}</p>}
    {availability.inquiries && !isSeller && <div className="market-inquiry-form">
      <label className="market-field">Public question for the provider <textarea rows={2} maxLength={1000} value={question} onChange={e => setQuestion(e.target.value)} /></label>
      <button type="button" className="market-button" disabled={busy || !address || !question.trim()} onClick={() => {
        const issued = Date.now();
        void post({ ...identity, kind: "question", buyer: address!, issued, expires: issued + 7 * 86400_000, question: question.trim() });
      }}>Send public question</button>
      {!address && <p className="market-muted">Connect a buyer account to ask.</p>}
    </div>}
    {view?.threads.filter(t => t.question.message.expires > now).map(thread => {
      const q = thread.question, r = thread.reply;
      return <article className="market-inquiry-thread" key={q.signature}>
        <p><span className="market-label">Question</span> {shownWords(q.message.question)}</p>
        {r ? <><p><span className="market-label">Provider reply</span> {shownWords(r.message.reply)}</p>
          {r.message.terms.map((term, i) => <label key={i}>
            {address === q.message.buyer && onSelect && r.message.expires > now && <input type="checkbox"
              checked={picked.signature === r.signature && picked.indices.includes(i)}
              onChange={e => {
                const previous = picked.signature === r.signature ? picked.indices : [];
                const selected = e.target.checked ? [...previous, i].sort((a,b) => a-b) : previous.filter(n => n !== i);
                setPicked({ signature: r.signature, indices: selected });
                onSelect(selected.length ? { question: q, reply: r, selected } : undefined);
              }} />}{shownWords(term)}</label>)}
          {address === q.message.buyer && onSelect && r.message.expires > now && r.message.terms.length > 0 && <p className="market-muted" role="status">
            {`Optional terms selected: ${picked.signature === r.signature ? picked.indices.length : 0} of ${r.message.terms.length}`}</p>}
        </> : isSeller && <button type="button" className="market-button" onClick={() => { setResponding(q.signature); setReply(""); setTerms(""); }}>Reply to this question</button>}
        {isSeller && responding === q.signature && !r && <div className="market-inquiry-form">
          <label className="market-field">Public reply <textarea rows={2} value={reply} maxLength={1000} onChange={e => setReply(e.target.value)} /></label>
          <label className="market-field">Optional terms, one per line <textarea rows={2} value={terms} maxLength={2407} onChange={e => setTerms(e.target.value)} /></label>
          <button type="button" className="market-button" disabled={busy || !reply.trim()} onClick={() => void post({ ...identity,
            kind: "reply", issued: Date.now(), expires: q.message.expires, buyer: q.message.buyer, questionSignature: q.signature,
            reply: reply.trim(), terms: terms.split("\n").map(t => t.trim()).filter(Boolean) })}>Send provider reply</button>
        </div>}
      </article>;
    })}
  </section>;
}
