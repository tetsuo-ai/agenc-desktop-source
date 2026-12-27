import { useEffect, useRef, useState } from "react";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { whenWords } from "./JobTerms.js";
import { DeliveryText } from "./DeliveryText.js";

type CopyFeedback = "copied" | "failed";

async function copyDigestToClipboard(digest: string): Promise<void> {
  const host = globalThis as {
    window?: { agenc?: { clipboardWrite?: (value: string) => Promise<void> } };
    navigator?: { clipboard?: { writeText?: (value: string) => Promise<void> } };
  };
  if (typeof host.window?.agenc?.clipboardWrite === "function") {
    await host.window.agenc.clipboardWrite(digest);
    return;
  }
  if (typeof host.navigator?.clipboard?.writeText === "function") {
    await host.navigator.clipboard.writeText(digest);
    return;
  }
  throw new Error("Clipboard unavailable");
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
  const [copyFeedback, setCopyFeedback] = useState<Record<string, CopyFeedback>>({});
  const copyEpoch = useRef(0);
  const deliveryKey = `${verified ? 1 : 0}\0${text ?? ""}\0${reviewEndsAt ?? ""}\0${repairs.join("\0")}\0${files.map(f => `${f.name}:${f.sha256}:${f.bytes}:${f.type}`).join("\0")}`;
  useEffect(() => {
    copyEpoch.current += 1;
    setCopyFeedback({});
  }, [deliveryKey]);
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
  function copySha256(file: DeliveryFile) {
    const epoch = copyEpoch.current;
    void copyDigestToClipboard(file.sha256).then(
      () => {
        if (copyEpoch.current !== epoch) return;
        setCopyFeedback(prev => ({ ...prev, [file.name]: "copied" }));
      },
      () => {
        if (copyEpoch.current !== epoch) return;
        setCopyFeedback(prev => ({ ...prev, [file.name]: "failed" }));
      },
    );
  }
  return <section aria-label="Delivery manifest" className="market-sheet">
    <h4>Delivered work</h4>
    {reviewEndsAt !== null && <p>Review by {whenWords(reviewEndsAt)}. {reviewEndsAt > now ? Math.ceil((reviewEndsAt - now) / 60000) + " min remaining." : "The review window has ended."} The job can pay automatically after that time.</p>}
    {(!verified || failed) && <p role="status">Payment approval is pending. The current delivery could not be verified. <button type="button" className="market-link" onClick={() => { setFailed(false); onRetry(); }}>Retry</button></p>}
    {repairs.length > 0 && <><h4>Files to repair</h4><ul>{repairs.map((r, i) => <li key={i}>{r}</li>)}</ul></>}
    {verified && text !== null && <DeliveryText text={text} literal={literal} className="market-request" />}
    {verified && files.length > 0 && <ul className="market-files">{files.map(file => {
      const preview = previews?.get(file.name);
      const feedback = copyFeedback[file.name];
      return <li key={file.name} className="market-file">
        <div className="market-file-line">
          <button type="button" className="market-link market-file-name" onClick={() => void onRead(file).catch(() => setFailed(true))}>{file.name}</button>
          <span>{file.bytes.toLocaleString()} bytes · {file.type}</span>
          <small className="market-delivery-address">{file.sha256}</small>
          <button type="button" className="market-link" onClick={() => copySha256(file)}>Copy SHA-256</button>
          {feedback && <span role="status" aria-live="polite">{feedback === "copied" ? "SHA-256 copied." : "Could not copy SHA-256."}</span>}
        </div>
        {preview?.trim() && <DeliveryText text={preview} />}
      </li>;
    })}</ul>}
  </section>;
}
