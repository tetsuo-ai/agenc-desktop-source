import { useEffect, useState } from "react";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { whenWords } from "./JobTerms.js";
import { DeliveryText } from "./DeliveryText.js";

const READABLE_UNITS: ReadonlyArray<readonly [number, string]> = [[1024 * 1024 * 1024, "GB"], [1024 * 1024, "MB"], [1024, "KB"]];

/** "1 file", "3 files" */
export function fileCountWords(count: number): string {
  return `${count} ${count === 1 ? "file" : "files"}`;
}

/** "1 byte", "0 bytes", "3,072 bytes" */
export function exactBytesWords(bytes: number): string {
  return `${bytes.toLocaleString("en-US")} ${bytes === 1 ? "byte" : "bytes"}`;
}

/** The largest whole readable unit for a byte total, or null below 1 KB: "3 KB", "1.5 MB". */
export function readableBytesWords(bytes: number): string | null {
  for (const [size, unit] of READABLE_UNITS) {
    if (bytes >= size) {
      const value = Math.round((bytes / size) * 10) / 10;
      return `${Number.isInteger(value) ? value : value.toFixed(1)} ${unit}`;
    }
  }
  return null;
}

/** "2 files · 3,072 bytes (3 KB)": the count and exact byte total, with a readable unit when there is one. */
export function deliveryTotalsWords(files: readonly DeliveryFile[]): string {
  const bytes = files.reduce((total, file) => total + file.bytes, 0);
  const exact = exactBytesWords(bytes);
  const readable = readableBytesWords(bytes);
  const count = fileCountWords(files.length);
  return readable === null ? `${count} · ${exact}` : `${count} · ${exact} (${readable})`;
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
    {verified && files.length > 0 && <p className="market-files-summary">{deliveryTotalsWords(files)}</p>}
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
