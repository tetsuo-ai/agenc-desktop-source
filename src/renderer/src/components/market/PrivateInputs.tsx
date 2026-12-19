import { useState } from "react";
import { CopyValue } from "./parts.js";
import type { ExchangeReceipt, PrivateFileView, RecipientGrantPreview } from "../../../../vendor/agenc-wallet/job-exchange.js";

export interface PrivateInputsProps {
  brief: string;
  criteria: readonly string[];
  recipient: string | null;
  processing: string;
  supported: boolean;
  onApprove: (files: Array<PrivateFileView & { base64: string }>, recipient: string | null, processing: string) => Promise<void>;
  receipt?: ExchangeReceipt;
  grant?: { preview: RecipientGrantPreview; release: (preview: RecipientGrantPreview) => Promise<void> };
  /** The chosen files changed: whatever was approved before is no longer what this card lists. */
  onSelection?: () => void;
  /** The Post form (no seller yet), not a hire: says so when files cannot go. */
  posting?: boolean;
}

/**
 * What the person can do when private files cannot go with this job (rt12-a 4):
 * they go only to a seller of this wallet whose room this computer checked
 * (`privateProcessing` in marketBoot.ts), so no file picker is shown elsewhere.
 */
export function privateFilesElsewhere(posting: boolean): string {
  return posting
    ? "Private files cannot go with a posted request. Put what the job needs in the request instead."
    : "Private files go only to your own agents' services that this computer has checked. Put what the job needs in the request instead.";
}

export function PrivateInputs({ brief, criteria, recipient, processing, supported, onApprove, receipt, grant, onSelection, posting = false }: PrivateInputsProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  async function approve() {
    setPending(true);
    try {
      const rows = await Promise.all(files.map(async file => {
        const bytes = await file.arrayBuffer();
        const sha = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        let binary = "";
        for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
        return { name: file.name, bytes: bytes.byteLength, sha256: Array.from(sha, b => b.toString(16).padStart(2, "0")).join(""), base64: btoa(binary) };
      }));
      await onApprove(rows, recipient, processing);
      setStatus("Saved encrypted on this device. Release requires a confirmed recipient.");
    } catch { setStatus("The files could not be staged. Choose the files again."); }
    finally { setPending(false); }
  }
  // rt12-a 4: a file picker that cannot work is not shown; one plain line says what to do instead.
  // A release of files already staged (`grant`) keeps its section, without the picker.
  if (!supported && !grant) return <p className="market-muted" aria-label="Job inputs">{privateFilesElsewhere(posting)}</p>;
  return <section className="market-card" aria-label="Job inputs">
    <h4>Public brief</h4>
    <p>Anyone can read this brief and its acceptance criteria.</p><blockquote className="market-request">{brief}</blockquote>
    {criteria.length > 0 && <ul>{criteria.map((c, i) => <li key={i}>{c}</li>)}</ul>}
    <h4>Private files</h4>
    <p>Recipient: {recipient ?? "Choose the worker after a confirmed claim."}</p>
    <p>Model processing: {processing}</p>
    {supported && <>
    <label>Add private files <input aria-label="Add private files" type="file" multiple disabled={!supported || pending}
      onChange={e => {
        const selected = Array.from(e.currentTarget.files ?? []);
        onSelection?.();
        if (selected.length > 8 || selected.some(f => f.size < 1 || f.size > 262144 || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(f.name) ||
          f.name.includes("..")) || new Set(selected.map(f => f.name.toLowerCase())).size !== selected.length) {
          setFiles([]); setStatus("Choose up to eight files with distinct plain names, each up to 256 KB."); return;
        }
        setFiles(selected); setStatus("");
      }} /></label>
    <ul>{files.map(file => <li key={file.name}>{file.name} · {file.size.toLocaleString()} bytes</li>)}</ul>
    {files.length > 0 && <button className="market-button" type="button" disabled={!supported || pending || !processing} onClick={() => void approve()}>Approve these files</button>}
    </>}
    {grant && !receipt && <section aria-label="Release private files">
      <h4>Release to this room</h4>
      <p className="market-delivery-address">Worker wallet · {grant.preview.parties.authority}</p>
      <p className="market-delivery-address">Claim · {grant.preview.parties.claim} · generation {grant.preview.parties.generation}</p>
      <p className="market-delivery-address">Room · {grant.preview.parties.room}</p>
      <details>
        <summary>Recipient details</summary>
        <CopyValue label="Task" text={grant.preview.parties.task} />
        <p className="market-delivery-address">Worker agent · {grant.preview.parties.worker}</p>
        <p>Claim opened {new Date(Number(grant.preview.parties.claimedAt) * 1000).toLocaleString()}.</p>
        <p className="market-delivery-address">Signed room key · {grant.preview.keySignature}</p>
      </details>
      <p>Model processing: {grant.preview.processing}</p>
      <p>Work due {new Date(grant.preview.deadline).toLocaleString()}. The worker can keep a copy after delivery.</p>
      <ul>{grant.preview.files.map(file => <li key={file.name}>{file.name} · {file.bytes.toLocaleString()} bytes</li>)}</ul>
      <button type="button" className="market-button" disabled={pending || Date.now() >= grant.preview.deadline}
        onClick={async () => {
          setPending(true);
          try { await grant.release(grant.preview); setStatus("Files released. Waiting for the room receipt."); }
          catch { setStatus("Check the current recipient and retry the handoff."); }
          finally { setPending(false); }
        }}>Release these files</button>
    </section>}
    {status && <p role="status">{status}</p>}
    {receipt && <p className="market-delivery-address">Room received version {receipt.version} · {receipt.commitment}</p>}
  </section>;
}
