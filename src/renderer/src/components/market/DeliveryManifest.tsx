import { useEffect, useState } from "react";
import type { PrivateFileView } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { whenWords } from "./JobTerms.js";
import { DeliveryText } from "./DeliveryText.js";

export interface DeliveryManifestProps {
  text: string | null;
  files: readonly PrivateFileView[];
  repairs: readonly string[];
  verified: boolean;
  reviewEndsAt: number | null;
  onRetry: () => void;
  onRead: (file: PrivateFileView) => Promise<void>;
}
export function DeliveryManifest({ text, files, repairs, verified, reviewEndsAt, onRetry, onRead }: DeliveryManifestProps) {
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (reviewEndsAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= reviewEndsAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [reviewEndsAt]);
  return <section aria-label="Delivery manifest" className="market-card">
    <h4>Delivered work</h4>
    {reviewEndsAt !== null && <p>Review by {whenWords(reviewEndsAt)}. {reviewEndsAt > now ? Math.ceil((reviewEndsAt - now) / 60000) + " min remaining." : "The review window has ended."} The job can pay automatically after that time.</p>}
    {(!verified || failed) && <p role="status">Payment approval is pending. The current delivery could not be verified. <button type="button" className="market-link" onClick={() => { setFailed(false); onRetry(); }}>Retry</button></p>}
    {repairs.length > 0 && <><h4>Files to repair</h4><ul>{repairs.map((r, i) => <li key={i}>{r}</li>)}</ul></>}
    {verified && <>{text !== null && <DeliveryText text={text} className="market-request" />}<ul>{files.map(file => <li key={file.name}>
      <button type="button" className="market-link" onClick={() => void onRead(file).catch(() => setFailed(true))}>{file.name}</button>
      {" · "}{file.bytes.toLocaleString()} bytes <small className="market-delivery-address">{file.sha256}</small>
    </li>)}</ul></>}
  </section>;
}
