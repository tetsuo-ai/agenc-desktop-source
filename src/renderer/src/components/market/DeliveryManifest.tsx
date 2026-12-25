import { useEffect, useRef, useState } from "react";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { whenWords } from "./JobTerms.js";
import { DeliveryText } from "./DeliveryText.js";

export type DeliveryCopyState = "idle" | "copied" | "failed";

export type ClipboardWrite = (text: string) => Promise<void>;

export function canCopyDeliveryText(verified: boolean, readFailed: boolean, text: string | null): text is string {
  return verified && !readFailed && text !== null && text.trim().length > 0;
}

export function deliveryCopyButtonLabel(state: DeliveryCopyState): string {
  if (state === "copied") return "Copied";
  if (state === "failed") return "Copy failed";
  return "Copy delivery text";
}

export function deliveryCopyStatusText(state: DeliveryCopyState): string {
  if (state === "copied") return "Delivery text copied to clipboard.";
  if (state === "failed") return "Could not copy delivery text.";
  return "";
}

export async function copyDeliveryText(
  text: string,
  write?: ClipboardWrite | null,
): Promise<boolean> {
  const bridge = write !== undefined
    ? write
    : (typeof window !== "undefined" ? window.agenc?.clipboardWrite : undefined);
  if (typeof bridge !== "function") return false;
  try {
    await bridge(text);
    return true;
  } catch {
    return false;
  }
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
  const [failed, setFailed] = useState(false);
  const [copyState, setCopyState] = useState<DeliveryCopyState>("idle");
  const [now, setNow] = useState(Date.now);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyRequestIdRef = useRef(0);

  const clearCopyTimer = () => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  };

  useEffect(() => {
    copyRequestIdRef.current += 1;
    clearCopyTimer();
    setCopyState("idle");
  }, [text, verified, failed]);

  useEffect(() => clearCopyTimer, []);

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

  const showCopy = canCopyDeliveryText(verified, failed, text);

  const handleCopy = () => {
    if (!canCopyDeliveryText(verified, failed, text)) return;
    const currentText = text;
    const requestId = ++copyRequestIdRef.current;
    clearCopyTimer();
    void copyDeliveryText(currentText).then((ok) => {
      if (copyRequestIdRef.current !== requestId) return;
      setCopyState(ok ? "copied" : "failed");
      copyTimerRef.current = setTimeout(() => {
        if (copyRequestIdRef.current === requestId) setCopyState("idle");
      }, ok ? 1600 : 2500);
    });
  };

  return <section aria-label="Delivery manifest" className="market-sheet">
    <h4>Delivered work</h4>
    {reviewEndsAt !== null && <p>Review by {whenWords(reviewEndsAt)}. {reviewEndsAt > now ? Math.ceil((reviewEndsAt - now) / 60000) + " min remaining." : "The review window has ended."} The job can pay automatically after that time.</p>}
    {(!verified || failed) && <p role="status">Payment approval is pending. The current delivery could not be verified. <button type="button" className="market-link" onClick={() => { setFailed(false); onRetry(); }}>Retry</button></p>}
    {repairs.length > 0 && <><h4>Files to repair</h4><ul>{repairs.map((r, i) => <li key={i}>{r}</li>)}</ul></>}
    {verified && text !== null && <div className="market-delivery-text-block">
      {showCopy && <div className="market-delivery-text-actions">
        <button type="button" className="market-button" onClick={handleCopy}>{deliveryCopyButtonLabel(copyState)}</button>
        {copyState !== "idle" && <span role="status" aria-live="polite" className="market-delivery-copy-status">{deliveryCopyStatusText(copyState)}</span>}
      </div>}
      <DeliveryText text={text} literal={literal} className="market-request" />
    </div>}
    {verified && files.length > 0 && <ul className="market-files">{files.map(file => {
      const preview = previews?.get(file.name);
      return <li key={file.name} className="market-file">
        <div className="market-file-line">
          <button type="button" className="market-link market-file-name" onClick={() => void onRead(file).catch(() => setFailed(true))}>{file.name}</button>
          <span>{file.bytes.toLocaleString()} bytes · {file.type}</span>
          <small className="market-delivery-address">{file.sha256}</small>
        </div>
        {preview?.trim() && <DeliveryText text={preview} />}
      </li>;
    })}</ul>}
  </section>;
}
