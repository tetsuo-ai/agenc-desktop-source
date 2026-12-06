import { outputAgreementFromSpec } from "../../../../vendor/agenc-wallet/job-exchange.js";
import type { DeliveryFile } from "../../../../vendor/agenc-wallet/delivery-files.js";

/** Review quotes and contest entries from wallets that check the required files. */
export interface CheckedDeliveryFiles {
  readonly missingRequiredFiles?: readonly string[];
}

export function MissingDeliveryFiles({ acceptance, files, checked }: {
  acceptance: readonly string[] | undefined;
  files: readonly DeliveryFile[] | undefined;
  checked: CheckedDeliveryFiles | undefined;
}) {
  const missing = checked?.missingRequiredFiles ?? missingFromDelivery(acceptance, files);
  return missing.length > 0 ? <p className="market-warn" role="status">Missing: {missing.join(", ")}</p> : null;
}

function missingFromDelivery(acceptance: readonly string[] | undefined, files: readonly DeliveryFile[] | undefined): readonly string[] {
  if (!files) return [];
  try {
    const required = outputAgreementFromSpec({ acceptance })?.requiredFiles ?? [];
    return required.filter(name => !files.some(file => file.name === name));
  } catch {
    // Older wallets keep the agreement in the acceptance lines. An invalid line cannot name missing files.
    return [];
  }
}
