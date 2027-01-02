import { shownWords } from "../../../../shared/strangersWords.js";
import { outputAgreementFromSpec } from "../../../../vendor/agenc-wallet/job-exchange.js";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";

/** Review quotes and contest entries from wallets that check the required files. */
export interface CheckedDeliveryFiles {
  readonly missingRequiredFiles?: readonly string[];
  /** The delivery is one text that may be the single file the job names (0.1.37). The person reads it and decides. */
  readonly textAsFile?: boolean;
  readonly fileChangeAt?: number;
  readonly paymentBlockedReason?: string;
  readonly fileCheckUnavailable?: boolean;
  readonly verifiedFiles?: readonly string[];
  readonly claim?: string;
}

const ANY_FILE = "at least one file";

export function MissingDeliveryFiles({ acceptance, files, checked, bareFile }: {
  acceptance: readonly string[] | undefined;
  files: readonly DeliveryFile[] | undefined;
  checked: CheckedDeliveryFiles | undefined;
  bareFile?: boolean;
}) {
  if (checked?.fileCheckUnavailable) return <p className="market-warn" role="status">
    {checked.verifiedFiles?.length ? `Market verified ${checked.verifiedFiles.map(name => shownWords(name)).join(", ")} earlier. ` : ""}
    The store could not verify the entry or its files. Check again when it responds.
  </p>;
  const missing = checked?.missingRequiredFiles ?? missingFromDelivery(acceptance, files);
  if (missing.length === 0) return null;
  if (bareFile) return missing[0] === ANY_FILE ? null : <p className="market-warn" role="status">
    Missing: {missing.join(", ")}. Check whether the file below is what you ordered.
  </p>;
  if (missing[0] === ANY_FILE) return <p className="market-warn" role="status">
    This job asks for a file. The delivery has none.{checked?.textAsFile && " The text below may be that file. Read it before you pay."}
  </p>;
  if (missing.length > 1) return <div className="market-warn" role="status">
    {missing.length} files are missing.
    <ul aria-label="Missing delivery files">
      {missing.map((name, index) => <li key={index}>{shownWords(name)}</li>)}
    </ul>
  </div>;
  const name = shownWords(missing[0]);
  return <p className="market-warn" role="status">{checked?.textAsFile
    ? `No separate ${name} came with this delivery. The text below may be that file. Read it before you pay.`
    : `Missing: ${name}`}</p>;
}

export function missingFromDelivery(acceptance: readonly string[] | undefined, files: readonly DeliveryFile[] | undefined): readonly string[] {
  if (!files) return [];
  try {
    const agreement = outputAgreementFromSpec({ acceptance });
    if (!agreement) return [];
    const required = agreement.requiredFiles;
    if (!agreement.allowTextOnly && !required.length && !files.length) return [ANY_FILE];
    return required.filter(name => !files.some(file => file.name === name));
  } catch {
    // Older wallets keep the agreement in the acceptance lines. An invalid line cannot name missing files.
    return [];
  }
}

export function hasNamedFiles(acceptance: readonly string[] | undefined): boolean {
  try { return !!outputAgreementFromSpec({ acceptance })?.requiredFiles.length; }
  catch { return false; }
}

export function needsUnnamedFile(acceptance: readonly string[] | undefined) {
  try {
    const outputs = outputAgreementFromSpec({ acceptance });
    return outputs?.allowTextOnly === false && !outputs.requiredFiles.length;
  } catch { return true; }
}
