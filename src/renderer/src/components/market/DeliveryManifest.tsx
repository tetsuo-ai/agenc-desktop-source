import { useEffect, useMemo, useState } from "react";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { whenWords } from "./JobTerms.js";
import { DeliveryText } from "./DeliveryText.js";

/** The time left to review, rounded up to the minute: "1 day 1 hour", "45 minutes". */
function timeLeftWords(ms: number): string {
  if (ms < 60_000) return "Less than a minute";
  const minutes = Math.ceil(ms / 60_000);
  return ([[Math.floor(minutes / 1440), "day"], [Math.floor(minutes / 60) % 24, "hour"], [minutes % 60, "minute"]] as const)
    .filter(([count]) => count > 0).map(([count, unit]) => `${count} ${unit}${count === 1 ? "" : "s"}`).join(" ");
}

export interface DeliveryManifestProps {
  text: string | null;
  literal?: boolean;
  files: readonly DeliveryFile[];
  previews?: ReadonlyMap<string, string>;
  repairs: readonly string[];
  verified: boolean;
  reviewEndsAt: number | null;
  onRetry: () => void;
  onRead: (file: DeliveryFile) => Promise<void>;
}
export function DeliveryManifest({ text, literal = false, files, previews, repairs, verified, reviewEndsAt, onRetry, onRead }: DeliveryManifestProps) {
  const total = useMemo(() => {
    if (!verified || !files.length) return null;
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    return `${files.length.toLocaleString()} ${files.length === 1 ? "file" : "files"} · ${bytes.toLocaleString()} ${bytes === 1 ? "byte" : "bytes"} in total`;
  }, [verified, files]);
  return <section aria-label="Delivery manifest" className="market-sheet">
    <h4>Delivered work</h4>
    {reviewEndsAt !== null && <ReviewDeadline key={reviewEndsAt} endsAt={reviewEndsAt} />}
    {!verified && <p role="status">Payment approval is pending. The current delivery could not be verified. <button type="button" className="market-link" onClick={onRetry}>Retry</button></p>}
    {repairs.length > 0 && <><h4>Files to repair</h4><ul>{repairs.map((r, i) => <li key={i}>{r}</li>)}</ul></>}
    {verified && text !== null && <DeliveryText text={text} literal={literal} className="market-request" />}
    {total && <p className="market-muted">{total}</p>}
    {verified && files.length > 0 && <ul className="market-files">{files.map(file => (
      <ManifestFile key={JSON.stringify([file.name, file.sha256])} file={file} preview={previews?.get(file.name)} onRead={onRead} />
    ))}</ul>}
  </section>;
}

/** The visible number changes at minute boundaries measured from the deadline.
 * Keep the timer local so it never redraws the delivery or its previews. */
function ReviewDeadline({ endsAt }: { endsAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      const remaining = endsAt - time;
      if (remaining > 0) timer = setTimeout(tick, remaining % 60_000 || 60_000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [endsAt]);
  return <p>Review by {whenWords(endsAt)}. {endsAt > now ? timeLeftWords(endsAt - now) + " remaining." : "The review window has ended."} The job can pay automatically after that time.</p>;
}

/** A failed manual read belongs to this file. Keep the verified text and the other previews in place. */
function ManifestFile({ file, preview, onRead }: {
  file: DeliveryFile;
  preview: string | undefined;
  onRead: DeliveryManifestProps["onRead"];
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const read = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onRead(file);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return <li className="market-file">
    <div className="market-file-line">
      <button type="button" className="market-link market-file-name" disabled={busy} onClick={read}>{file.name}</button>
      <span>{file.bytes.toLocaleString()} bytes · {file.type}</span>
      <small className="market-delivery-address">{file.sha256}</small>
    </div>
    {failed && <p role="status">Could not verify {file.name}. <button type="button" className="market-link" disabled={busy} onClick={read}>Retry</button></p>}
    {preview?.trim() && <DeliveryText text={preview} />}
  </li>;
}
