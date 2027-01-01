import { useState } from "react";
import { deliverySaveName, type SingleDeliveryFile } from "../../../../shared/market.js";
import { ActionError, MarketStatus, useAction, useFocusBack } from "./parts.js";
import { useCurrentQuote } from "./quoteChanges.js";

const FILE_NAMES = { zip: "ZIP archive", audio: "Audio file", video: "Video file", picture: "Picture",
  pdf: "PDF document", program: "Program", other: "File" };

export const CHECK_FILE = "Check the file in Market before you pay.";

/** A check belongs to this open review only. Never keep it with a draft or restore it with a quote. */
export function useFileReview(key: string | null) {
  const [checked, setChecked] = useState<string | null>(null);
  if (checked !== null && checked !== key) setChecked(null);
  return { key, checked: key !== null && checked === key, check: (yes: boolean) => setChecked(yes ? key : null) };
}

/** A file without a manifest is saved as a download, even when it is a picture. */
export function SingleFile({ jobId, hash, file, review, canSave = true }: {
  canSave?: boolean;
  jobId: string; hash: string; file: SingleDeliveryFile; review?: ReturnType<typeof useFileReview> | undefined;
}) {
  const [saved, setSaved] = useState("");
  const save = useAction(() => {});
  const keep = useFocusBack(save.busy);
  const current = useCurrentQuote(JSON.stringify([jobId, file.entryId, hash, review?.key]));
  const name = deliverySaveName(file.kind);
  const size = file.bytes < 1024 ? file.bytes + " bytes" : file.bytes < 1024 * 1024
    ? Math.round(file.bytes / 1024) + " KB" : (file.bytes / 1024 / 1024).toFixed(1) + " MB";
  return <>
    <div className="market-file-line">
      <span className="market-file-name">{name}</span>
      {canSave && <button type="button" className="market-button" aria-label={"Save " + name} disabled={save.busy}
        onClick={event => {
          keep(event);
          review?.check(false);
          setSaved("");
          void save.run(async () => {
            const result = await window.agenc.marketSaveFile(jobId, hash, file);
            if (!current()) return;
            if (result.ok) setSaved("Saved to " + result.path);
            else if (!result.cancelled) throw new Error(result.message);
          });
        }}>Save</button>}
    </div>
    <p>SHA-256 <code className="market-file-name">{hash}</code></p>
    <p>{FILE_NAMES[file.kind]}, {size}. It matches the fingerprint recorded with this job. AgenC does not open it.</p>
    <p className="market-warn">AgenC never unpacks or runs a delivered file. Opened on this computer it runs like any other download, outside of AgenC's protection.</p>
    {file.kind === "program" && <p className="market-warn">This file is a program. Run it only if you trust the provider.</p>}
    <MarketStatus text={saved} />
    <ActionError error={save.error} detail={save.detail} />
    {review?.key && <>
      {!review.checked && <p role="status">{CHECK_FILE} {!saved
        ? "Choose Save first. Check the saved file, then tick the box to enable payment."
        : "Tick the box after checking the saved file to enable payment."}</p>}
      <label>
        <input type="checkbox" checked={review.checked} disabled={!saved || save.busy}
          onChange={event => review.check(event.target.checked)} />{" "}
        I checked this file
      </label>
    </>}
  </>;
}
