import { readDeliveryPart, verifyFileBytes } from "./readDeliveryPart.js";
import { useCallback, useEffect, useRef, useState } from "react";
import type { JobResult, JobView } from "../../../../vendor/agenc-wallet/types.js";
import {
  stageInputSelection,
  type OutputAgreement,
  type PrivateRequirement,
  type ExchangeReceipt,
  type RecipientGrantPreview,
  type EvidenceChunk,
} from "../../../../vendor/agenc-wallet/job-exchange.js";
import { PrivateInputs } from "./PrivateInputs.js";
import { DeliveryManifest } from "./DeliveryManifest.js";
import {
  JobConversation,
  type JobConversationProps,
} from "./JobConversation.js";
import { featureCall } from "./ConnectedJobPanels.js";
import { ChildShareConsent } from "./ChildHireCard.js";
import type { ChildShareBinding } from "../../../../vendor/agenc-wallet/child-hire.js";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { ActionError, useAction } from "./parts.js";
import { SaveReadFile, type ReadFile } from "./SaveReadFile.js";
import { DeliveryText } from "./DeliveryText.js";

export function PurchaseFiles({
  brief,
  criteria,
  recipient,
  onStage,
  onSelection,
  posting = false,
  outputs,
}: {
  brief: string;
  criteria: string[];
  recipient: string | null;
  /** The Post form, not a hire. */
  posting?: boolean;
  /** Null while the form's required file names are invalid. */
  outputs?: OutputAgreement | null;
  /** The approved files' commitment, or undefined once the card lists other files or none. */
  onStage: (stage: PrivateRequirement | undefined) => void;
  onSelection?: (selected: boolean) => void;
}) {
  // A staging that answers after this card left the form is dropped: the form no longer lists its files.
  const shown = useRef(false);
  const selection = useRef(0);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);
  const host = window.agenc as typeof window.agenc & {
    marketPrivateProcessing?: (
      recipient: string | null,
    ) => Promise<string | null>;
  };
  const [processing, setProcessing] = useState<string | null>();
  useEffect(() => {
    let live = true;
    setProcessing(undefined);
    void host.marketPrivateProcessing?.(recipient).then(
      (value) => {
        if (live) setProcessing(value);
      },
      () => {
        if (live) setProcessing(null);
      },
    );
    return () => {
      live = false;
    };
  }, [host, recipient]);
  // While this computer checks the seller's room, nothing shows: no picker that may not work.
  if (!host.marketPrivateProcessing || processing === undefined) return null;
  return (
    <PrivateInputs
      brief={brief}
      criteria={criteria}
      supported={!!processing}
      posting={posting}
      processing={processing ?? "Unavailable"}
      recipient={recipient}
      onSelection={selected => { selection.current++; onStage(undefined); onSelection?.(selected); }}
      onApprove={async (files, to, allowed) => {
        if (outputs === null) throw new Error("Check the required file names.");
        const chosen = selection.current;
        const stage = await stageInputSelection(files, (parts) =>
            featureCall("jobs.stageInputs", {
              files: parts,
              recipient: to,
              processing: allowed,
              ...(outputs && { outputs }),
            }),
          );
        if (shown.current && selection.current === chosen) onStage(stage);
      }}
    />
  );
}

type Thread = Pick<JobConversationProps, "deadline" | "entries" | "waiting"> & {
  receipt?: ExchangeReceipt;
  beforeEntry?: number | null;
};
/** One message ID per unsent message, so a retry after a lost reply sends the same message. */
export function messageIdFor(pending: Map<string, string>, kind: string, body: string, parent: string | null) {
  const key = JSON.stringify([kind, body, parent]);
  let id = pending.get(key);
  if (!id) pending.set(key, (id = crypto.randomUUID()));
  return { id, key };
}

export function ExchangeThread({
  job,
  features = [],
  refresh,
}: {
  job: JobView;
  features?: readonly string[];
  refresh: () => void;
}) {
  const [thread, setThread] = useState<Thread>();
  const [grant, setGrant] = useState<RecipientGrantPreview>();
  const pending = useRef(new Map<string, string>());
  const action = useAction(refresh);
  const exchange = useCallback(<T,>(request: unknown) =>
    featureCall<T>("jobs.exchange", { jobId: job.id, request }), [job.id]);
  const send = useCallback<JobConversationProps["onSend"]>(async (kind, body, parent) => {
    const { id, key } = messageIdFor(pending.current, kind, body, parent);
    await exchange({ action: "send", message: { kind, body, parent, id } });
    pending.current.delete(key);
    setThread(await exchange<Thread>({ action: "status" }));
  }, [exchange]);
  return (
    <section>
      <button
        className="market-button"
        disabled={action.busy}
        onClick={() =>
          void action.run(async () => {
            const current = await exchange<Thread>({ action: "refresh" });
            setThread(current);
            if (job.role === "buying")
              setGrant(
                await exchange<RecipientGrantPreview | undefined>({
                  action: "grantPreview",
                }),
              );
          })
        }
      >
        Read job conversation
      </button>
      {thread && (
        <JobConversation
          {...thread}
          isPrivate={hasPrivateDelivery(job, features)}
          me={
            (job.role === "buying"
              ? job.parties?.creatorWallet
              : job.parties?.workerWallet) ?? ""
          }
          onEarlier={
            thread.beforeEntry == null
              ? undefined
              : async () => {
                  const older = await exchange<Thread>({
                    action: "status",
                    beforeEntry: thread.beforeEntry,
                  });
                  setThread({
                    ...thread,
                    entries: [...older.entries, ...thread.entries],
                    beforeEntry: older.beforeEntry,
                  });
                }
          }
          onSend={send}
        />
      )}
      {thread?.receipt && (
        <p>
          Room {thread.receipt.room} received version {thread.receipt.version}{" "}
          of <code>{thread.receipt.manifest}</code>.
        </p>
      )}
      {grant && <ReleaseProcessing key={grant.parties.authority} recipient={grant.parties.authority} granted={grant.processing} />}
      {grant && (
        <PrivateInputs
          brief={job.request}
          criteria={job.acceptance ?? []}
          recipient={grant.parties.authority}
          processing={grant.processing}
          supported={false}
          onApprove={async () => {
            throw new Error("Files were already staged for this job.");
          }}
          receipt={thread?.receipt}
          grant={{
            preview: grant,
            release: async (preview) => {
              await exchange({ action: "release", preview });
              setGrant(undefined);
              setThread(await exchange<Thread>({ action: "status" }));
            },
          }}
        />
      )}
      {grant && job.role === "buying" && features.includes("child-hires") && (
        <SupplierShare key={grant.commitment} job={job} grant={grant} />
      )}
      <ActionError error={action.error} detail={action.detail} />
    </section>
  );
}

/** Before release: the processing this computer has configured for the worker (D's lookup), beside what the grant names. */
export function ReleaseProcessing({ recipient, granted }: { recipient: string; granted: string }) {
  const host = window.agenc as typeof window.agenc & {
    marketPrivateProcessing?: (recipient: string | null) => Promise<string | null>;
  };
  const [configured, setConfigured] = useState<string | null>();
  useEffect(() => {
    let live = true;
    void host.marketPrivateProcessing?.(recipient).then(
      (value) => { if (live) setConfigured(value); },
      () => { if (live) setConfigured(null); },
    );
    return () => { live = false; };
  }, [host, recipient]);
  if (!host.marketPrivateProcessing || configured === undefined) return null;
  return (
    <section aria-label="Processing before release">
      <p>Processing set on this computer for this worker: {configured ?? "none yet"}.</p>
      {configured !== null && configured !== granted && (
        <p role="alert">The release names other processing ({granted}). Check it before you release the files.</p>
      )}
    </section>
  );
}

/** The original buyer approves sharing the verified private files with one named supplier. */
function SupplierShare({ job, grant }: { job: JobView; grant: RecipientGrantPreview }) {
  const [supplier, setSupplier] = useState("");
  const [listing, setListing] = useState("");
  const [brief, setBrief] = useState("");
  const [outputs, setOutputs] = useState("text");
  const [proof, setProof] = useState<{ binding: ChildShareBinding; proof: string }>();
  const request = { listing: listing.trim(), brief, outputs: outputs.split(/[\s,]+/).filter(Boolean), privateCommitment: grant.commitment };
  const ready = supplier.trim() && request.listing && brief.trim() && request.outputs.length > 0;
  if (!job.task) return null;
  return (
    <details>
      <summary>Share these files with a supplier</summary>
      <label>Supplier address <input className="market-text" value={supplier} onChange={(e) => { setSupplier(e.target.value); setProof(undefined); }} /></label>
      <label>Supplier listing <input className="market-text" value={listing} onChange={(e) => { setListing(e.target.value); setProof(undefined); }} /></label>
      <label>Public brief for the supplier <textarea maxLength={2000} value={brief} onChange={(e) => { setBrief(e.target.value); setProof(undefined); }} /></label>
      <label>Required outputs <input className="market-text" value={outputs} onChange={(e) => { setOutputs(e.target.value); setProof(undefined); }} /></label>
      {ready && (
        <ChildShareConsent parentTask={job.task} supplier={supplier.trim()} request={request}
          files={grant.files.map((f) => f.name)}
          authorize={(binding) => featureCall<string>("child.authorizeShare", { jobId: job.id, binding })}
          choose={(binding, signed) => setProof({ binding, proof: signed })} />
      )}
      {proof && <p role="status">Approval signed for {proof.binding.supplier}. The provider receives it with this order.</p>}
    </details>
  );
}

/**
 * Whether this job's delivery is private: the job's own public terms say its brief held private inputs, so the
 * delivery is read with Collect, never from the delivery store. The wallet gives no sign that one was collected
 * already, so a private delivery keeps its button.
 */
export function hasPrivateDelivery(job: Pick<JobView, "task" | "terms">, features: readonly string[]): boolean {
  return features.includes("private-job-inputs") && !!job.task && !!job.terms?.admission?.privateInputs;
}

/** The buyer collects the private delivery the wallet verified, before and after payment. */
export function CollectedDelivery({ job, refresh, onRead }: {
  job: JobView; refresh: () => void; onRead?: (delivery: JobResult) => void;
}) {
  const [result, setResult] = useState<{ text: string; files: DeliveryFile[]; hash: string }>();
  const [file, setFile] = useState<ReadFile>();
  const action = useAction(refresh);
  const paid = job.status === "paid";
  return (
    <section aria-label="Private delivery">
      <button className="market-button" disabled={action.busy}
        onClick={() => void action.run(async () => {
          const collected = await featureCall<{ text: string; files: DeliveryFile[]; hash: string; verified: boolean }>(
            "jobs.exchange", { jobId: job.id, request: { action: "collect" } });
          if (!collected.verified || (job.result?.hash && collected.hash !== job.result.hash))
            throw new Error("The delivery changed. Collect it again.");
          setResult(collected);
          onRead?.({ ...collected, uri: null });
        })}>
        {paid ? "Collect paid private delivery" : "Collect private delivery"}
      </button>
      {result && (
        <>
          <p>Verified delivery <code>{result.hash}</code>{paid ? ". Saved on this device for offline reading." : "."}</p>
          <DeliveryText text={result.text} />
          <ul>
            {result.files.map((f) => (
              <li key={f.sha256}>
                <button className="market-link" disabled={action.busy}
                  onClick={() => void action.run(async () => {
                    const { data } = await readEvidence(job, f.name);
                    await verifyFileBytes(data, f);
                    setFile({ name: f.name, bytes: data });
                  })}>
                  Read {f.name}
                </button>{" "}
                {f.bytes} bytes · SHA-256 {f.sha256}
              </li>
            ))}
          </ul>
        </>
      )}
      {file && <SaveReadFile key={file.name} file={file} />}
      <ActionError error={action.error} detail={action.detail} />
    </section>
  );
}

async function readEvidence(job: JobView, part: string, expected?: string, limit = 8 * 1024 * 1024) {
  let manifest = expected;
  const { data, page } = await readDeliveryPart(
    async (offset) => {
      const row = await featureCall<EvidenceChunk>("jobs.readDeliveryChunk", {
        jobId: job.id,
        agentId: job.agentId,
        part,
        offset,
      });
      if (
        row.binding.task !== job.task ||
        row.binding.deliveryHash !== job.result?.hash ||
        row.part !== part ||
        row.offset !== offset ||
        !row.manifest ||
        (manifest !== undefined && manifest !== row.manifest)
      )
        throw new Error("The delivery changed. Open it again.");
      manifest = row.manifest;
      return row;
    },
    limit,
  );
  return { data, manifest: page.manifest };
}

// One wallet evidence chunk per preview. Larger files keep the explicit read and save path.
const PREVIEW_BYTES = 24 * 1024;

export function BuyerEvidence({
  literal = false,
  checking,
  job,
  refresh,
}: {
  job: JobView;
  literal?: boolean;
  checking?: (part: string) => () => void;
  refresh: () => void;
}) {
  const [evidence, setEvidence] = useState<{
    text: string;
    manifest: string;
    files: readonly DeliveryFile[];
    previews?: ReadonlyMap<string, string>;
  }>();
  const [file, setFile] = useState<ReadFile>();
  const action = useAction(refresh);
  const readFile = async (f: DeliveryFile, manifest: string) => {
    const verified = checking?.(f.name);
    const { data } = await readEvidence(job, f.name, manifest, Math.min(8 * 1024 * 1024, f.bytes));
    await verifyFileBytes(data, f);
    verified?.();
    return data;
  };
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; };
  }, []);
  return (
    <section>
      <button
        className="market-button"
        disabled={action.busy}
        onClick={() =>
          void action.run(async () => {
            setEvidence(undefined);
            setFile(undefined);
            const verified = checking?.("text");
            const { data, manifest } = await readEvidence(job, "text");
            verified?.();
            const inspected = { text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(data), manifest, files: job.result?.files ?? [] };
            setEvidence(inspected);
            // Read only on Inspect, in sequence. Never follow a link from the message or interpret file markup.
            const previews = new Map<string, string>();
            for (const f of inspected.files) {
              if (!shown.current) return;
              if (f.type !== "text/markdown" && f.type !== "text/plain") continue;
              if (!Number.isSafeInteger(f.bytes) || f.bytes <= 0 || f.bytes > PREVIEW_BYTES) continue;
              const bytes = await readFile(f, manifest);
              if (bytes.includes(0)) continue;
              const preview = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
              if (!preview.trim()) continue;
              previews.set(f.name, preview);
              setEvidence({ ...inspected, previews: new Map(previews) });
            }
          })
        }
      >
        Inspect verified delivery
      </button>
      {evidence && (
        <DeliveryManifest
          text={evidence.text}
          literal={literal}
          files={evidence.files}
          previews={evidence.previews}
          repairs={[]}
          verified
          reviewEndsAt={job.autoApproveAt}
          onRetry={() => setEvidence(undefined)}
          onRead={async (f) => {
            const data = await readFile(f, evidence.manifest);
            setFile({ name: f.name, bytes: data });
          }}
        />
      )}
      {file && <SaveReadFile key={file.name} file={file} />}
      <ActionError error={action.error} detail={action.detail} />
    </section>
  );
}
