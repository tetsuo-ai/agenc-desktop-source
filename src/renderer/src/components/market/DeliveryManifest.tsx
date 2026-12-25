import { useEffect, useRef, useState } from "react";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { whenWords } from "./JobTerms.js";
import { DeliveryText } from "./DeliveryText.js";

export type ChecksumCopyState = "idle" | "copied" | "failed";

export type ClipboardWrite = (text: string) => Promise<void>;

export function checksumCopyButtonLabel(fileName: string): string {
  return "Copy checksum of " + fileName;
}

export function checksumCopyStatusText(state: ChecksumCopyState): string {
  if (state === "copied") return "Checksum copied.";
  if (state === "failed") return "Could not copy checksum.";
  return "";
}

/** Copies exactly the displayed checksum through the existing app clipboard bridge. Never reads the file. */
export async function copyChecksum(sha256: string, write?: ClipboardWrite | null): Promise<boolean> {
  const bridge = write !== undefined
    ? write
    : (typeof window !== "undefined" ? window.agenc?.clipboardWrite : undefined);
  if (typeof bridge !== "function" || !sha256) return false;
  try {
    await bridge(sha256);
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
  const [checksumCopy, setChecksumCopy] = useState<{ name: string; state: ChecksumCopyState } | null>(null);
  const checksumRequest = useRef(0);
  const copyFileChecksum = (file: DeliveryFile) => {
    const request = ++checksumRequest.current;
    void copyChecksum(file.sha256).then((ok) => {
      if (checksumRequest.current === request) setChecksumCopy({ name: file.name, state: ok ? "copied" : "failed" });
    });
  };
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
  return <section aria-label="Delivery manifest" className="market-sheet">
    <h4>Delivered work</h4>
    {reviewEndsAt !== null && <p>Review by {whenWords(reviewEndsAt)}. {reviewEndsAt > now ? Math.ceil((reviewEndsAt - now) / 60000) + " min remaining." : "The review window has ended."} The job can pay automatically after that time.</p>}
    {(!verified || failed) && <p role="status">Payment approval is pending. The current delivery could not be verified. <button type="button" className="market-link" onClick={() => { setFailed(false); onRetry(); }}>Retry</button></p>}
    {repairs.length > 0 && <><h4>Files to repair</h4><ul>{repairs.map((r, i) => <li key={i}>{r}</li>)}</ul></>}
    {verified && text !== null && <DeliveryText text={text} literal={literal} className="market-request" />}
    {verified && files.length > 0 && <ul className="market-files">{files.map(file => {
      const preview = previews?.get(file.name);
      return <li key={file.name} className="market-file">
        <div className="market-file-line">
          <button type="button" className="market-link market-file-name" onClick={() => void onRead(file).catch(() => setFailed(true))}>{file.name}</button>
          <span>{file.bytes.toLocaleString()} bytes · {file.type}</span>
          <small className="market-delivery-address">{file.sha256}</small>
          {file.sha256 && <>
            <button type="button" className="market-link market-copy-checksum" aria-label={checksumCopyButtonLabel(file.name)} onClick={() => copyFileChecksum(file)}>Copy checksum</button>
            {checksumCopy?.name === file.name && checksumCopy.state !== "idle" && <span role="status" aria-live="polite" className="market-checksum-copy-status">{checksumCopyStatusText(checksumCopy.state)}</span>}
          </>}
        </div>
        {preview?.trim() && <DeliveryText text={preview} />}
      </li>;
    })}</ul>}
  </section>;
}
